import type { api } from '@openjim/contracts';
import { and, asc, count, eq, gt, gte, inArray, isNull, lt, lte, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, appointments, appointmentTypes, classSessions, locations, membershipHolds, outboxEvents, people, plans, reservations, subscriptions } from '../../db/schema.js';
import { alreadySent, badRequest, conflict, forbidden, HttpError, notFound } from '../../lib/errors.js';
import { addDays, localDate, zonedTimeToUtc } from '../../lib/time.js';
import { cancelBooking } from '../appointments/booking.js';
import { moveMoney } from '../appointments/payment.js';
import { cancelReservation } from '../attendance.service.js';
import type { Visit } from '../eligibility.js';
import { orgTimezone } from '../timezone.js';
import { collect, startAttempt, type Attempt } from './charging.js';
import { emitHold, endHold, interrupts, liveHold, withTimeReturned, type HoldRow } from './holds.js';
import { createInvoice, findTaxRate } from './invoices.js';
import { addLocalDays, localDaysBetween, nextPeriodEnd } from './periods.js';
import { chargingSwitch } from './plan-switches.js';
import type { BillingDeps } from './provider.js';
import { requestIdTaken } from './refunds.js';
import { renew } from './renewals.js';
import { getBillingSettings } from './settings.js';
import { toHold } from './subscription-views.js';
import { hasEnded, type SubscriptionRow } from './subscriptions.js';
import { totalOf } from './tax.js';

// Time passing -------------------------------------------------------------------

/** Holds with something to do at `now`: begin, charge a fee, or end. */
export const holdsDue = (now: Date): SQL =>
  sql`(${and(eq(membershipHolds.status, 'scheduled'), lte(membershipHolds.startsAt, now))}
    or ${and(eq(membershipHolds.status, 'active'), sql`(${lte(membershipHolds.endsAt, now)} or ${lte(membershipHolds.nextFeeAt, now)})`)})`;

/**
 * Do what is due on a hold: mark it begun, bill one fee, end it. Safe to call at any time and any number of times.
 *
 * A fee has an invoice of its own, collected and retried like something bought
 * on account: a fee that fails must not cost a member on hold their membership.
 */
async function advanceHold(tx: Tx, orgId: string, holdId: string, now: Date): Promise<Attempt | undefined> {
  const [peek] = await tx.select({ subscriptionId: membershipHolds.subscriptionId }).from(membershipHolds).where(eq(membershipHolds.id, holdId));
  if (!peek) return undefined;
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, peek.subscriptionId)).for('update');
  const [hold] = await tx.select().from(membershipHolds).where(and(eq(membershipHolds.id, holdId), holdsDue(now)));
  if (!sub || !hold) return undefined;

  if (hold.status === 'scheduled') {
    await tx.update(membershipHolds).set({ status: 'active' }).where(eq(membershipHolds.id, hold.id));
    await emitHold(tx, 'subscription.hold_started', hold, sub);
    hold.status = 'active';
  }
  let attempt: Attempt | undefined;
  if (hold.nextFeeAt && hold.nextFeeAt <= now) attempt = await billFee(tx, orgId, sub, hold, hold.nextFeeAt);
  // With more than one fee outstanding after an outage, the hold ends once the last is billed.
  const [after] = await tx.select().from(membershipHolds).where(eq(membershipHolds.id, hold.id));
  if (after!.endsAt && after!.endsAt <= now && !after!.nextFeeAt) await endHold(tx, sub, after!, now);
  return attempt;
}

async function billFee(tx: Tx, orgId: string, sub: SubscriptionRow, hold: HoldRow, due: Date): Promise<Attempt | undefined> {
  const [plan] = await tx.select().from(plans).where(eq(plans.id, sub.planId));
  const following = nextPeriodEnd(hold.startsAt, plan!.intervalUnit!, plan!.intervalCount!, due, hold.timezone);
  await tx
    .update(membershipHolds)
    .set({ nextFeeAt: hold.endsAt && hold.endsAt <= following ? null : following })
    .where(eq(membershipHolds.id, hold.id));
  const description = `${plan!.name}: hold fee`;
  const invoice = (await createInvoice(tx, {
    orgId,
    personId: sub.personId,
    subscriptionId: null,
    collectOnRenewal: true,
    description,
    currency: sub.currency,
    periodStart: null,
    periodEnd: null,
    sales: [{ item: { kind: 'fee' }, description, quantity: 1, unitAmount: hold.feeAmount, taxRate: await findTaxRate(tx, plan!.taxRateId) }],
    billedFor: `hold-fee:${hold.id}:${due.toISOString()}`,
  }))!;
  // Without a stored method it waits for staff, like the renewals of this membership.
  return sub.paymentMethodId ? startAttempt(tx, invoice, sub.paymentMethodId, true) : undefined;
}

