import { sql, type SQL } from 'drizzle-orm';
import { addDays } from '../../lib/time.js';
import { loadSpans, runsOn } from './memberships.js';
import { bucketIndex } from './range.js';
import { loadChanges, recurringOn, type MovementKind } from './recurring.js';
import { column, CURRENCY, currenciesOf, dayOf, metric, query, ratio, sum, within, type Figure, type ReportContext, type ReportDefinition, type Row } from './report.js';

/**
 * Money in and out over the range, one row per payment and per refund.
 * A refund that is still pending counts: the gym has given the money back, and
 * the provider only rarely rejects it later.
 */
const moves = ({ range, zone }: ReportContext): SQL => sql`
  select p.id, p.invoice_id, p.currency, ${dayOf(sql`p.settled_at`, zone)} as day, p.amount as collected, 0 as refunded, 0 as refunded_tax
  from payments p
  where p.status = 'succeeded' and ${within(sql`p.settled_at`, range, zone)}
  union all
  select r.id, p.invoice_id, r.currency, ${dayOf(sql`r.created_at`, zone)}, 0, r.amount, r.tax_amount
  from refunds r join payments p on p.id = r.payment_id
  where r.status <> 'failed' and ${within(sql`r.created_at`, range, zone)}`;

interface DayTotal {
  day: string;
  currency: string;
  collected: number;
  refunded: number;
  tax: number;
  billed: number;
}

const byDay = (ctx: ReportContext): Promise<DayTotal[]> =>
  ctx.once('revenue', async () => (await byDayOfBoth(ctx)).filter(({ day }) => day >= ctx.range.from && day <= ctx.range.to));

const byDayOfBoth = (ctx: ReportContext): Promise<DayTotal[]> =>
  ctx.shared('revenue', () =>
    query<DayTotal>(
      ctx.tx,
      // Sums are cast to float8, which holds every integer up to 2^53 and arrives as a number.
      sql`select to_char(day, 'YYYY-MM-DD') as day, currency, sum(collected)::float8 as collected, sum(refunded)::float8 as refunded, sum(tax)::float8 as tax, sum(billed)::float8 as billed
        from (
          select m.day, m.currency, m.collected, m.refunded, round(i.tax_amount::numeric * m.collected / nullif(i.amount, 0)) - m.refunded_tax as tax, 0 as billed
          from (${moves({ ...ctx, range: ctx.both })}) m join invoices i on i.id = m.invoice_id
          union all
          select ${dayOf(sql`i.created_at`, ctx.zone)}, i.currency, 0, 0, 0, i.amount from invoices i
          where i.status <> 'void' and i.amount > 0 and ${within(sql`i.created_at`, ctx.both, ctx.zone)}
        ) t group by t.day, currency`,
    ),
  );

interface SoldTotal {
  category: string;
  planId: string | null;
  plan: string | null;
  currency: string;
  collected: number;
  refunded: number;
}

/**
 * The same money split over what was sold. Each payment or refund is divided
 * over the lines of its invoice in proportion to their amounts. Rounding the
 * running total instead of each part makes the parts add up exactly.
 */
const bySale = (ctx: ReportContext): Promise<SoldTotal[]> =>
  ctx.once('sales', () =>
    query<SoldTotal>(
      ctx.tx,
      sql`with m as (${moves(ctx)}), parts as (
          select m.currency, l.kind, l.plan_id, m.collected, m.refunded, l.amount,
            sum(l.amount) over (partition by m.id order by l.position) as upto,
            sum(l.amount) over (partition by m.id) as total
          from m join invoice_lines l on l.invoice_id = m.invoice_id
        )
        select case when x.kind = 'plan' then p.kind else x.kind end as category, x.plan_id as "planId", p.name as plan, x.currency,
          sum(round(x.collected * x.upto::numeric / x.total) - round(x.collected * (x.upto - x.amount)::numeric / x.total))::float8 as collected,
          sum(round(x.refunded * x.upto::numeric / x.total) - round(x.refunded * (x.upto - x.amount)::numeric / x.total))::float8 as refunded
        from parts x left join plans p on p.id = x.plan_id
        where x.total <> 0
        group by 1, 2, 3, 4`,
    ),
  );

