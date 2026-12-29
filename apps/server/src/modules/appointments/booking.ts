import { and, eq, ne } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, checkins, invoices } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';
import { formatDay } from '../../lib/format.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import {
  admit,
  checkinOpensAt,
  coverFor,
  insertCheckin,
  refusals,
  spendEntitlement,
  whyBookingUncovered,
  type CheckinContext,
  type CheckinRow,
  type Uncovered,
} from '../attendance.service.js';
import { requirePerson } from '../billing/person.js';
import { lockCoaches } from '../coaching/assignments.js';
import { missingRequiredDocuments, stillPays } from '../eligibility.js';
import { assertLocation } from '../schedule.service.js';
import { asBooked, assertFree, findShared, insertAppointment, lockAppointment, relocate, removeIfEmpty, slotTaken, type BookedBy, type Place } from './calendar.js';
import { declineOf, type Attempt } from '../billing/charging.js';
import {
  chargeFee,
  emitBooked,
  forfeit,
  giveBack,
  owePriceAgain,
  payFor,
  payPlanned,
  takeBackFee,
  unfinishedAttempt,
  visitOf,
  type AfterCommit,
  type AppointmentRow,
  type BookingRow,
  type Fee,
  type PaymentChoice,
} from './payment.js';
import { getType, type TypeRow } from './types.js';

const alreadyIn = () => new HttpError(409, 'already_booked', 'Already booked into this appointment');

/** Members change their own bookings only. */
export type Actor = { kind: 'client'; personId: string; userId: string | null } | { kind: 'staff'; userId: string };
/** Whoever moves a booking, with what staff may set aside. */
export type Mover = Actor & BookedBy;
const personOf = (actor: Actor) => (actor.kind === 'client' ? actor.personId : undefined);

export async function liveBooking(tx: Tx, appointmentId: string, personId: string): Promise<BookingRow | undefined> {
  const [row] = await tx
    .select()
    .from(appointmentBookings)
    .where(and(eq(appointmentBookings.appointmentId, appointmentId), eq(appointmentBookings.personId, personId), ne(appointmentBookings.status, 'canceled')))
    .for('update');
  return row;
}

// Booking --------------------------------------------------------------------------

export interface NewBooking extends Place {
  requestId: string;
  typeId: string;
  personId: string;
  payment?: PaymentChoice | undefined;
  by: BookedBy;
  byUserId: string | null;
  /** The member who books, for themselves or a child, and so pays with a method of their own. */
  chosenBy?: string;
  /** Set for someone without an account, who signs what is required at the gym. */
  guestToken?: string;
  /** What was sent, when that says more than the fields above: a repeated request has to say the same. */
  sent?: object;
}

export interface Booked {
  booking: BookingRow;
  /** Its first charge, to be made once this transaction has committed. */
  attempt?: Attempt | undefined;
}

/** What an earlier request with this id has booked, with its charge if that still has to be asked about. */
async function repeatedBooking(tx: Tx, requestId: string, hash: string, personId?: string): Promise<Booked | undefined> {
  const [booking] = await tx.select().from(appointmentBookings).where(eq(appointmentBookings.requestId, requestId));
  if (!booking) return undefined;
  // One whose charge was declined booked nothing, whatever is asked for now.
  const declined = booking.status === 'canceled' && booking.invoiceId && (await declineOf(tx, booking.invoiceId));
  if (!declined) assertSameRequest(booking, hash);
  if (personId && booking.personId !== personId) throw conflict('This request id was already used for something else');
  return { booking, attempt: await unfinishedAttempt(tx, booking) };
}

/**
 * Give someone a place: in an appointment of their own, or in one of this type
 * at that time that still has room. The coach's row stays locked, so of two
 * people after the last place one gets it and the other is told it is gone.
 */