// Agreeing on a hold ----------------------------------------------------------------

/** How far ahead a hold may begin. */
const AHEAD_DAYS = 365;

type Bookings = 'cancel' | 'keep';

/** Who is acting: staff, or the member the membership belongs to. */
export type HoldActor = { kind: 'staff'; userId: string } | { kind: 'member'; userId: string; personId: string };

export interface HoldInput extends z.infer<typeof api.CreateHoldBody> {
  waiveFee?: boolean;
}

/** The membership a hold is about, with its plan. Locked, except for a preview. */
async function findSubscription(tx: Tx, subscriptionId: string, actor: HoldActor, lock = true): Promise<{ sub: SubscriptionRow; plan: typeof plans.$inferSelect }> {
  const mine = actor.kind === 'member' ? eq(subscriptions.personId, actor.personId) : undefined;
  const query = tx.select().from(subscriptions).where(and(eq(subscriptions.id, subscriptionId), mine));
  const [sub] = await (lock ? query.for('update') : query);
  if (!sub) throw notFound('Subscription not found');
  const [plan] = await tx.select().from(plans).where(eq(plans.id, sub.planId));
  return { sub, plan: plan! };
}

/** A hold from the start of one day to the start of another at the gym, or from this moment if it begins today. */
function datesOf({ startsOn, endsOn }: { startsOn: string; endsOn?: string | null | undefined }, zone: string, now: Date): { startsAt: Date; endsAt: Date | null } {
  const today = localDate(now, zone);
  if (startsOn < today) throw badRequest('A hold can begin today at the earliest');
  if (startsOn > addDays(today, AHEAD_DAYS)) throw badRequest('A hold can begin a year from now at the latest');
  if (endsOn && endsOn <= startsOn) throw badRequest('The membership must run again on a later day than the hold begins');
  return { startsAt: startsOn === today ? now : zonedTimeToUtc(startsOn, '00:00', zone), endsAt: endsOn ? zonedTimeToUtc(endsOn, '00:00', zone) : null };
}

/** Whether a membership can be put on hold for this time at all, whoever asks. */
async function assertHoldable(tx: Tx, sub: SubscriptionRow, plan: typeof plans.$inferSelect, dates: { startsAt: Date; endsAt: Date | null }): Promise<void> {
  if (hasEnded(sub)) throw conflict('This membership has ended');
  if (plan.kind !== 'recurring') throw conflict('Only a recurring membership can be put on hold');
  if (sub.status === 'past_due') throw conflict('This membership has an unpaid invoice. It can be put on hold once that is settled');
  if (dates.startsAt < sub.startedAt) throw conflict('This membership has not started by then');
  if (await chargingSwitch(tx, sub.id)) throw conflict('A change of plan is still being paid for. Try again in a few minutes');
  if (sub.cancelAtPeriodEnd && dates.startsAt >= sub.currentPeriodEnd!) throw conflict('This membership has ended by then');
  assertRunsAgain(sub, dates);
}

function assertRunsAgain(sub: SubscriptionRow, { endsAt }: { endsAt: Date | null }): void {
  if (sub.cancelAtPeriodEnd && !endsAt) throw conflict('This membership is set to end. Choose when it runs again, so that the days that are paid for can be used');
}