/** What a line of an invoice can be for. A kind added later shows under its own name until it gets a label here. */
const CATEGORIES: Record<string, string> = { recurring: 'Memberships', pack: 'Class packs', drop_in: 'Drop-ins', product: 'Retail', appointment: 'Appointments', fee: 'Fees' };

const MONEY_COLUMNS = [metric('collected'), metric('refunded'), metric('net_revenue')];

function salesTable(sales: SoldTotal[], keyOf: (s: SoldTotal) => string, first: (s: SoldTotal) => Row): Row[] {
  return [...Map.groupBy(sales, (s) => `${s.currency} ${keyOf(s)}`).values()]
    .map((group) => {
      const collected = group.reduce((n, s) => n + s.collected, 0);
      const refunded = group.reduce((n, s) => n + s.refunded, 0);
      return { row: { ...first(group[0]!), currency: group[0]!.currency, collected, refunded, net_revenue: collected - refunded }, currency: group[0]!.currency };
    })
    .sort((a, b) => a.currency.localeCompare(b.currency) || b.row.net_revenue - a.row.net_revenue)
    .map(({ row }) => row);
}

interface FailedRenewal {
  currency: string;
  outcome: 'retry' | 'manual' | 'open' | 'uncollectible' | 'void';
  attempt: number;
  count: number;
  amount: number;
}

const failedRenewals = (ctx: ReportContext): Promise<FailedRenewal[]> =>
  ctx.once('failed', () =>
    query<FailedRenewal>(
      ctx.tx,
      sql`with failed as (
          select f.invoice_id, min(f.created_at) as at from payments f
          where f.status = 'failed' group by f.invoice_id having ${within(sql`min(f.created_at)`, ctx.range, ctx.zone)}
        ), renewals as (
          select i.id, i.currency, i.amount, i.status, paid.provider,
            (select count(*) from payments e where e.invoice_id = i.id and e.provider <> 'manual' and e.created_at < paid.created_at)::int as earlier
          from failed f
          join invoices i on i.id = f.invoice_id
          join subscriptions s on s.id = i.subscription_id and i.period_start is distinct from s.started_at
            and not exists (select 1 from plan_switches w where w.invoice_id = i.id and w.status = 'failed')
          left join lateral (
            select p.provider, p.created_at from payments p where p.invoice_id = i.id and p.status = 'succeeded' order by p.created_at limit 1
          ) paid on true
        )
        select currency, case when provider = 'manual' then 'manual' when provider is not null then 'retry' else status end as outcome,
          case when provider <> 'manual' then earlier else 0 end as attempt, count(*)::int as count, sum(amount)::float8 as amount
        from renewals group by 1, 2, 3 order by 1, 2, 3`,
    ),
  );

const OUTCOMES: Array<[FailedRenewal['outcome'], string]> = [
  ['manual', 'Paid by hand'],
  ['open', 'Not paid yet'],
  ['uncollectible', 'Written off, membership ended'],
  ['void', 'Membership canceled before it was paid'],
];
const ordinal = (n: number) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);
const outcomeLabel = (f: FailedRenewal) => (f.outcome === 'retry' ? `Paid on the ${ordinal(f.attempt)} retry` : OUTCOMES.find(([o]) => o === f.outcome)![1]);
/** Retries in the order of the attempt that was paid, then the other outcomes in theirs. */
const outcomeRank = (f: FailedRenewal) => (f.outcome === 'retry' ? f.attempt : 1000 + OUTCOMES.findIndex(([o]) => o === f.outcome));

const AGES: Array<[label: string, from: number, to: number]> = [
  ['Up to 7 days', 0, 7],
  ['8 to 30 days', 8, 30],
  ['31 to 60 days', 31, 60],
  ['61 to 90 days', 61, 90],
  ['More than 90 days', 91, Infinity],
];

