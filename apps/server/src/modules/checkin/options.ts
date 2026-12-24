import { and, asc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, appointments, appointmentTypes, checkins, classSessions, reservations } from '../../db/schema.js';
import type { CheckinSettings } from './settings.js';

/**
 * What is open for check-in at a location now: the person's appointments, the
 * classes they are booked into, and those they could still walk in to.
 */
export async function checkinOptions(tx: Tx, personId: string, locationId: string, settings: CheckinSettings, now: Date) {
  const opensBefore = new Date(now.getTime() + settings.opensMinutesBefore * 60_000);
  const rows = await tx
    .select({
      sessionId: classSessions.id,
      name: classSessions.name,
      startsAt: classSessions.startsAt,
      capacity: classSessions.capacity,
      reservation: reservations.status,
      checkinId: checkins.id,
      bookedCount: sql<number>`(select count(*)::int from reservations r where r.session_id = ${classSessions.id} and r.status = 'booked')`,
    })
    .from(classSessions)
    .leftJoin(reservations, and(eq(reservations.sessionId, classSessions.id), eq(reservations.personId, personId), ne(reservations.status, 'canceled')))
    .leftJoin(checkins, and(eq(checkins.sessionId, classSessions.id), eq(checkins.personId, personId)))
    .where(
      and(
        eq(classSessions.locationId, locationId),
        eq(classSessions.status, 'scheduled'),
        lte(classSessions.startsAt, opensBefore),
        gte(classSessions.endsAt, now),
      ),
    )
    .orderBy(asc(classSessions.startsAt), asc(classSessions.id));
  const booked = await tx
    .select({ appointmentId: appointments.id, name: appointmentTypes.name, startsAt: appointments.startsAt, status: appointmentBookings.status })
    .from(appointmentBookings)
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .where(
      and(
        eq(appointmentBookings.personId, personId),
        inArray(appointmentBookings.status, ['booked', 'completed', 'no_show']),
        eq(appointments.locationId, locationId),
        lte(appointments.startsAt, opensBefore),
        gte(appointments.endsAt, now),
      ),
    );
  const classes = rows
    .filter((r) => r.checkinId !== null || r.reservation === 'booked' || (!r.reservation && r.startsAt > now && r.bookedCount < r.capacity))
    .map((r) => ({
      sessionId: r.sessionId,
      appointmentId: null,
      name: r.name,
      startsAt: r.startsAt.toISOString(),
      booked: r.reservation === 'booked',
      checkedIn: r.checkinId !== null,
    }));
  const mine = booked.map((b) => ({
    sessionId: null,
    appointmentId: b.appointmentId,
    name: b.name,
    startsAt: b.startsAt.toISOString(),
    booked: true,
    checkedIn: b.status === 'completed',
  }));
  return [...mine, ...classes].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