/** What the gym lets members do about holds. Throws when this one is not among it. */
async function assertMemberMay(tx: Tx, sub: SubscriptionRow, dates: { startsAt: Date; endsAt: Date | null }, zone: string): Promise<'request' | 'start'> {
  const settings = await getBillingSettings(tx);
  if (settings.memberHolds === 'off') throw forbidden('Please ask the gym to put your membership on hold');
  if (!dates.endsAt) throw badRequest('Choose when your membership should run again');
  if (localDaysBetween(dates.startsAt, dates.endsAt, zone) > settings.memberHoldMaxDays) {
    throw badRequest(`A hold can last ${settings.memberHoldMaxDays} days at most. Please ask the gym for a longer one`);
  }
  // All of the person's memberships count, so that a new one does not start the count again.
  const [taken] = await tx
    .select({ n: count() })
    .from(membershipHolds)
    .innerJoin(subscriptions, eq(subscriptions.id, membershipHolds.subscriptionId))
    .where(
      and(
        eq(subscriptions.personId, sub.personId),
        notInArray(membershipHolds.status, ['declined', 'canceled']),
        gt(membershipHolds.startsAt, addLocalDays(dates.startsAt, -365, zone)),
      ),
    );
  if (taken!.n >= settings.memberHoldsPerYear) {
    const times = settings.memberHoldsPerYear === 1 ? 'once' : `${settings.memberHoldsPerYear} times`;
    throw conflict(`A membership can be put on hold ${times} in a year. Please ask the gym for another hold`);
  }
  return settings.memberHolds;
}

/** How many holds a member can ask for or start in a day, counting those they withdrew. */
const MEMBER_HOLDS_PER_DAY = 5;

/** Withdrawn holds do not count against the year's allowance, but each one writes to staff or to the member. */
async function assertNotTooOften(tx: Tx, personId: string, now: Date): Promise<void> {
  const [recent] = await tx
    .select({ n: count() })
    .from(membershipHolds)
    .innerJoin(subscriptions, eq(subscriptions.id, membershipHolds.subscriptionId))
    .where(and(eq(subscriptions.personId, personId), eq(membershipHolds.byMember, true), gt(membershipHolds.createdAt, new Date(now.getTime() - 86_400_000))));
  if (recent!.n >= MEMBER_HOLDS_PER_DAY) throw new HttpError(429, 'rate_limited', 'That was a lot of changes for one day. Try again tomorrow or ask the gym');
}

type BookingView = z.infer<typeof api.HoldPreview>['bookings'][number];

/**
 * What a membership covers in this time: bookings this membership pays for, and
 * places on a waitlist if it is the person's only membership or pack.
 */
export async function paidBookings(tx: Tx, sub: SubscriptionRow, { startsAt, endsAt }: { startsAt: Date; endsAt: Date | null }, now: Date): Promise<Array<{ visit: Visit; view: BookingView }>> {
  const from = startsAt > now ? startsAt : now;
  const others = sql`exists (select 1 from subscriptions o where o.person_id = ${sub.personId} and o.id <> ${sub.id} and o.status in ('active', 'past_due'))`;
  const classes = await tx
    .select({ id: reservations.id, status: reservations.status, name: classSessions.name, startsAt: classSessions.startsAt, timezone: locations.timezone, locationId: locations.id, classTypeId: classSessions.classTypeId })
    .from(reservations)
    .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .where(
      and(
        eq(reservations.personId, sub.personId),
        or(and(eq(reservations.status, 'booked'), eq(reservations.subscriptionId, sub.id)), and(eq(reservations.status, 'waitlisted'), sql`not ${others}`)),
        eq(classSessions.status, 'scheduled'),
        gt(classSessions.startsAt, from),
        endsAt ? lt(classSessions.startsAt, endsAt) : undefined,
      ),
    );
  const booked = await tx
    .select({ id: appointmentBookings.id, name: appointmentTypes.name, startsAt: appointments.startsAt, timezone: locations.timezone, locationId: locations.id, appointmentTypeId: appointmentTypes.id })
    .from(appointmentBookings)
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .innerJoin(locations, eq(locations.id, appointments.locationId))
    .where(
      and(
        eq(appointmentBookings.subscriptionId, sub.id),
        eq(appointmentBookings.status, 'booked'),
        gt(appointments.startsAt, from),
        endsAt ? lt(appointments.startsAt, endsAt) : undefined,
      ),
    );
  const view = ({ id, name, startsAt, timezone }: (typeof classes)[number] | (typeof booked)[number]) => ({ id, name, startsAt: startsAt.toISOString(), timezone });
  return [
    ...classes.map((c) => ({ visit: { kind: 'class' as const, classTypeId: c.classTypeId, at: c.startsAt, locationId: c.locationId }, view: { ...view(c), kind: 'class' as const, waitlisted: c.status === 'waitlisted' } })),
    ...booked.map((b) => ({ visit: { kind: 'appointment' as const, appointmentTypeId: b.appointmentTypeId, at: b.startsAt, locationId: b.locationId }, view: { ...view(b), kind: 'appointment' as const, waitlisted: false } })),
  ].sort((a, b) => a.visit.at.getTime() - b.visit.at.getTime());
}

