import type { plans, subscriptions } from '../../db/schema.js';
import { localDate, zonedTimeToUtc } from '../../lib/time.js';
import type { Sale, TaxRateRow } from './invoices.js';
import { addInterval, localDaysBetween, periodAround } from './periods.js';
import { share } from './tax.js';

/**
 * What a recurring membership charges for a period, and which days that period
 * covers. Purchases, renewals, plan switches and everything that announces an
 * amount in advance ask here, so that they cannot disagree.
 */

type PlanRow = typeof plans.$inferSelect;
type SubscriptionRow = typeof subscriptions.$inferSelect;

/** What billing periods are counted from. With a billing day, a period that begins on another day is cut short at the next one. */
export interface Grid {
  anchor: Date;
  billingDay: number | null;
  zone: string;
}

export const gridOf = (sub: SubscriptionRow): Grid => ({ anchor: sub.billingAnchor ?? sub.startedAt, billingDay: sub.billingDay, zone: sub.billingTimezone });

/** The grid of a membership whose first period on this plan begins at `start`. Weeks and years have no day of the month to bill on. */
export function newGrid(plan: PlanRow, start: Date, gymBillingDay: number | null, zone: string): Grid {
  if (gymBillingDay === null || plan.intervalUnit !== 'month') return { anchor: start, billingDay: null, zone };
  const day = `${localDate(start, zone).slice(0, 7)}-${String(gymBillingDay).padStart(2, '0')}`;
  const thisMonth = zonedTimeToUtc(day, '00:00', zone);
  return { anchor: thisMonth <= start ? thisMonth : addInterval(thisMonth, 'month', -1, zone), billingDay: gymBillingDay, zone };
}

export interface Period {
  start: Date;
  end: Date;
  /** How many of a whole period's days it covers. */
  days: number;
  ofDays: number;
}

export function periodFrom(plan: PlanRow, start: Date, grid: Grid): Period {
  const whole = periodAround(grid.anchor, plan.intervalUnit!, plan.intervalCount!, start, grid.zone);
  const ofDays = localDaysBetween(whole.start, whole.end, grid.zone);
  // Without a billing day every period is a whole one: it is the grid that follows the membership.
  const days = grid.billingDay === null ? ofDays : localDaysBetween(start, whole.end, grid.zone);
  return { start, end: whole.end, days, ofDays };
}

export type Part = Pick<Period, 'days' | 'ofDays'>;

export const creditsFor = (classCredits: number | null, { days, ofDays }: Part): number | null => classCredits && Math.ceil((classCredits * days) / ofDays);

/** A plan as an invoice line, for a whole period or in proportion to its days. */
export function periodSale(plan: PlanRow, description: string, price: number, taxRate: TaxRateRow | null, part: Part): Sale {
  const whole = part.days === part.ofDays;
  return {
    item: { kind: 'plan', planId: plan.id },
    description: whole ? description : `${description}, ${part.days} of ${part.ofDays} days`,
    quantity: 1,
    unitAmount: whole ? price : share(price, part.days, part.ofDays),
    ...(whole ? {} : { wholeAmount: price }),
    taxRate,
  };
}

export const sameInterval = (a: PlanRow, b: PlanRow): boolean => a.intervalUnit === b.intervalUnit && a.intervalCount === b.intervalCount;

export interface RenewalTerms {
  plan: PlanRow;
  price: number;
  grid: Grid;
  period: Period;
  sale: Sale;
  credits: number | null;
}

/**
 * What the renewal at the end of the current period charges and covers.
 * `next` is the plan the membership is to change to then, at the price agreed.
 */
export function renewalTerms(
  sub: SubscriptionRow,
  current: { plan: PlanRow; tax: TaxRateRow | null },
  next: { plan: PlanRow; tax: TaxRateRow | null; price: number } | undefined,
  gymBillingDay: number | null,
): RenewalTerms {
  const { plan, tax, price } = next ?? { ...current, price: sub.priceAmount };
  const start = sub.currentPeriodEnd!;
  const grid = sameInterval(plan, current.plan) ? gridOf(sub) : newGrid(plan, start, gymBillingDay, sub.billingTimezone);
  const period = periodFrom(plan, start, grid);
  return { plan, price, grid, period, sale: periodSale(plan, `${plan.name} (renewal)`, price, tax, period), credits: creditsFor(plan.classCredits, period) };
}
