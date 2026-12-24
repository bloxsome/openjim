import type { CancelReason } from '@openjim/contracts';
import { sql } from 'drizzle-orm';
import { query, isoDay, type ReportContext } from './report.js';

/** A recurring membership on the calendar: running at the end of every day from `start` up to, not including, `end`. */
export interface Span {
  subscriptionId: string;
  personId: string;
  start: string;
  end: string | null;
  planId: string;
  plan: string;
  intervalUnit: 'week' | 'month' | 'year';
  intervalCount: number;
  priceAmount: number;
  currency: string;
  paymentFailed: boolean;
  cancelReason: CancelReason | null;
}

/** Days a membership was or will be on hold, from `start` up to, not including, `end`. */
export interface HeldDays {
  subscriptionId: string;
  start: string;
  end: string | null;
}

export const loadHolds = (ctx: ReportContext): Promise<Map<string, HeldDays[]>> =>
  ctx.shared('holds', async () => {
    const rows = await query<HeldDays>(
      ctx.tx,
      sql`select subscription_id as "subscriptionId", ${isoDay(sql`starts_at`, ctx.zone)} as start, ${isoDay(sql`ends_at`, ctx.zone)} as "end"
        from membership_holds where status in ('scheduled', 'active', 'ended') order by starts_at`,
    );
    return Map.groupBy(rows, (h) => h.subscriptionId);
  });

/** The plan a membership was on at the end of a day; its span names the one it is on now. */
export interface PlanChange {
  subscriptionId: string;
  day: string;
  fromPlanId: string;
  fromPlan: string;
}

export const loadPlanChanges = (ctx: ReportContext): Promise<Map<string, PlanChange[]>> =>
  ctx.shared('plan-changes', async () => {
    const rows = await query<PlanChange>(
      ctx.tx,
      sql`select w.subscription_id as "subscriptionId", ${isoDay(sql`w.applied_at`, ctx.zone)} as day, p.id as "fromPlanId", p.name as "fromPlan"
        from plan_switches w join plans p on p.id = w.from_plan_id where w.status = 'applied' order by w.applied_at`,
    );
    return Map.groupBy(rows, (c) => c.subscriptionId);
  });

/** An unbroken time as a member, over however many memberships, touching or overlapping. */
export interface Stint {
  personId: string;
  start: string;
  end: string | null;
  /** The first the person ever had. */
  first: boolean;
  /** The membership that ended last. */
  last: Span;
}

/**
 * Every recurring membership that ever ran. A purchase whose first payment
 * never came through is not one: its first invoice is unpaid and it is not
 * active, as it would be on a bank debit that is still settling.
 */
export const loadSpans = (ctx: ReportContext): Promise<Span[]> =>
  ctx.shared('spans', () =>
    query<Span>(
      ctx.tx,
      sql`select s.id as "subscriptionId", s.person_id as "personId",
          ${isoDay(sql`s.started_at`, ctx.zone)} as start, ${isoDay(sql`s.ended_at`, ctx.zone)} as "end",
          p.id as "planId", p.name as plan, p.interval_unit as "intervalUnit", p.interval_count as "intervalCount",
          s.price_amount as "priceAmount", s.currency,
          exists (select 1 from invoices i where i.subscription_id = s.id and i.status = 'uncollectible') as "paymentFailed",
          s.cancel_reason as "cancelReason"
        from subscriptions s join plans p on p.id = s.plan_id and p.kind = 'recurring'
        where s.status = 'active'
          or not exists (select 1 from invoices i where i.subscription_id = s.id and i.period_start = s.started_at and i.status <> 'paid')
        order by s.person_id, s.started_at, s.id`,
    ),
  );

/** Join each person's memberships into stints. `spans` must be in order of person and start. One that began and ended on the same day never counted. */
export function stintsOf(spans: Span[]): Stint[] {
  const stints: Stint[] = [];
  let current: Stint | undefined;
  for (const span of spans) {
    if (span.end !== null && span.end <= span.start) continue;
    if (current?.personId === span.personId && (current.end === null || span.start <= current.end)) {
      if (current.end !== null && (span.end === null || span.end > current.end)) {
        current.end = span.end;
        current.last = span;
      }
      continue;
    }
    current = { personId: span.personId, start: span.start, end: span.end, first: current?.personId !== span.personId, last: span };
    stints.push(current);
  }
  return stints;
}

export const loadStints = (ctx: ReportContext): Promise<Stint[]> => ctx.shared('stints', async () => stintsOf(await loadSpans(ctx)));

export const runsOn = (day: string) => (s: { start: string; end: string | null }): boolean => s.start <= day && (s.end === null || s.end > day);