const bookingsIn = async (...of: Parameters<typeof paidBookings>): Promise<BookingView[]> => (await paidBookings(...of)).map((b) => b.view);

async function assertBookingsDecided(tx: Tx, sub: SubscriptionRow, dates: { startsAt: Date; endsAt: Date | null }, choice: Bookings | null | undefined, now: Date): Promise<void> {
  if (choice) return;
  const { length } = await bookingsIn(tx, sub, dates, now);
  if (length) throw new HttpError(409, 'bookings_in_hold', `${length === 1 ? 'There is a booking' : `There are ${length} bookings`} in this time. Choose whether to cancel or keep ${length === 1 ? 'it' : 'them'}`);
}

/** When the fee of an agreed hold is next due: as it begins, then after each billing period that ends before the hold does. */
function nextFee(hold: Pick<HoldRow, 'startsAt' | 'endsAt' | 'feeAmount' | 'timezone'>, plan: typeof plans.$inferSelect, begun: boolean, now: Date): Date | null {
  if (!hold.feeAmount) return null;
  const at = begun ? nextPeriodEnd(hold.startsAt, plan.intervalUnit!, plan.intervalCount!, now, hold.timezone) : hold.startsAt;
  return hold.endsAt && at >= hold.endsAt ? null : at;
}

export async function previewHold(tx: Tx, subscriptionId: string, actor: HoldActor, input: { startsOn: string; endsOn?: string | undefined }, now: Date): Promise<z.infer<typeof api.HoldPreview>> {
  const { sub, plan } = await findSubscription(tx, subscriptionId, actor, false);
  const timezone = await orgTimezone(tx, sub.orgId);
  // The day an existing hold began may be past, when it is its end that is being changed.
  const live = await liveHold(tx, sub.id);
  const dates = live && localDate(live.startsAt, timezone) === input.startsOn ? { startsAt: live.startsAt, endsAt: datesOf({ startsOn: localDate(now, timezone), endsOn: input.endsOn }, timezone, now).endsAt } : datesOf(input, timezone, now);
  await assertHoldable(tx, sub, plan, dates);
  if (actor.kind === 'member') await assertMemberMay(tx, sub, dates, timezone);
  const after = interrupts(dates, sub) ? dates.endsAt && withTimeReturned(sub, { ...dates, timezone }) : sub;
  return {
    feeAmount: totalOf(live?.status === 'scheduled' || live?.status === 'active' ? live.feeAmount : plan.holdFeeAmount, await findTaxRate(tx, plan.taxRateId)),
    currency: sub.currency,
    intervalUnit: plan.intervalUnit!,
    intervalCount: plan.intervalCount!,
    periodEnd: after ? after.currentPeriodEnd!.toISOString() : null,
    bookings: await bookingsIn(tx, sub, dates, now),
    timezone,
  };
}

const emitSet = (tx: Tx, hold: HoldRow, sub: SubscriptionRow) => emitHold(tx, 'subscription.hold_set', hold, sub);

/**
 * Whether a repeated request asks for the hold it made. The dates, the fee and what happens to the bookings can all be
 * changed later, so they only count while the hold is as it was made: every change says `hold_set` again, and ending one moves its end.
 */