export async function bookAppointment(tx: Tx, input: NewBooking, now: Date): Promise<Booked> {
  const { startsAt, coachUserId, locationId } = input;
  const place = { startsAt, coachUserId, locationId };
  // What staff set aside is left out: it only decides whether the same booking can be made.
  const hash = requestHash(input.sent ?? { typeId: input.typeId, personId: input.personId, payment: input.payment, ...place });
  const earlier = await repeatedBooking(tx, input.requestId, hash, input.personId);
  if (earlier) return earlier;
  const type = await getType(tx, input.typeId);
  if (!type.active) throw conflict(`${type.name} is no longer offered`);
  await requirePerson(tx, input.personId);
  const mayOverride = input.by.kind === 'staff' && input.by.override;
  if (!mayOverride && !input.guestToken) {
    const missing = await missingRequiredDocuments(tx, input.personId);
    if (missing.length) throw refusals.waiverRequired(missing.map((d) => d.name));
  }

  await lockCoaches(tx, [coachUserId]);
  // The same request sent twice at once waited for the first here.
  const meanwhile = await repeatedBooking(tx, input.requestId, hash, input.personId);
  if (meanwhile) return meanwhile;

  const shared = await findShared(tx, type, place);
  // Whoever has no account has not proved whose address they gave, so they are not told what its owner has booked.
  if (shared && (await liveBooking(tx, shared.appointment.id, input.personId))) throw input.guestToken ? slotTaken() : alreadyIn();
  if (shared && shared.seatsLeft <= 0) throw slotTaken();
  // Joining others keeps the notice and horizon that apply to clients.
  if (!shared || input.by.kind === 'client') await assertFree(tx, type, place, input.by, { now });
  const { paidBy, attempt } = await payFor(tx, type, input, now);
  const appointment = shared?.appointment ?? (await insertAppointment(tx, type, place));

  const [booking] = await tx
    .insert(appointmentBookings)
    .values({ orgId: type.orgId, appointmentId: appointment.id, personId: input.personId, requestId: input.requestId, requestHash: hash, bookedByUserId: input.byUserId, guestToken: input.guestToken ?? null, ...paidBy })
    .returning()
    .catch((err: unknown) => {
      throw isUniqueViolation(err) ? conflict('This request id was already used for something else') : err;
    });
  if (!booking!.awaitingPayment) await emitBooked(tx, appointment, booking!);
  return { booking: booking!, attempt };
}

// Changing --------------------------------------------------------------------------

/** Lock a booking, of this person if one is given, with its appointment, the coaches it involves and its type. */
async function lockBooking(tx: Tx, bookingId: string, personId?: string, alsoCoaches: string[] = []) {
  const [peek] = await tx
    .select({ appointmentId: appointmentBookings.appointmentId })
    .from(appointmentBookings)
    .where(and(eq(appointmentBookings.id, bookingId), personId ? eq(appointmentBookings.personId, personId) : undefined));
  if (!peek) throw notFound('Appointment not found');
  const appointment = await lockAppointment(tx, peek.appointmentId, alsoCoaches);
  const [booking] = await tx.select().from(appointmentBookings).where(eq(appointmentBookings.id, bookingId)).for('update');
  if (booking!.appointmentId !== appointment.id) throw conflict('This appointment has just been moved. Look at it again and repeat what you wanted to do');
  return { appointment, booking: booking!, type: await getType(tx, appointment.typeId) };
}

export const cutoffOf = (type: TypeRow, startsAt: Date) => new Date(startsAt.getTime() - type.cancelCutoffMinutes * 60_000);

function assertChangeable(booking: BookingRow): void {
  if (booking.awaitingPayment) throw new HttpError(409, 'payment_pending', 'The payment for this appointment is still being confirmed. Try again in a few minutes');
  if (booking.status === 'canceled') throw conflict('This appointment has been canceled');
  if (booking.status !== 'booked') throw conflict('This appointment has already taken place');
}

