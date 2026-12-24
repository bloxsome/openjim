import { and, eq, notExists, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, appointments } from '../../db/schema.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';
import { formatClock } from '../../lib/format.js';
import { isExclusionViolation } from '../../lib/pg.js';
import { coachCalendars, overlaps } from '../coaching/availability.js';
import { lockCoaches } from '../coaching/assignments.js';
import { coachJudge } from '../coaching/issues.js';
import { assertLocation } from '../schedule.service.js';
import type { AppointmentRow } from './payment.js';
import { openSlots, seatsTaken, timesOf } from './slots.js';
import type { TypeRow } from './types.js';

/**
 * Putting appointments on a coach's calendar. Locks are taken in one order:
 * coaches by id, then appointments, bookings, memberships and invoices.
 * Whatever gives a coach something to do holds their row first (classes, cover
 * and time off too), so what is found free here stays free until it is taken.
 */

export interface Place {
  coachUserId: string;
  locationId: string;
  startsAt: Date;
}

/** Whose rules a booking goes by. Members and guests choose from the times on offer; staff may take any time the coach is free. */
export type BookedBy = { kind: 'client' } | { kind: 'staff'; override: boolean };

export const slotTaken = (message = 'This time is no longer available. Choose another one') => new HttpError(409, 'slot_taken', message);

/** Lock an appointment and the coaches it is with or may go to. */
export async function lockAppointment(tx: Tx, appointmentId: string, alsoCoaches: string[] = []): Promise<AppointmentRow> {
  const [peek] = await tx.select({ coachUserId: appointments.coachUserId }).from(appointments).where(eq(appointments.id, appointmentId));
  if (!peek) throw notFound('Appointment not found');
  await lockCoaches(tx, [...new Set([peek.coachUserId, ...alsoCoaches])]);
  const [appointment] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId)).for('update');
  if (!appointment) throw notFound('Appointment not found');
  // It went to another coach while this waited; theirs is not locked.
  if (appointment.coachUserId !== peek.coachUserId) throw conflict('This appointment has just been changed. Look at it again and repeat what you wanted to do');
  return appointment;
}

/** An appointment of this type at exactly this time and place, which a booking would join instead of making another. */
export async function findShared(tx: Tx, type: TypeRow, place: Place): Promise<{ appointment: AppointmentRow; seatsLeft: number } | undefined> {
  const [appointment] = await tx
    .select()
    .from(appointments)
    .where(
      and(
        eq(appointments.typeId, type.id),
        eq(appointments.coachUserId, place.coachUserId),
        eq(appointments.locationId, place.locationId),
        eq(appointments.startsAt, place.startsAt),
        eq(appointments.status, 'scheduled'),
      ),
    )
    .for('update');
  if (!appointment) return undefined;
  const [row] = await tx.select({ taken: seatsTaken }).from(appointments).where(eq(appointments.id, appointment.id));
  return { appointment, seatsLeft: appointment.capacity - row!.taken };
}

/** Refuse a time at which this appointment cannot take place. The coach must be locked. `moving` is the appointment being moved. */
export async function assertFree(tx: Tx, type: TypeRow, place: Place, by: BookedBy, opts: { now: Date; moving?: string }): Promise<void> {
  if (by.kind === 'client') {
    const { startsAt, coachUserId, locationId } = place;
    const [slot] = await openSlots(tx, type, { from: startsAt, to: new Date(startsAt.getTime() + 1), coachUserId, locationId }, opts);
    if (!slot) throw slotTaken();
    return;
  }

  const [judged] = await judgeTimes(tx, place, [{ type, startsAt: place.startsAt }], { now: opts.now, leaving: new Set(opts.moving ? [opts.moving] : []) });
  const { coachName, busy, issues } = judged!;
  if (busy) throw slotTaken(busy);
  if (issues.length && !by.override) throw new HttpError(409, 'coach_issues', `${coachName}: ${issues.join(', ')}`);
}

export interface Judged {
  coachName: string;
  /** The coach is doing something else, which nobody can set aside. */
  busy?: string | undefined;
  /** What staff may set aside. */
  issues: string[];
}

/**
 * What stands in the way of a coach taking appointments at these times. The type of each says how long it is and what is
 * kept free around it. The time of the appointments in `leaving` counts as free, because they are about to move out of it.
 */