async function sameHold(tx: Tx, hold: HoldRow, plan: typeof plans.$inferSelect, input: HoldInput): Promise<boolean> {
  if (hold.reason !== input.reason || hold.note !== (input.note || null)) return false;
  const [said] = await tx
    .select({ times: count() })
    .from(outboxEvents)
    .where(
      and(
        gte(outboxEvents.occurredAt, hold.createdAt),
        inArray(outboxEvents.type, ['subscription.hold_requested', 'subscription.hold_set']),
        sql`${outboxEvents.payload} ->> 'holdId' = ${hold.id}`,
      ),
    );
  if (said!.times > 1 || hold.status === 'ended') return true;
  const dayOf = (at: Date | null) => at && localDate(at, hold.timezone);
  if (dayOf(hold.startsAt) !== input.startsOn || dayOf(hold.endsAt) !== (input.endsOn ?? null)) return false;
  // Left out once the bookings are canceled, because there is nothing to decide any more.
  if (input.bookings && input.bookings !== hold.bookings) return false;
  return input.waiveFee ? hold.feeAmount === 0 : hold.feeAmount > 0 || plan.holdFeeAmount === 0;
}

/** Put a membership on hold, or ask for it if that is all the gym lets members do. A repeated request changes nothing. */
export async function createHold(deps: BillingDeps, orgId: string, subscriptionId: string, actor: HoldActor, input: HoldInput, now: Date): Promise<void> {
  const holdId = await deps.db.withOrg(orgId, async (tx) => {
    // What a member may do is counted over all of their memberships, so those are locked together, in one order.
    if (actor.kind === 'member') await tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.personId, actor.personId)).orderBy(asc(subscriptions.id)).for('update');
    const { sub, plan } = await findSubscription(tx, subscriptionId, actor);
    const [earlier] = await tx.select().from(membershipHolds).where(eq(membershipHolds.requestId, input.requestId));
    if (earlier) {
      if (earlier.subscriptionId !== sub.id) throw conflict('This request id was already used for something else');
      if (!(await sameHold(tx, earlier, plan, input))) throw alreadySent();
      return earlier.id;
    }
    const live = await liveHold(tx, sub.id);
    if (live) throw conflict(live.status === 'requested' ? 'A hold has already been asked for. It has to be answered first' : 'This membership already has a hold. Change or end that one');
    const timezone = await orgTimezone(tx, orgId);
    const dates = datesOf(input, timezone, now);
    await assertHoldable(tx, sub, plan, dates);
    if (actor.kind === 'member') await assertNotTooOften(tx, actor.personId, now);
    const may = actor.kind === 'member' ? await assertMemberMay(tx, sub, dates, timezone) : 'start';
    await assertBookingsDecided(tx, sub, dates, input.bookings, now);
    const agreed = { ...dates, timezone, feeAmount: input.waiveFee ? 0 : plan.holdFeeAmount };
    const [hold] = await tx
      .insert(membershipHolds)
      .values({
        ...agreed,
        orgId,
        subscriptionId: sub.id,
        status: may === 'request' ? 'requested' : 'scheduled',
        nextFeeAt: may === 'request' ? null : nextFee(agreed, plan, false, now),
        reason: input.reason,
        note: input.note || null,
        byMember: actor.kind === 'member',
        bookings: input.bookings ?? null,
        requestId: input.requestId,
        createdBy: actor.userId,
      })
      .returning();
    if (may === 'request') await emitHold(tx, 'subscription.hold_requested', hold!, sub);
    else await emitSet(tx, hold!, sub);
    return hold!.id;
  }).catch(requestIdTaken);
  await carryOut(deps, orgId, holdId, now);
}

/** Lock the membership of a hold and read the hold under that lock. */
async function lockHold(tx: Tx, holdId: string, actor: HoldActor) {
  const [peek] = await tx.select({ subscriptionId: membershipHolds.subscriptionId }).from(membershipHolds).where(eq(membershipHolds.id, holdId));
  if (!peek) throw notFound('Hold not found');
  const { sub, plan } = await findSubscription(tx, peek.subscriptionId, actor);
  const [hold] = await tx.select().from(membershipHolds).where(eq(membershipHolds.id, holdId));
  return { sub, plan, hold: hold! };
}

const answered = (hold: HoldRow) => conflict(hold.status === 'canceled' ? 'This request has been withdrawn' : 'This request has already been answered');