const outstanding = (ctx: ReportContext) =>
  ctx.shared('outstanding', () =>
    query<{ currency: string; age: number; count: number; amount: number }>(
      ctx.tx,
      sql`select currency, ((${ctx.now.toISOString()}::timestamptz at time zone ${ctx.zone})::date - (created_at at time zone ${ctx.zone})::date) as age,
          count(*)::int as count, sum(amount)::float8 as amount
        from invoices where status = 'open' and amount > 0 group by 1, 2`,
    ),
  );


const MOVEMENTS: MovementKind[] = ['mrr_new', 'mrr_returned', 'mrr_expansion', 'mrr_contraction', 'mrr_churned'];

export const revenueReport: ReportDefinition = {
  headline: ['net_revenue', 'mrr'],

  async figures(ctx, wants) {
    const days = await byDay(ctx);
    const failed = wants('failed_renewals', 'recovered') ? await failedRenewals(ctx) : [];
    const figures: Figure[] = currenciesOf(days).flatMap((currency) => {
      const own = days.filter((d) => d.currency === currency);
      const collected = sum(own, (d) => d.collected);
      const refunded = sum(own, (d) => d.refunded);
      return [
        { metric: 'net_revenue', currency, value: collected - refunded },
        { metric: 'collected', currency, value: collected },
        { metric: 'refunded', currency, value: refunded },
        { metric: 'net_tax', currency, value: sum(own, (d) => d.tax) },
        { metric: 'billed', currency, value: sum(own, (d) => d.billed) },
      ];
    });
    for (const [currency, value] of recurringOn(await loadChanges(ctx), ctx.range.to)) figures.push({ metric: 'mrr', currency, value });
    const failures = sum(failed, (f) => f.count);
    figures.push(
      { metric: 'failed_renewals', value: failures },
      { metric: 'recovered', value: ratio(sum(failed.filter((f) => f.outcome === 'retry' || f.outcome === 'manual'), (f) => f.count), failures) },
    );
    const open = wants('outstanding') ? await outstanding(ctx) : [];
    for (const currency of currenciesOf(open)) {
      figures.push({ metric: 'outstanding', currency, value: sum(open.filter((o) => o.currency === currency), (o) => o.amount), now: true });
    }
    return figures;
  },

  sections: {
    async over_time(ctx) {
      const days = await byDay(ctx);
      const at = bucketIndex(ctx.buckets);
      return {
        title: 'Revenue over time',
        note: null,
        chart: { type: 'columns', y: ['net_revenue'] },
        columns: [column('date', 'From', 'date'), CURRENCY, ...MONEY_COLUMNS, metric('net_tax'), metric('billed')],
        rows: currenciesOf(days).flatMap((currency) => {
          const own = Map.groupBy(days.filter((d) => d.currency === currency), (d) => at(d.day));
          return ctx.buckets.map((bucket, i) => {
            const found = own.get(i) ?? [];
            const collected = sum(found, (d) => d.collected);
            const refunded = sum(found, (d) => d.refunded);
            return { date: bucket.from, currency, collected, refunded, net_revenue: collected - refunded, net_tax: sum(found, (d) => d.tax), billed: sum(found, (d) => d.billed) };
          });
        }),
      };
    },

    async categories(ctx) {
      return {
        title: 'Revenue by category',
        note: null,
        chart: { type: 'bars', y: ['net_revenue'] },
        columns: [column('category', 'Category'), CURRENCY, ...MONEY_COLUMNS],
        rows: salesTable(await bySale(ctx), (s) => s.category, (s) => ({ category: CATEGORIES[s.category] ?? s.category })),
      };
    },

    async plans(ctx) {
      return {
        title: 'Revenue by plan',
        note: null,
        chart: { type: 'bars', y: ['net_revenue'] },
        columns: [column('plan', 'Plan'), CURRENCY, ...MONEY_COLUMNS],
        rows: salesTable((await bySale(ctx)).filter((s) => s.planId), (s) => s.planId!, (s) => ({ plan: s.plan })),
      };
    },

    async recurring(ctx) {
      const changes = await loadChanges(ctx);
      const spans = await loadSpans(ctx);
      const used = currenciesOf(changes.filter((c) => c.day <= ctx.range.to));
      return {
        title: 'Monthly recurring revenue',
        note: 'At the end of each day, week or month.',
        chart: { type: 'line', y: ['mrr'] },
        columns: [column('date', 'From', 'date'), CURRENCY, metric('mrr'), column('memberships', 'Memberships', 'count', 'Running memberships, free ones included. Someone with two counts twice.')],
        rows: used.flatMap((currency) =>
          ctx.buckets.map((b) => ({
            date: b.from,
            currency,
            mrr: recurringOn(changes, b.to).get(currency) ?? 0,
            memberships: spans.filter((s) => s.currency === currency && runsOn(b.to)(s)).length,
          })),
        ),
      };
    },

    async recurring_movement(ctx) {
      const all = await loadChanges(ctx);
      const changes = all.filter((c) => c.day >= ctx.range.from && c.day <= ctx.range.to);
      const at = bucketIndex(ctx.buckets);
      const before = recurringOn(all, addDays(ctx.range.from, -1));
      return {
        title: 'What changed recurring revenue',
        note: 'Recurring revenue at the start, plus new, returned and expansion, minus contraction and churned, is recurring revenue at the end.',
        chart: { type: 'stacked', y: ['mrr_new', 'mrr_returned', 'mrr_expansion'], down: ['mrr_contraction', 'mrr_churned'] },
        columns: [column('date', 'From', 'date'), CURRENCY, column('start', 'At the start', 'money'), ...MOVEMENTS.map((m) => metric(m)), column('end', 'At the end', 'money')],
        rows: currenciesOf([...changes, ...[...before.keys()].map((currency) => ({ currency }))]).flatMap((currency) => {
          const own = Map.groupBy(changes.filter((c) => c.currency === currency), (c) => at(c.day));
          let running = before.get(currency) ?? 0;
          return ctx.buckets.map((bucket, i) => {
            const found = own.get(i) ?? [];
            const start = running;
            running += sum(found, (c) => c.amount);
            const moved = Object.fromEntries(MOVEMENTS.map((kind) => [kind, Math.abs(sum(found.filter((c) => c.kind === kind), (c) => c.amount))]));
            return { date: bucket.from, currency, start, ...moved, end: running };
          });
        }),
      };
    },

    async recovery(ctx) {
      const failed = await failedRenewals(ctx);
      return {
        title: 'Failed renewals and what became of them',
        note: 'Renewals whose first charge failed in the period, as they stand now. Retries by staff or by a member who changed card count like the automatic ones.',
        chart: { type: 'bars', y: ['count'] },
        columns: [column('outcome', 'Outcome'), CURRENCY, column('count', 'Renewals', 'count'), column('share', 'Share', 'percent'), column('amount', 'Amount', 'money')],
        rows: failed
          .toSorted((a, b) => a.currency.localeCompare(b.currency) || outcomeRank(a) - outcomeRank(b))
          .map((f) => ({ outcome: outcomeLabel(f), currency: f.currency, count: f.count, share: f.count / sum(failed.filter((o) => o.currency === f.currency), (o) => o.count), amount: f.amount })),
      };
    },

    async outstanding(ctx) {
      const open = await outstanding(ctx);
      return {
        title: 'Unpaid invoices by age',
        note: null,
        chart: { type: 'bars', y: ['outstanding'] },
        columns: [column('age', 'Age'), CURRENCY, column('count', 'Invoices', 'count'), metric('outstanding')],
        rows: currenciesOf(open).flatMap((currency) =>
          AGES.map(([age, from, to]) => {
            const found = open.filter((o) => o.currency === currency && o.age >= from && o.age <= to);
            return { age, currency, count: sum(found, (o) => o.count), outstanding: sum(found, (o) => o.amount) };
          }),
        ),
      };
    },
  },
};