export async function judgeTimes(
  tx: Tx,
  { coachUserId, locationId }: Omit<Place, 'startsAt'>,
  wanted: Array<{ type: TypeRow; startsAt: Date }>,
  { now, leaving }: { now: Date; leaving: ReadonlySet<string> },
): Promise<Judged[]> {
  const location = await assertLocation(tx, locationId);
  const times = wanted.map((x) => timesOf(x.type, x.startsAt));
  const span = {
    userIds: [coachUserId],
    from: new Date(Math.min(...times.map((t) => t.blockedFrom.getTime()))),
    to: new Date(Math.max(...times.map((t) => t.blockedTo.getTime()))),
  };
  const { profiles, issues } = await coachJudge(tx, span);
  const [coach] = profiles;
  if (!coach?.active) throw conflict('Choose a coach who is active');
  const [calendar] = (await coachCalendars(tx, span)).values();
  const commitments = calendar!.busy.filter((b) => !leaving.has(b.id));
  return wanted.map(({ type, startsAt }, i) => {
    const { blockedFrom, blockedTo } = times[i]!;
    const clash = commitments.find((b) => overlaps(b, { from: blockedFrom.getTime(), to: blockedTo.getTime() }));
    const [from, to] = clash ? [clash.from, clash.to].map((ms) => formatClock(new Date(ms), location.timezone)) : [];
    const found = issues(coach.userId, { ...times[i]!, locationId, classTypeId: null }, 'lead')
      .filter((issue) => issue.kind !== 'double_booked')
      .map((issue) => issue.message);
    if (type.coachUserIds && !type.coachUserIds.includes(coach.userId)) found.push(`Does not offer ${type.name}`);
    if (type.locationIds && !type.locationIds.includes(location.id)) found.push(`${type.name} is not offered at ${location.name}`);
    if (startsAt <= now) found.push('This time has passed');
    return {
      coachName: coach.name,
      busy: clash && `${coach.name} is busy with ${clash.label} from ${from} to ${to}, including any time kept free around it`,
      issues: found,
    };
  });
}

const orTaken = async <T>(write: Promise<T>): Promise<T> => {
  try {
    return await write;
  } catch (err) {
    throw isExclusionViolation(err) ? slotTaken() : err;
  }
};

export async function insertAppointment(tx: Tx, type: TypeRow, place: Place): Promise<AppointmentRow> {
  const [row] = await orTaken(
    tx
      .insert(appointments)
      .values({ orgId: type.orgId, typeId: type.id, locationId: place.locationId, coachUserId: place.coachUserId, capacity: type.capacity, ...timesOf(type, place.startsAt) })
      .returning(),
  );
  return row!;
}

/** Put a whole appointment somewhere else. It keeps the length and buffers it was booked with. */
export async function relocate(tx: Tx, a: AppointmentRow, place: Place): Promise<AppointmentRow> {
  const shift = (at: Date) => new Date(at.getTime() + place.startsAt.getTime() - a.startsAt.getTime());
  const [row] = await orTaken(
    tx
      .update(appointments)
      .set({ ...place, endsAt: shift(a.endsAt), blockedFrom: shift(a.blockedFrom), blockedTo: shift(a.blockedTo) })
      .where(eq(appointments.id, a.id))
      .returning(),
  );
  return row!;
}

/** The type with the length and buffers an appointment already has, for judging where it can go. */
export const asBooked = (type: TypeRow, a: AppointmentRow): TypeRow => ({
  ...type,
  durationMinutes: (a.endsAt.getTime() - a.startsAt.getTime()) / 60_000,
  bufferBeforeMinutes: (a.startsAt.getTime() - a.blockedFrom.getTime()) / 60_000,
  bufferAfterMinutes: (a.blockedTo.getTime() - a.endsAt.getTime()) / 60_000,
});

/** Give the coach their time back once nobody is left in an appointment. */
export async function removeIfEmpty(tx: Tx, appointmentId: string): Promise<void> {
  const live = tx
    .select({ one: sql`1` })
    .from(appointmentBookings)
    .where(and(eq(appointmentBookings.appointmentId, appointmentId), sql`${appointmentBookings.status} <> 'canceled'`));
  await tx.update(appointments).set({ status: 'canceled' }).where(and(eq(appointments.id, appointmentId), notExists(live)));
}