/** Agree to a hold a member asked for. One that was to begin in the meantime begins now. */
export async function approveHold(deps: BillingDeps, orgId: string, holdId: string, actor: HoldActor, input: z.infer<typeof api.ApproveHoldBody>, now: Date): Promise<string> {
  const subscriptionId = await deps.db.withOrg(orgId, async (tx) => {
    const { sub, plan, hold } = await lockHold(tx, holdId, actor);
    if (hold.status !== 'requested') throw answered(hold);
    const dates = { startsAt: hold.startsAt > now ? hold.startsAt : now, endsAt: hold.endsAt };
    if (dates.endsAt! <= now) throw conflict('The time they asked for has passed. Decline the request, and add another hold if they still need one');
    await assertHoldable(tx, sub, plan, dates);
    const bookings = input.bookings ?? hold.bookings;
    await assertBookingsDecided(tx, sub, dates, bookings, now);
    const agreed = { ...dates, timezone: hold.timezone, feeAmount: input.waiveFee ? 0 : hold.feeAmount };
    await tx
      .update(membershipHolds)
      .set({ ...agreed, bookings, status: 'scheduled', nextFeeAt: nextFee(agreed, plan, false, now) })
      .where(eq(membershipHolds.id, hold.id));
    await emitSet(tx, hold, sub);
    return sub.id;
  });
  await carryOut(deps, orgId, holdId, now);
  return subscriptionId;
}

export async function declineHold(tx: Tx, holdId: string, actor: HoldActor): Promise<string> {
  const { sub, hold } = await lockHold(tx, holdId, actor);
  if (hold.status !== 'requested') throw answered(hold);
  await tx.update(membershipHolds).set({ status: 'declined' }).where(eq(membershipHolds.id, hold.id));
  await emitHold(tx, 'subscription.hold_declined', hold, sub);
  return sub.id;
}

/** Move the end of a hold that is agreed and not over. */
export async function changeHold(deps: BillingDeps, orgId: string, holdId: string, actor: HoldActor, { endsOn, bookings }: z.infer<typeof api.ChangeHoldBody>, now: Date): Promise<string> {
  const subscriptionId = await deps.db.withOrg(orgId, async (tx) => {
    const { sub, plan, hold } = await lockHold(tx, holdId, actor);
    if (hold.status !== 'scheduled' && hold.status !== 'active') throw conflict('This hold is over');
    if (hold.endsAt && hold.endsAt <= now) throw conflict('This hold is over');
    const begun = hold.startsAt <= now;
    // It has to end after today, or after the day it begins; to end it today there is a button.
    const { endsAt } = datesOf({ startsOn: localDate(begun ? now : hold.startsAt, hold.timezone), endsOn }, hold.timezone, now);
    const changed = { ...hold, endsAt };
    assertRunsAgain(sub, changed);
    await assertBookingsDecided(tx, sub, changed, bookings, now);
    // A fee that is due and not billed yet stays due.
    const nextFeeAt = hold.nextFeeAt && hold.nextFeeAt <= now ? hold.nextFeeAt : nextFee(changed, plan, begun, now);
    await tx
      .update(membershipHolds)
      .set({ endsAt, nextFeeAt, ...(bookings ? { bookings, bookingsCanceledAt: null } : {}) })
      .where(eq(membershipHolds.id, hold.id));
    await emitSet(tx, hold, sub);
    return sub.id;
  });
  await carryOut(deps, orgId, holdId, now);
  return subscriptionId;
}

/** Run the membership again from now on, call off a hold to come, or withdraw a request. Ending one that is over changes nothing. */
export async function finishHold(deps: BillingDeps, orgId: string, holdId: string, actor: HoldActor, now: Date): Promise<string> {
  const subscriptionId = await deps.db.withOrg(orgId, async (tx) => {
    const { sub, hold } = await lockHold(tx, holdId, actor);
    if (actor.kind === 'member' && hold.status !== 'requested' && (await getBillingSettings(tx)).memberHolds !== 'start') {
      throw forbidden('Please ask the gym to end the hold');
    }
    if (hold.status === 'requested' || hold.status === 'scheduled' || hold.status === 'active') await endHold(tx, sub, hold, now);
    return sub.id;
  });
  // If the paid time was used up when the hold began, the next period begins now and not when the job next runs.
  await renew(deps, orgId, subscriptionId, now);
  return subscriptionId;
}