/** The others with a place in an appointment. */
export const othersIn = (tx: Tx, appointmentId: string, exceptBookingId: string) =>
  tx
    .select({ id: appointmentBookings.id })
    .from(appointmentBookings)
    .where(and(eq(appointmentBookings.appointmentId, appointmentId), ne(appointmentBookings.id, exceptBookingId), ne(appointmentBookings.status, 'canceled')));

/** The appointment a booking is alone in, whose time is therefore free for it to move into. */
export async function ownAppointment(tx: Tx, bookingId: string, personId: string): Promise<string | undefined> {
  const [booking] = await tx.select().from(appointmentBookings).where(and(eq(appointmentBookings.id, bookingId), eq(appointmentBookings.personId, personId)));
  if (!booking) throw notFound('Appointment not found');
  return (await othersIn(tx, booking.appointmentId, booking.id)).length ? undefined : booking.appointmentId;
}

export const samePlace = (a: Place, b: Place) => a.startsAt.getTime() === b.startsAt.getTime() && a.coachUserId === b.coachUserId && a.locationId === b.locationId;

/**
 * Move one person's booking to another time or coach. What paid for it goes on
 * paying; only when that does not reach to the new time (a pack that has
 * expired by then) is its credit returned and another one taken, all in this
 * transaction, so no credit is lost or held twice. Members can do this until the cutoff.
 */
export async function rescheduleBooking(tx: Tx, bookingId: string, place: Place, by: Mover, now: Date): Promise<void> {
  const { appointment, booking, type } = await lockBooking(tx, bookingId, personOf(by), [place.coachUserId]);
  assertChangeable(booking);
  if (samePlace(appointment, place)) return;
  if (by.kind === 'client' && now > cutoffOf(type, appointment.startsAt)) {
    throw new HttpError(409, 'too_late', 'It is too late to move this appointment online. Cancel it, or ask the gym');
  }
  const alone = !(await othersIn(tx, appointment.id, booking.id)).length;
  const shared = await findShared(tx, type, place);
  if (shared && (await liveBooking(tx, shared.appointment.id, booking.personId))) throw alreadyIn();
  if (shared && shared.seatsLeft <= 0) throw slotTaken();
  const length = alone ? asBooked(type, appointment) : type;
  if (!shared || by.kind === 'client') await assertFree(tx, length, place, by, { now, ...(alone ? { moving: appointment.id } : {}) });

  if (booking.subscriptionId) {
    const visit = visitOf({ typeId: type.id, ...place });
    if (!(await stillPays(tx, booking.personId, { subscriptionId: booking.subscriptionId, creditHeld: booking.creditHeld }, visit))) {
      await giveBack(tx, booking);
      const { paidBy } = await payFor(tx, type, { personId: booking.personId, payment: { type: 'plan' }, ...place }, now);
      await tx.update(appointmentBookings).set({ subscriptionId: paidBy.subscriptionId, creditHeld: paidBy.creditHeld }).where(eq(appointmentBookings.id, booking.id));
    }
  }

  await putElsewhere(tx, { appointment, booking, type }, place, { alone, into: shared?.appointment, byUserId: by.userId });
}

export interface LockedBooking {
  appointment: AppointmentRow;
  booking: BookingRow;
  type: TypeRow;
}

/** Move a locked booking to a place that has been found free: with its appointment if it is `alone` in that, or `into` one that is there. */
export async function putElsewhere(
  tx: Tx,
  { appointment, booking, type }: LockedBooking,
  place: Place,
  { alone, into, byUserId, seriesId }: { alone: boolean; into?: AppointmentRow | undefined; byUserId: string | null; seriesId?: string },
): Promise<void> {
  let target: AppointmentRow;
  if (alone && !into) target = await relocate(tx, appointment, place);
  else {
    target = into ?? (await insertAppointment(tx, type, place));
    await tx.update(appointmentBookings).set({ appointmentId: target.id }).where(eq(appointmentBookings.id, booking.id));
    await removeIfEmpty(tx, appointment.id);
  }
  await emitMoved(tx, { from: appointment, to: target }, booking, { byUserId, seriesId });
}

