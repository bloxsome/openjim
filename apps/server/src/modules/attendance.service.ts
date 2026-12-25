import type { api } from '@openjim/contracts';
import { and, asc, desc, eq, gt, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../db/client.js';
import { checkins, locations, people, reservations, subscriptions } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { badRequest, HttpError, notFound } from '../lib/errors.js';
import type { CheckinSettings } from './checkin/settings.js';
import {
  classVisit,
  explainRefusal,
  findEntitlement,
  holdCredit,
  lockMembershipsOf,
  missingRequiredDocuments,
  releaseCredit,
  type Entitlement,
  type Visit,
} from './eligibility.js';
import { agreedHold, holdsAt } from './billing/holds.js';
import { lockSession, type SessionRow } from './schedule.service.js';

/** Most check-ins one history request returns. */
export const CHECKIN_HISTORY_LIMIT = 100;

export type ReservationRow = typeof reservations.$inferSelect;
export type CheckinRow = typeof checkins.$inferSelect;
export type CheckinProblem = z.infer<typeof api.CheckinProblem>;

/** Why a booking or check-in was refused. Clients switch on `code`; `message` is for people. */
export const refusals = {
  sessionCanceled: () => new HttpError(409, 'session_canceled', 'This class has been canceled'),
  sessionStarted: () => new HttpError(409, 'session_started', 'This class has already started'),
  checkedIn: () => new HttpError(409, 'checked_in', 'Already checked in to this class. Ask the front desk to change it'),
  alreadyBooked: (status: string) =>
    new HttpError(409, 'already_booked', status === 'waitlisted' ? 'Already on the waitlist for this class' : 'Already booked into this class'),
  waiverRequired: (names: string[]) =>
    new HttpError(403, 'waiver_required', `These documents must be signed first: ${names.join(', ')}`),
  notCovered: ({ code, message }: Uncovered) => new HttpError(403, code, message),
  notBooked: () => new HttpError(409, 'not_booked', 'This person does not have a booked spot in this class'),
  onWaitlist: () => new HttpError(409, 'not_booked', 'Still on the waitlist for this class'),
  classFull: () => new HttpError(409, 'class_full', 'This class is full'),
  checkinNotOpen: (minutes: number) => new HttpError(409, 'checkin_not_open', `Check-in opens ${minutes} minutes before the class starts`),
  checkinClosed: () => new HttpError(409, 'checkin_closed', 'This class has ended'),
};

export const toCheckin = (c: CheckinRow) => ({
  id: c.id,
  personId: c.personId,
  sessionId: c.sessionId,
  appointmentId: c.appointmentId,
  locationId: c.locationId,
  method: c.method,
  checkedInAt: c.checkedInAt.toISOString(),
  problems: c.problems as CheckinProblem[],
});
/** With what staff wrote about it, which is not for the member. */
export const toStaffCheckin = (c: CheckinRow) => ({ ...toCheckin(c), overrideReason: c.overrideReason, overriddenByUserId: c.overriddenByUserId });

// Reservations as the API shows them -------------------------------------------

export interface ReservationView {
  id: string;
  sessionId: string;
  personId: string;
  status: 'booked' | 'waitlisted' | 'canceled';
  waitlistPosition: number | null;
  checkedIn: boolean;
  createdAt: string;
}

// The queue is ordered by (created_at, id); created_at is taken from the wall
// clock while the session lock is held, so it reflects the order people joined.
const reservationFields = sql`
  r.id,
  r.session_id as "sessionId",
  r.person_id as "personId",
  r.status,
  case when r.status = 'waitlisted' then (
    select count(*)::int from reservations w
    where w.session_id = r.session_id and w.status = 'waitlisted' and (w.created_at, w.id) <= (r.created_at, r.id)
  ) end as "waitlistPosition",
  exists (select 1 from checkins c where c.session_id = r.session_id and c.person_id = r.person_id) as "checkedIn",
  to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt"`;

export async function reservationView(tx: Tx, reservationId: string): Promise<ReservationView> {
  const result = await tx.execute<ReservationView & Record<string, unknown>>(
    sql`select ${reservationFields} from reservations r where r.id = ${reservationId}`,
  );
  const row = result.rows[0];
  if (!row) throw notFound('Reservation not found');
  return row;
}

export type RosterRow = ReservationView & { person: { id: string; firstName: string; lastName: string }; trial: boolean };

/** Booked people in booking order, then the waitlist in queue order. */
export async function roster(tx: Tx, sessionId: string): Promise<RosterRow[]> {
  const result = await tx.execute<ReservationView & { firstName: string; lastName: string; trial: boolean } & Record<string, unknown>>(sql`
    select ${reservationFields}, p.first_name as "firstName", p.last_name as "lastName",
      exists (select 1 from subscriptions s join plans t on t.id = s.plan_id where s.id = r.subscription_id and t.trial) as trial
    from reservations r
    join people p on p.id = r.person_id
    where r.session_id = ${sessionId} and r.status <> 'canceled'
    order by (r.status = 'waitlisted'), r.created_at, r.id`);
  return result.rows.map(({ firstName, lastName, ...view }) => ({ ...view, person: { id: view.personId, firstName, lastName } }));
}

/** A person's live reservations for classes that have not ended, soonest first. */
export async function upcomingReservations(tx: Tx, personId: string, now: Date): Promise<ReservationView[]> {
  const result = await tx.execute<ReservationView & Record<string, unknown>>(sql`
    select ${reservationFields}
    from reservations r
    join class_sessions s on s.id = r.session_id
    where r.person_id = ${personId} and r.status <> 'canceled' and s.status = 'scheduled'
      and s.ends_at > ${now.toISOString()}::timestamptz
    order by s.starts_at, r.id`);
  return result.rows;
}

// Booking ---------------------------------------------------------------------

export async function assertPerson(tx: Tx, personId: string): Promise<void> {
  const [person] = await tx.select({ id: people.id }).from(people).where(eq(people.id, personId));
  if (!person) throw notFound('Person not found');
}

async function liveReservation(tx: Tx, sessionId: string, personId: string): Promise<ReservationRow | undefined> {
  const [row] = await tx
    .select()
    .from(reservations)
    .where(and(eq(reservations.sessionId, sessionId), eq(reservations.personId, personId), ne(reservations.status, 'canceled')));
  return row;
}

async function bookedCount(tx: Tx, sessionId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(reservations)
    .where(and(eq(reservations.sessionId, sessionId), eq(reservations.status, 'booked')));
  return row!.n;
}

/** Why nothing pays for a visit. The message also says which plans would. */
export interface Uncovered {
  code: Exclude<CheckinProblem, 'not_booked' | 'waiver_required'>;
  message: string;
}

export async function coverFor(tx: Tx, personId: string, visit: Visit): Promise<{ entitlement: Entitlement; uncovered?: undefined } | { entitlement?: undefined; uncovered: Uncovered }> {
  const found = await findEntitlement(tx, personId, visit);
  if ('entitlement' in found) return found;
  const { reason, message } = await explainRefusal(tx, found.refusal, visit);
  // Plans that do not fit and periods that end too soon are, for the gym's rules, the same as having none.
  return { uncovered: { code: reason === 'past_due' || reason === 'no_credits' ? reason : 'no_membership', message } };
}

/** The columns of a booking that record what pays for it, taking a credit if the entitlement counts them. */
export async function spendEntitlement(tx: Tx, { subscriptionId, usesCredit }: Entitlement): Promise<{ subscriptionId: string; creditHeld: boolean }> {
  if (usesCredit) await holdCredit(tx, subscriptionId);
  return { subscriptionId, creditHeld: usesCredit };
}

async function insertReservation(
  tx: Tx,
  session: SessionRow,
  personId: string,
  values: { status: 'booked' | 'waitlisted'; subscriptionId: string | null; creditHeld: boolean },
): Promise<ReservationRow> {
  const [row] = await tx
    .insert(reservations)
    // now() is the transaction's start time, which is before it waited for the session lock.
    .values({ orgId: session.orgId, sessionId: session.id, personId, ...values, createdAt: sql`clock_timestamp()` })
    .returning();
  await emit(tx, session.orgId, values.status === 'booked' ? 'reservation.booked' : 'reservation.waitlisted', {
    reservationId: row!.id,
    sessionId: session.id,
    personId,
  });
  return row!;
}

/**
 * Book `personId` into a session, or onto its waitlist when it is full.
 * `session` must be locked (lockSession): the lock is what stops two requests
 * from both seeing the last free spot.
 *
 * `override` is the staff escape hatch: it skips the waiver, membership,
 * capacity and start-time checks and takes no credit, but a canceled class and
 * a duplicate booking are still refused. `signLater` sets aside only the waiver
 * check, which check-in repeats.
 */
export async function book(tx: Tx, session: SessionRow, personId: string, opts: { override: boolean; signLater?: boolean; now: Date }): Promise<ReservationRow> {
  if (session.status !== 'scheduled') throw refusals.sessionCanceled();
  if (!opts.override && session.startsAt.getTime() <= opts.now.getTime()) throw refusals.sessionStarted();
  const existing = await liveReservation(tx, session.id, personId);
  if (existing) throw refusals.alreadyBooked(existing.status);

  if (opts.override) return insertReservation(tx, session, personId, { status: 'booked', subscriptionId: null, creditHeld: false });

  const missing = opts.signLater ? [] : await missingRequiredDocuments(tx, personId);
  if (missing.length > 0) throw refusals.waiverRequired(missing.map((d) => d.name));
  // Checked before capacity so that someone who could never take a spot does not sit on the waitlist.
  const { entitlement, uncovered } = await coverFor(tx, personId, classVisit(session));
  if (uncovered) throw refusals.notCovered(uncovered);

  if ((await bookedCount(tx, session.id)) >= session.capacity) {
    return insertReservation(tx, session, personId, { status: 'waitlisted', subscriptionId: null, creditHeld: false });
  }
  return insertReservation(tx, session, personId, { status: 'booked', ...(await spendEntitlement(tx, entitlement)) });
}

/**
 * Give free spots to the waitlist, earliest first. Entitlement is checked
 * again now, because a membership can lapse, a pack run out or a plan's rules change while
 * someone waits; such a person keeps their place and the next one is tried.
 * `session` must be locked. Returns how many people were promoted.
 */
export async function promoteWaitlist(tx: Tx, session: SessionRow, now: Date): Promise<number> {
  if (session.status !== 'scheduled' || session.startsAt.getTime() <= now.getTime()) return 0;
  let free = session.capacity - (await bookedCount(tx, session.id));
  if (free <= 0) return 0;
  await lockMembershipsOf(tx, [session.id]);

  const waiting = await tx
    .select()
    .from(reservations)
    .where(and(eq(reservations.sessionId, session.id), eq(reservations.status, 'waitlisted')))
    .orderBy(asc(reservations.createdAt), asc(reservations.id))
    .for('update');
  let promoted = 0;
  for (const reservation of waiting) {
    if (free <= 0) break;
    const found = await findEntitlement(tx, reservation.personId, classVisit(session));
    if (!('entitlement' in found)) continue;
    await tx.update(reservations).set({ status: 'booked', ...(await spendEntitlement(tx, found.entitlement)) }).where(eq(reservations.id, reservation.id));
    await emit(tx, session.orgId, 'reservation.promoted', {
      reservationId: reservation.id,
      sessionId: session.id,
      personId: reservation.personId,
    });
    free -= 1;
    promoted += 1;
  }
  return promoted;
}

/**
 * Cancel a reservation, return its credit and hand the spot to the waitlist,
 * all in the caller's transaction. With `asPersonId` the reservation must
 * belong to that person, who must not be checked in, and the class must not have started. Canceling a
 * reservation that is already canceled changes nothing.
 */
export async function cancelReservation(tx: Tx, reservationId: string, opts: { asPersonId?: string; now: Date }): Promise<void> {
  const filters: SQL[] = [eq(reservations.id, reservationId)];
  if (opts.asPersonId) filters.push(eq(reservations.personId, opts.asPersonId));
  const [found] = await tx.select({ sessionId: reservations.sessionId }).from(reservations).where(and(...filters));
  if (!found) throw notFound('Reservation not found');

  // Session first, then the reservation: the same order booking and promotion use.
  const session = await lockSession(tx, found.sessionId);
  if (!session) throw notFound('Reservation not found');
  const [reservation] = await tx.select().from(reservations).where(eq(reservations.id, reservationId)).for('update');
  if (!reservation || reservation.status === 'canceled') return;
  if (opts.asPersonId) {
    if (session.startsAt.getTime() <= opts.now.getTime()) throw refusals.sessionStarted();
    // They are here: giving the credit back now would make the class free.
    const [here] = await tx.select({ id: checkins.id }).from(checkins).where(and(eq(checkins.sessionId, session.id), eq(checkins.personId, opts.asPersonId)));
    if (here) throw refusals.checkedIn();
  }

  await lockMembershipsOf(tx, [session.id]);
  await tx.update(reservations).set({ status: 'canceled', canceledAt: opts.now, creditHeld: false }).where(eq(reservations.id, reservation.id));
  if (reservation.creditHeld && reservation.subscriptionId) await releaseCredit(tx, reservation.subscriptionId);
  await emit(tx, session.orgId, 'reservation.canceled', {
    reservationId: reservation.id,
    sessionId: session.id,
    personId: reservation.personId,
  });
  await promoteWaitlist(tx, session, opts.now);
}

// Check-in --------------------------------------------------------------------

export interface CheckinContext {
  method: CheckinRow['method'];
  settings: CheckinSettings;
  now: Date;
  /** A staff member sets the rules aside. What they set aside and why is kept with the check-in. */
  override?: { userId: string; reason: string } | undefined;
}

function policyFor(problem: CheckinProblem, settings: CheckinSettings): CheckinSettings['waiverPolicy'] {
  switch (problem) {
    case 'waiver_required':
      return settings.waiverPolicy;
    case 'past_due':
      return settings.pastDuePolicy;
    case 'not_booked':
      return 'block';
    default:
      return settings.membershipPolicy;
  }
}

type Admission = Pick<CheckinRow, 'problems' | 'overrideReason' | 'overriddenByUserId'>;

/**
 * The one place that decides whether what speaks against a check-in stops it.
 * Staff, kiosk and app all come through here. Throws the refusal, or returns
 * what to record about having let the person in.
 */
export async function admit(
  tx: Tx,
  personId: string,
  against: { notBooked?: boolean; uncovered: Uncovered | undefined },
  { settings, override }: CheckinContext,
): Promise<Admission> {
  const unsigned = (await missingRequiredDocuments(tx, personId)).map((d) => d.name);
  const found: Array<{ problem: CheckinProblem; error: HttpError }> = [];
  if (against.notBooked) found.push({ problem: 'not_booked', error: refusals.notBooked() });
  if (unsigned.length > 0) found.push({ problem: 'waiver_required', error: refusals.waiverRequired(unsigned) });
  if (against.uncovered) found.push({ problem: against.uncovered.code, error: refusals.notCovered(against.uncovered) });
  const blocking = found.filter((f) => policyFor(f.problem, settings) === 'block').map((f) => f.error);
  if (blocking.length > 0 && !override) {
    const [first] = blocking;
    // Some of the messages end in a full stop, others do not.
    throw new HttpError(first!.statusCode, first!.code, blocking.length === 1 ? first!.message : blocking.map((e) => e.message.replace(/\.?$/, '.')).join(' '));
  }
  const overridden = blocking.length > 0 ? override : undefined;
  return {
    problems: found.map((f) => f.problem).filter((p) => policyFor(p, settings) !== 'allow'),
    overrideReason: overridden?.reason ?? null,
    overriddenByUserId: overridden?.userId ?? null,
  };
}

/** Whether a booked spot is still paid for: a membership can lapse, fall behind or go on hold between booking and class. */
export async function whyBookingUncovered(
  tx: Tx,
  booking: Pick<ReservationRow, 'personId' | 'subscriptionId' | 'creditHeld'>,
  visit: Visit,
): Promise<Uncovered | undefined> {
  // Staff gave them the spot whatever their membership.
  if (!booking.subscriptionId) return undefined;
  const [sub] = await tx.select({ status: subscriptions.status }).from(subscriptions).where(eq(subscriptions.id, booking.subscriptionId));
  const hold = await agreedHold(tx, booking.subscriptionId);
  // A credit held for this booking has been paid for, even if the pack has expired since. On hold, it waits for another class.
  if (hold && holdsAt(hold, visit.at)) return (await coverFor(tx, booking.personId, visit)).uncovered;
  if (sub?.status === 'active' || (booking.creditHeld && sub?.status !== 'past_due')) return undefined;
  return (await coverFor(tx, booking.personId, visit)).uncovered;
}

export async function insertCheckin(
  tx: Tx,
  orgId: string,
  values: { personId: string; sessionId?: string; appointmentId?: string; locationId: string } & Admission,
  { method, now }: CheckinContext,
): Promise<CheckinRow> {
  const [row] = await tx.insert(checkins).values({ orgId, ...values, method, checkedInAt: now }).returning();
  await emit(tx, orgId, 'checkin.created', { checkinId: row!.id, personId: row!.personId, sessionId: row!.sessionId, appointmentId: row!.appointmentId, method: row!.method });
  return row!;
}

export const checkinOpensAt = (session: { startsAt: Date }, settings: CheckinSettings) =>
  new Date(session.startsAt.getTime() - settings.opensMinutesBefore * 60_000);

/**
 * Check a person in to a class. They need a booked spot, except that
 * - staff may override, which gives them one on the spot (a walk-in, or someone
 *   on the waitlist) and takes no credit;
 * - with `walkIn`, someone without a booking gets a free spot by the rules of
 *   this check-in, until the class starts, and pays for it as for a booking.
 * `selfService` applies the check-in window. A second check-in to the same class
 * returns the first one with `created: false` and changes nothing.
 */
export async function checkInToSession(
  tx: Tx,
  sessionId: string,
  personId: string,
  ctx: CheckinContext & { selfService?: boolean; walkIn?: boolean },
): Promise<{ checkin: CheckinRow; created: boolean }> {
  const { now, settings } = ctx;
  const session = await lockSession(tx, sessionId);
  if (!session) throw notFound('Class not found');
  const [existing] = await tx
    .select()
    .from(checkins)
    .where(and(eq(checkins.sessionId, session.id), eq(checkins.personId, personId)));
  if (existing) return { checkin: existing, created: false };
  if (session.status !== 'scheduled') throw refusals.sessionCanceled();
  if (ctx.selfService) {
    if (now < checkinOpensAt(session, settings)) throw refusals.checkinNotOpen(settings.opensMinutesBefore);
    if (now > session.endsAt) throw refusals.checkinClosed();
  }

  const record = async (admission: Admission) => ({
    checkin: await insertCheckin(tx, session.orgId, { personId, sessionId: session.id, locationId: session.locationId, ...admission }, ctx),
    created: true,
  });
  const reservation = await liveReservation(tx, session.id, personId);
  if (reservation?.status === 'booked') {
    return record(await admit(tx, personId, { uncovered: await whyBookingUncovered(tx, reservation, classVisit(session)) }, ctx));
  }

  if (ctx.walkIn) {
    if (reservation) throw refusals.onWaitlist();
    if (session.startsAt <= now) throw refusals.sessionStarted();
    if ((await bookedCount(tx, session.id)) >= session.capacity) throw refusals.classFull();
  }
  const { entitlement, uncovered } = await coverFor(tx, personId, classVisit(session));
  const admission = await admit(tx, personId, { notBooked: !ctx.walkIn, uncovered }, ctx);

  if (reservation) {
    await tx.update(reservations).set({ status: 'booked' }).where(eq(reservations.id, reservation.id));
    await emit(tx, session.orgId, 'reservation.promoted', { reservationId: reservation.id, sessionId: session.id, personId });
  } else {
    const paidBy = ctx.walkIn && entitlement ? await spendEntitlement(tx, entitlement) : { subscriptionId: null, creditHeld: false };
    await insertReservation(tx, session, personId, { status: 'booked', ...paidBy });
  }
  return record(admission);
}

/**
 * Record an open-gym visit. A membership that counts credits is charged one,
 * and that credit is spent, not held. Checking in again within the time the
 * gym has set returns the visit that is already there.
 */
export async function checkInToOpenGym(
  tx: Tx,
  orgId: string,
  personId: string,
  locationId: string,
  ctx: CheckinContext,
): Promise<{ checkin: CheckinRow; created: boolean }> {
  const [location] = await tx.select({ id: locations.id }).from(locations).where(eq(locations.id, locationId));
  if (!location) throw badRequest('Unknown location');
  // Two taps, or a tap at the kiosk and one by staff, run one after the other. This lock lets rows that refer to the person be written meanwhile.
  await tx.select({ id: people.id }).from(people).where(eq(people.id, personId)).for('no key update');
  const [recent] = await tx
    .select()
    .from(checkins)
    .where(
      and(
        eq(checkins.personId, personId),
        eq(checkins.locationId, locationId),
        isNull(checkins.sessionId),
        isNull(checkins.appointmentId),
        gt(checkins.checkedInAt, new Date(ctx.now.getTime() - ctx.settings.repeatMinutes * 60_000)),
      ),
    )
    .orderBy(desc(checkins.checkedInAt))
    .limit(1);
  if (recent) return { checkin: recent, created: false };

  const { entitlement, uncovered } = await coverFor(tx, personId, { kind: 'open_gym', at: ctx.now, locationId });
  const admission = await admit(tx, personId, { uncovered }, ctx);
  if (entitlement) await spendEntitlement(tx, entitlement);
  return { checkin: await insertCheckin(tx, orgId, { personId, locationId, ...admission }, ctx), created: true };
}

export async function checkinHistory(tx: Tx, personId: string): Promise<Array<{ checkin: CheckinRow; timezone: string }>> {
  return tx
    .select({ checkin: checkins, timezone: locations.timezone })
    .from(checkins)
    .innerJoin(locations, eq(locations.id, checkins.locationId))
    .where(eq(checkins.personId, personId))
    .orderBy(desc(checkins.checkedInAt), desc(checkins.id))
    .limit(CHECKIN_HISTORY_LIMIT);
}