// Carrying it out ------------------------------------------------------------------

/** What an agreed hold brings with it at once. Anything cut off here is picked up by the job. */
async function carryOut(deps: BillingDeps, orgId: string, holdId: string, now: Date): Promise<void> {
  await passHold(deps, orgId, holdId, now);
  // A booking that cannot be canceled now, say because its class is being changed, is tried again.
  await cancelHeldBookings(deps, orgId, holdId, now).catch(() => undefined);
}

/** Let time pass for a hold: do what is due, collect its fee, and renew the membership if the hold that ended was all that kept it from that. */
export async function passHold(deps: BillingDeps, orgId: string, holdId: string, now: Date): Promise<void> {
  const { attempt, subscriptionId } = await deps.db.withOrg(orgId, async (tx) => {
    const attempt = await advanceHold(tx, orgId, holdId, now);
    const [hold] = await tx.select({ subscriptionId: membershipHolds.subscriptionId }).from(membershipHolds).where(eq(membershipHolds.id, holdId));
    return { attempt, subscriptionId: hold!.subscriptionId };
  });
  if (attempt) await collect(deps, attempt, now);
  await renew(deps, orgId, subscriptionId, now);
}

/**
 * Cancel the bookings in a hold, as was chosen. Each has a transaction of its
 * own, because canceling locks the class before the membership and a hold locks
 * the membership first. Nothing can be booked on the membership any more by
 * then. A member who starts a hold cannot escape the rules for canceling late.
 */
export async function cancelHeldBookings(deps: BillingDeps, orgId: string, holdId: string, now: Date): Promise<void> {
  const found = await deps.db.withOrg(orgId, async (tx) => {
    const [row] = await tx
      .select({ hold: membershipHolds, sub: subscriptions })
      .from(membershipHolds)
      .innerJoin(subscriptions, eq(subscriptions.id, membershipHolds.subscriptionId))
      .where(and(eq(membershipHolds.id, holdId), eq(membershipHolds.bookings, 'cancel'), isNull(membershipHolds.bookingsCanceledAt), inArray(membershipHolds.status, ['scheduled', 'active'])));
    return row && { ...row, bookings: await bookingsIn(tx, row.sub, row.hold, now) };
  });
  if (!found) return;
  const { hold, sub, bookings } = found;
  const actor = hold.byMember || !hold.createdBy ? ({ kind: 'client', personId: sub.personId, userId: null } as const) : ({ kind: 'staff', userId: hold.createdBy } as const);
  for (const booking of bookings) {
    if (booking.kind === 'class') await deps.db.withOrg(orgId, (tx) => cancelReservation(tx, booking.id, { now }));
    else await moveMoney(deps, orgId, await deps.db.withOrg(orgId, (tx) => cancelBooking(tx, booking.id, actor, { applyPolicy: hold.byMember }, now)), now);
  }
  await deps.db.withOrg(orgId, (tx) => tx.update(membershipHolds).set({ bookingsCanceledAt: now }).where(eq(membershipHolds.id, hold.id)));
}

// As shown ------------------------------------------------------------------------

/** Everyone who is on hold, will be, or asks to be: requests first, then by when the hold begins. */
export async function listHolds(tx: Tx, orgId: string): Promise<Array<z.infer<typeof api.HoldEntry>>> {
  const timezone = await orgTimezone(tx, orgId);
  const rows = await tx
    .select({ hold: membershipHolds, person: { id: people.id, firstName: people.firstName, lastName: people.lastName }, planName: plans.name })
    .from(membershipHolds)
    .innerJoin(subscriptions, eq(subscriptions.id, membershipHolds.subscriptionId))
    .innerJoin(people, eq(people.id, subscriptions.personId))
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(inArray(membershipHolds.status, ['requested', 'scheduled', 'active']))
    .orderBy(sql`${membershipHolds.status} <> 'requested'`, asc(membershipHolds.startsAt), asc(membershipHolds.id));
  return rows.map(({ hold, ...row }) => ({ ...toHold(hold), reason: hold.reason, ...row, timezone }));
}