const emitMoved = (tx: Tx, { from, to }: { from: AppointmentRow; to: AppointmentRow }, booking: BookingRow, { byUserId, seriesId }: { byUserId: string | null; seriesId?: string | undefined }) =>
  emit(tx, booking.orgId, 'appointment.rescheduled', {
    bookingId: booking.id,
    appointmentId: to.id,
    personId: booking.personId,
    coachUserId: to.coachUserId,
    startsAt: to.startsAt.toISOString(),
    previousCoachUserId: from.coachUserId,
    previousStartsAt: from.startsAt.toISOString(),
    byUserId,
    ...(seriesId ? { seriesId } : {}),
  });

/** Staff move a whole appointment, with everyone in it. */
export async function moveAppointment(tx: Tx, appointmentId: string, place: Place, { byUserId, override }: { byUserId: string; override: boolean }, now: Date): Promise<void> {
  const appointment = await lockAppointment(tx, appointmentId, [place.coachUserId]);
  if (appointment.status === 'canceled') throw conflict('This appointment has been canceled');
  if (samePlace(appointment, place)) return;
  const bookings = await lockChangeable(tx, appointmentId);
  const type = asBooked(await getType(tx, appointment.typeId), appointment);
  await assertFree(tx, type, place, { kind: 'staff', override }, { now, moving: appointment.id });
  const moved = await relocate(tx, appointment, place);
  for (const booking of bookings) await emitMoved(tx, { from: appointment, to: moved }, booking, { byUserId });
}

/** Lock everyone's place in an appointment, refusing if one of them cannot be changed now. */
async function lockChangeable(tx: Tx, appointmentId: string): Promise<BookingRow[]> {
  const bookings = await tx
    .select()
    .from(appointmentBookings)
    .where(and(eq(appointmentBookings.appointmentId, appointmentId), ne(appointmentBookings.status, 'canceled')))
    .orderBy(appointmentBookings.id)
    .for('update');
  for (const booking of bookings) assertChangeable(booking);
  return bookings;
}

/**
 * Cancel a booking. In time, what paid for it goes back; late, the type's rule
 * decides, unless staff let it pass. The coach's time is free again once nobody
 * is left. Canceling twice changes nothing.
 */
export async function cancelBooking(tx: Tx, bookingId: string, actor: Actor, opts: { applyPolicy: boolean }, now: Date): Promise<AfterCommit> {
  const { appointment, booking, type } = await lockBooking(tx, bookingId, personOf(actor));
  if (booking.status === 'canceled') return {};
  assertChangeable(booking);
  if (actor.kind === 'client' && appointment.startsAt <= now) throw new HttpError(409, 'session_started', 'This appointment has already started');
  return cancelLocked(tx, { appointment, booking, type }, { byUserId: actor.userId, late: opts.applyPolicy && now > cutoffOf(type, appointment.startsAt) }, now);
}

export async function cancelLocked(
  tx: Tx,
  { appointment, booking: found, type }: LockedBooking,
  { byUserId, late, seriesId }: { byUserId: string | null; late: boolean; seriesId?: string },
  now: Date,
): Promise<AfterCommit> {
  const lost = late && type.lateCancelForfeits;
  const { booking, attempt } = lost ? await payPlanned(tx, type, appointment, found, { now, settle: true }) : { booking: found };
  const returned: Partial<BookingRow> = lost ? await forfeit(tx, booking) : await giveBack(tx, booking);
  const location = await assertLocation(tx, appointment.locationId);
  const fee: Fee = late
    ? await chargeFee(tx, type, booking, type.lateCancelFeeAmount, `Late cancellation: ${type.name}, ${formatDay(appointment.startsAt, location.timezone)}`)
    : { changes: {} };
  await tx
    .update(appointmentBookings)
    .set({ status: 'canceled', canceledAt: now, late, payWith: null, ...returned, ...fee.changes })
    .where(eq(appointmentBookings.id, booking.id));
  await removeIfEmpty(tx, appointment.id);
  await emit(tx, booking.orgId, 'appointment.canceled', {
    bookingId: booking.id,
    appointmentId: appointment.id,
    personId: booking.personId,
    coachUserId: appointment.coachUserId,
    startsAt: appointment.startsAt.toISOString(),
    late,
    byUserId,
    ...(seriesId ? { seriesId } : {}),
  });
  return { attempts: [attempt, fee.attempt], refundOf: returned.refundDue ? [booking.id] : [] };
}

