import { sql } from 'drizzle-orm';
import { addDays } from '../../lib/time.js';
import { loadHolds, loadSpans, runsOn, stintsOf, type HeldDays, type Span } from './memberships.js';
import { isoDay, query, type ReportContext } from './report.js';

/** What a price per billing period is worth per month, in whole minor units, so that sums of memberships are exact. */
function perMonth(amount: number, unit: Span['intervalUnit'], count: number): number {
  const months = { week: 12 / 52, month: 1, year: 12 }[unit] * count;
  return Math.round(amount / months);
}

interface PriceChange {
  subscriptionId: string;
  day: string;
  amount: number;
  intervalUnit: Span['intervalUnit'];
  intervalCount: number;
}

/**
 * What each membership was billed at over time, without tax: an invoice for
 * every period, thinned out to the ones where the amount changed. Voided ones
 * count too, because canceling a membership voids its bill, not its price. A
 * line for part of a period counts with the price of a whole one, and credit
 * for unused time not at all. The bill of a plan switch that was declined
 * never applied. A membership that ended before the days asked about is left
 * out: whatever it was billed at adds up to nothing by then.
 *
 * Of the bills from before those days only the last one counts, and it is found
 * without reading the years before it. The search goes on past bills of zero:
 * a currency that once brought in something is shown as zero, not left out.
 */
const loadPrices = (ctx: ReportContext): Promise<Map<string, PriceChange[]>> =>
  ctx.shared('prices', async () => {
    // Two days cover what any time zone can differ by.
    const before = `${addDays(ctx.both.from, -2)}T00:00:00Z`;
    const applied = sql`not exists (select 1 from plan_switches w where w.invoice_id = i.id and w.status <> 'applied')`;
    const rows = await query<PriceChange>(
      ctx.tx,
      sql`with running as materialized (
          select s.id, (
              select i.period_start from invoices i
              where i.subscription_id = s.id and i.period_start < ${before}::timestamptz and i.amount > 0 and ${applied}
              order by i.period_start desc limit 1
            ) as since
          from subscriptions s where s.ended_at is null or s.ended_at >= ${before}::timestamptz
        )
        select "subscriptionId", ${isoDay(sql`period_start`, ctx.zone)} as day, amount, "intervalUnit", "intervalCount" from (
          select b.subscription_id as "subscriptionId", b.period_start, b.amount,
            p.interval_unit as "intervalUnit", p.interval_count as "intervalCount",
            lag((b.amount, p.interval_unit, p.interval_count)) over (partition by b.subscription_id order by b.period_start) as earlier,
            (b.amount, p.interval_unit, p.interval_count) as terms
          from (
            select i.subscription_id, i.period_start, (array_agg(l.plan_id))[1] as plan_id,
              sum(case when l.whole_amount is null then l.amount - l.tax_amount
                when l.tax_inclusive then l.whole_amount - round(l.whole_amount::numeric * l.tax_rate_ppm / (1000000 + l.tax_rate_ppm))
                else l.whole_amount end)::int as amount
            from running s join invoices i on i.subscription_id = s.id and i.period_start >= coalesce(s.since, '-infinity')
              join invoice_lines l on l.invoice_id = i.id
            where l.kind = 'plan' and l.unit_amount >= 0 and ${applied}
            group by i.id
          ) b
          join plans p on p.id = b.plan_id and p.kind = 'recurring'
        ) billed where terms is distinct from earlier order by "subscriptionId", period_start`,
    );
    return Map.groupBy(rows, (r) => r.subscriptionId);
  });

export type MovementKind = 'mrr_new' | 'mrr_returned' | 'mrr_expansion' | 'mrr_contraction' | 'mrr_churned';

export interface RecurringChange {
  day: string;
  currency: string;
  kind: MovementKind;
  /** Signed: what is added to recurring revenue on this day. */
  amount: number;
}

/**
 * Every change of recurring revenue, a day at a time. Adding them up to a day
 * gives the recurring revenue at the end of it. What a change is called
 * depends on the person, not the membership: swapping one plan for another is
 * a dearer or cheaper plan, not a member lost and one won. On hold a
 * membership is worth nothing, and its member is still one.
 */
export function changesOf(spans: Span[], prices: Map<string, PriceChange[]>, holds: Map<string, HeldDays[]>): RecurringChange[] {
  const changes: RecurringChange[] = [];
  for (const own of Map.groupBy(spans, (s) => s.personId).values()) {
    const byDay = new Map<string, { day: string; currency: string; amount: number }>();
    const add = (day: string, currency: string, amount: number) => {
      const key = `${day} ${currency}`;
      const found = byDay.get(key);
      if (found) found.amount += amount;
      else byDay.set(key, { day, currency, amount });
    };
    for (const span of own) {
      if (span.end !== null && span.end <= span.start) continue;
      let current = 0;
      const steps = prices.get(span.subscriptionId) ?? [{ ...span, day: span.start, amount: span.priceAmount }];
      const held = holds.get(span.subscriptionId) ?? [];
      const days = new Set([span.start, ...steps.map((s) => s.day), ...held.flatMap((h) => (h.end === null ? [h.start] : [h.start, h.end]))]);
      for (const day of [...days].sort()) {
        if (day < span.start) continue;
        if (span.end !== null && day >= span.end) break;
        // The first price holds from the first day, also for a membership that was running before it was billed here.
        const step = steps.findLast((s) => s.day <= day) ?? steps[0]!;
        const monthly = held.some(runsOn(day)) ? 0 : perMonth(step.amount, step.intervalUnit, step.intervalCount);
        add(day, span.currency, monthly - current);
        current = monthly;
      }
      if (span.end !== null) add(span.end, span.currency, -current);
    }

    const stints = stintsOf(own);
    const starts = new Map(stints.map((s) => [s.start, s.first]));
    const ends = new Set(stints.map((s) => s.end));
    for (const { day, currency, amount } of byDay.values()) {
      if (amount === 0) continue;
      const first = starts.get(day);
      const kind = first !== undefined ? (first ? 'mrr_new' : 'mrr_returned') : ends.has(day) ? 'mrr_churned' : amount > 0 ? 'mrr_expansion' : 'mrr_contraction';
      changes.push({ day, currency, kind, amount });
    }
  }
  return changes.sort((a, b) => a.day.localeCompare(b.day));
}

export const loadChanges = (ctx: ReportContext): Promise<RecurringChange[]> =>
  ctx.shared('recurring', async () => changesOf(await loadSpans(ctx), await loadPrices(ctx), await loadHolds(ctx)));

/** Recurring revenue at the end of a day, by currency. */
export function recurringOn(changes: RecurringChange[], day: string): Map<string, number> {
  const totals = new Map<string, number>();
  for (const c of changes) {
    if (c.day > day) break;
    totals.set(c.currency, (totals.get(c.currency) ?? 0) + c.amount);
  }
  return totals;
}
