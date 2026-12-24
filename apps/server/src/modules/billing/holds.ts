import type { EventType } from '@openjim/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { membershipHolds, subscriptions } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { addLocalDays, localDaysBetween } from './periods.js';
import type { SubscriptionRow } from './subscriptions.js';

/**
 * Holds. While one lasts the membership neither renews nor admits. The period
 * it interrupts stays as it is until the hold is over; then its end moves by
 * the days on hold. Whether a membership is on hold at some instant is decided
 * by the dates alone, so nothing depends on when the job runs that marks holds
 * as begun and ended.
 *
 * Everything here expects the membership to be locked: holds change only under that lock.
 */

export type HoldRow = typeof membershipHolds.$inferSelect;

/** Agreed and not over. A request holds nothing until staff approve it. */
const AGREED = ['scheduled', 'active'] as const;

/** Whether a hold covers an instant. */
export const holdsAt = (hold: Pick<HoldRow, 'startsAt' | 'endsAt'>, at: Date): boolean => hold.startsAt <= at && (hold.endsAt === null || at < hold.endsAt);

async function holdsWith(tx: Tx, subscriptionIds: string[], statuses: ReadonlyArray<HoldRow['status']>): Promise<Map<string, HoldRow>> {
  if (!subscriptionIds.length) return new Map();
  const rows = await tx.select().from(membershipHolds).where(and(inArray(membershipHolds.subscriptionId, subscriptionIds), inArray(membershipHolds.status, statuses)));
  return new Map(rows.map((h) => [h.subscriptionId, h]));
}

// A membership has at most one of these at a time; the database sees to that.
export const agreedHolds = (tx: Tx, subscriptionIds: string[]) => holdsWith(tx, subscriptionIds, AGREED);
export const agreedHold = async (tx: Tx, subscriptionId: string): Promise<HoldRow | undefined> => (await agreedHolds(tx, [subscriptionId])).get(subscriptionId);
/** Also those that are only asked for. */
export const liveHolds = (tx: Tx, subscriptionIds: string[]) => holdsWith(tx, subscriptionIds, ['requested', ...AGREED]);
export const liveHold = async (tx: Tx, subscriptionId: string): Promise<HoldRow | undefined> => (await liveHolds(tx, [subscriptionId])).get(subscriptionId);

/**
 * Whether the period that is running now is cut short by the hold, so that no
 * renewal is due until it is over. A hold from the moment the period ends still
 * puts the renewal off, except for a membership that ends there anyway.
 */
export const interrupts = (hold: Pick<HoldRow, 'startsAt'>, sub: SubscriptionRow): boolean =>
  sub.currentPeriodEnd !== null && (sub.cancelAtPeriodEnd ? hold.startsAt < sub.currentPeriodEnd : hold.startsAt <= sub.currentPeriodEnd);

/** The membership with the days between the start and end of a hold added to its period. */
export function withTimeReturned<S extends SubscriptionRow>(sub: S, hold: Pick<HoldRow, 'startsAt' | 'endsAt' | 'timezone'>): S {
  const days = localDaysBetween(hold.startsAt, hold.endsAt!, hold.timezone);
  if (days === 0) return sub;
  const currentPeriodEnd = addLocalDays(sub.currentPeriodEnd!, days, sub.billingTimezone);
  // A gym-wide billing day stays where it is, and the next period is shorter for it.
  return { ...sub, currentPeriodEnd, billingAnchor: sub.billingDay === null ? currentPeriodEnd : sub.billingAnchor };
}

/** The membership as it will be after its hold, for telling when it renews. Undefined while nobody can say. */
export function afterHold<S extends SubscriptionRow>(sub: S, hold: HoldRow | undefined): S | undefined {
  if (!hold || !interrupts(hold, sub)) return sub;
  return hold.endsAt ? withTimeReturned(sub, hold) : undefined;
}

/**
 * Add the days of holds that are over to the period they interrupted. One that
 * began after the period had ended, because its renewal was late, waits for that renewal.
 */
export async function returnHeldTime(tx: Tx, sub: SubscriptionRow): Promise<SubscriptionRow> {
  const over = await tx
    .select()
    .from(membershipHolds)
    .where(and(eq(membershipHolds.subscriptionId, sub.id), eq(membershipHolds.status, 'ended'), eq(membershipHolds.timeReturned, false)))
    .orderBy(asc(membershipHolds.startsAt));
  let current = sub;
  for (const hold of over) {
    if (!interrupts(hold, current)) break;
    current = withTimeReturned(current, hold);
    await tx.update(membershipHolds).set({ timeReturned: true }).where(eq(membershipHolds.id, hold.id));
  }
  if (current !== sub) {
    const { currentPeriodEnd, billingAnchor } = current;
    await tx.update(subscriptions).set({ currentPeriodEnd, billingAnchor }).where(eq(subscriptions.id, sub.id));
  }
  return current;
}

type HoldEvent = Extract<EventType, `subscription.hold_${string}`>;

export const emitHold = (tx: Tx, type: HoldEvent, hold: HoldRow, sub: SubscriptionRow) =>
  emit(tx, hold.orgId, type, { holdId: hold.id, subscriptionId: sub.id, personId: sub.personId });

/** End a hold at `now`, or when it was to end if that has passed. One that has not begun is called off. */
export async function endHold(tx: Tx, sub: SubscriptionRow, hold: HoldRow, now: Date): Promise<SubscriptionRow> {
  if (hold.status === 'requested' || hold.startsAt > now) {
    await tx.update(membershipHolds).set({ status: 'canceled', nextFeeAt: null }).where(eq(membershipHolds.id, hold.id));
    return sub;
  }
  const endsAt = hold.endsAt && hold.endsAt < now ? hold.endsAt : now;
  await tx.update(membershipHolds).set({ status: 'ended', endsAt, nextFeeAt: null }).where(eq(membershipHolds.id, hold.id));
  if (hold.status === 'scheduled') await emitHold(tx, 'subscription.hold_started', hold, sub);
  await emitHold(tx, 'subscription.hold_ended', hold, sub);
  return returnHeldTime(tx, sub);
}

/** The membership is over, and any hold with it. */
export async function dropHold(tx: Tx, subscriptionId: string, now: Date): Promise<void> {
  const hold = await liveHold(tx, subscriptionId);
  if (!hold) return;
  const begun = hold.status !== 'requested' && hold.startsAt <= now;
  await tx
    .update(membershipHolds)
    .set({ status: begun ? 'ended' : 'canceled', nextFeeAt: null, ...(begun ? { endsAt: hold.endsAt && hold.endsAt < now ? hold.endsAt : now, timeReturned: true } : {}) })
    .where(eq(membershipHolds.id, hold.id));
}