/** The gym calls an appointment off: everyone in it gets back what they paid with. */
export async function cancelAppointment(tx: Tx, appointmentId: string, byUserId: string, now: Date): Promise<AfterCommit> {
  const appointment = await lockAppointment(tx, appointmentId);
  if (appointment.status === 'canceled') return {};
  const type = await getType(tx, appointment.typeId);
  const bookings = await lockChangeable(tx, appointmentId);
  const refundOf: string[] = [];
  for (const booking of bookings) refundOf.push(...((await cancelLocked(tx, { appointment, booking, type }, { byUserId, late: false }, now)).refundOf ?? []));
  return { refundOf };
}

// Afterwards ---------------------------------------------------------------------------

/** They came. If they had been marked as not coming, the fee for that is taken back, and what was let go then pays after all. */
async function complete(tx: Tx, { appointment, booking: found, type }: LockedBooking, now: Date): Promise<AfterCommit> {
  const { booking, attempt } = await payPlanned(tx, type, appointment, found, { now, settle: true });
  const undone: Partial<BookingRow> = booking.status === 'no_show' ? await takeBackFee(tx, booking) : {};
  if (booking.status === 'no_show' && booking.subscriptionId && !booking.creditHeld) {
    const { entitlement } = await coverFor(tx, booking.personId, visitOf(appointment));
    if (entitlement) Object.assign(undone, await spendEntitlement(tx, entitlement));
  }
  if (booking.status === 'no_show') await owePriceAgain(tx, booking);
  await tx.update(appointmentBookings).set({ status: 'completed', ...undone }).where(eq(appointmentBookings.id, booking.id));
  await emit(tx, booking.orgId, 'appointment.completed', { bookingId: booking.id, appointmentId: appointment.id, personId: booking.personId, coachUserId: appointment.coachUserId });
  return { attempts: [attempt], refundOf: undone.refundDue ? [booking.id] : [] };
}

/** Say afterwards whether someone came. Having come is recorded as a check-in, like any other visit. */
export async function setOutcome(
  tx: Tx,
  bookingId: string,
  { outcome, waive }: { outcome: 'completed' | 'no_show'; waive: boolean },
  ctx: CheckinContext,
): Promise<AfterCommit> {
  const locked = await lockBooking(tx, bookingId);
  const { appointment, type } = locked;
  if (locked.booking.status === outcome) return {};
  if (locked.booking.status !== 'no_show') assertChangeable(locked.booking);
  if (appointment.startsAt > ctx.now) throw conflict('This appointment has not started yet');
  if (outcome === 'completed') {
    await insertCheckin(tx, appointment.orgId, { personId: locked.booking.personId, appointmentId: appointment.id, locationId: appointment.locationId, problems: [], overrideReason: null, overriddenByUserId: null }, ctx);
    return complete(tx, locked, ctx.now);
  }
  const lost = !waive && type.noShowForfeits;
  const { booking, attempt } = lost ? await payPlanned(tx, type, appointment, locked.booking, { now: ctx.now, settle: true }) : { booking: locked.booking };
  const returned: Partial<BookingRow> = lost ? await forfeit(tx, booking) : await giveBack(tx, booking);
  const location = await assertLocation(tx, appointment.locationId);
  const fee: Fee = waive
    ? { changes: {} }
    : await chargeFee(tx, type, booking, type.noShowFeeAmount, `Missed appointment: ${type.name}, ${formatDay(appointment.startsAt, location.timezone)}`);
  await tx.update(appointmentBookings).set({ status: 'no_show', ...returned, ...fee.changes }).where(eq(appointmentBookings.id, booking.id));
  await emit(tx, booking.orgId, 'appointment.no_show', { bookingId: booking.id, appointmentId: appointment.id, personId: booking.personId, coachUserId: appointment.coachUserId });
  return { attempts: [attempt, fee.attempt], refundOf: returned.refundDue ? [booking.id] : [] };
}

/** Pay for a booking of a series if it is time, or if a plan covers it by now. Safe to repeat. */
export async function payWhenDue(tx: Tx, bookingId: string, now: Date): Promise<LockedBooking & AfterCommit> {
  const { booking: found, appointment, type } = await lockBooking(tx, bookingId);
  const { booking, attempt } = found.status === 'booked' ? await payPlanned(tx, type, appointment, found, { now, settle: false }) : { booking: found };
  return { booking, appointment, type, attempts: [attempt] };
}

/** Whether what was to pay for this still does. Something bought on its own has to be paid. */
async function whyUnpaid(tx: Tx, booking: BookingRow, appointment: AppointmentRow): Promise<Uncovered | undefined> {
  if (booking.payWith) return (await coverFor(tx, booking.personId, visitOf(appointment))).uncovered;
  if (booking.invoiceId) {
    const [invoice] = await tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, booking.invoiceId));
    return invoice?.status === 'open' ? { code: 'past_due', message: 'This appointment has not been paid for yet.' } : undefined;
  }
  return whyBookingUncovered(tx, booking, visitOf(appointment));
}

/**
 * Check someone in to their appointment, by the rules of every check-in. There
 * is no walking in: the coach's time has to be booked. `selfService` applies
 * the check-in window. A repeat returns the check-in that is there.
 */
export async function checkInToAppointment(
  tx: Tx,
  appointmentId: string,
  personId: string,
  ctx: CheckinContext & { selfService?: boolean },
): Promise<{ checkin: CheckinRow; created: boolean } & AfterCommit> {
  const appointment = await lockAppointment(tx, appointmentId);
  const [existing] = await tx.select().from(checkins).where(and(eq(checkins.appointmentId, appointmentId), eq(checkins.personId, personId)));
  if (existing) return { checkin: existing, created: false };
  const found = await liveBooking(tx, appointmentId, personId);
  if (!found) throw new HttpError(409, 'not_booked', 'This person is not booked into this appointment');
  if (ctx.selfService) {
    if (ctx.now < checkinOpensAt(appointment, ctx.settings)) {
      throw new HttpError(409, 'checkin_not_open', `Check-in opens ${ctx.settings.opensMinutesBefore} minutes before the appointment starts`);
    }
    if (ctx.now > appointment.endsAt) throw new HttpError(409, 'checkin_closed', 'This appointment has ended');
  }
  const type = await getType(tx, appointment.typeId);
  const { booking, attempt } = await payPlanned(tx, type, appointment, found, { now: ctx.now, settle: found.payWith !== 'plan' });
  // A charge that starts here is made once they are in.
  const admission = await admit(tx, personId, { uncovered: attempt ? undefined : await whyUnpaid(tx, booking, appointment) }, ctx);
  const checkin = await insertCheckin(tx, appointment.orgId, { personId, appointmentId, locationId: appointment.locationId, ...admission }, ctx);
  const { attempts = [], refundOf } = await complete(tx, { appointment, booking, type }, ctx.now);
  return { checkin, created: true, attempts: [attempt, ...attempts], refundOf };
}
