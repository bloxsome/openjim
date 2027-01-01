import { and, asc, desc, eq, gt, gte, inArray, lt, ne, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, appointments, appointmentSeries, appointmentTypes, coachProfiles, invoices, locations, orgs, people } from '../../db/schema.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { formatAmount } from '../../lib/format.js';
import { coachJudge, spanOf } from '../coaching/issues.js';
import { MAX_LIST_RANGE_DAYS } from '../schedule.service.js';
import { cutoffOf } from './booking.js';
import { paymentsOf, type BookingRow } from './payment.js';
import type { TypeRow } from './types.js';

const HISTORY_LIMIT = 100;

const select = (tx: Tx) =>
  tx
    .select({
      appointment: appointments,
      type: { id: appointmentTypes.id, name: appointmentTypes.name },
      coach: { userId: coachProfiles.userId, name: coachProfiles.name, photoUrl: coachProfiles.photoUrl },
      location: { id: locations.id, name: locations.name, timezone: locations.timezone },
    })
    .from(appointments)
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .innerJoin(coachProfiles, and(eq(coachProfiles.orgId, appointments.orgId), eq(coachProfiles.userId, appointments.coachUserId)))
    .innerJoin(locations, eq(locations.id, appointments.locationId));

type Found = Awaited<ReturnType<typeof select>>[number];

const shown = ({ appointment: a, type, coach, location }: Found) => ({
  type: { id: type.id, name: type.name },
  coach,
  location,
  startsAt: a.startsAt.toISOString(),
  endsAt: a.endsAt.toISOString(),
});

/** Of these bookings, those that repeat, with how many of their series are still to come. */
async function seriesOf(tx: Tx, bookings: BookingRow[]): Promise<Map<string | null, { id: string; everyWeeks: number; remaining: number }>> {
  const ids = [...new Set(bookings.flatMap((b) => b.seriesId ?? []))];
  if (!ids.length) return new Map();
  const rows = await tx
    .select({
      id: appointmentSeries.id,
      everyWeeks: appointmentSeries.everyWeeks,
      remaining: sql<number>`count(*) filter (where ${appointmentBookings.status} = 'booked' and ${appointments.startsAt} > now())::int`,
    })
    .from(appointmentSeries)
    .innerJoin(appointmentBookings, eq(appointmentBookings.seriesId, appointmentSeries.id))
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .where(inArray(appointmentSeries.id, ids))
    .groupBy(appointmentSeries.id);
  return new Map(rows.map((r) => [r.id, r]));
}

// Staff ------------------------------------------------------------------------------

async function withClients(tx: Tx, rows: Found[], now: Date) {
  const ids = rows.map((r) => r.appointment.id);
  const booked = ids.length
    ? await tx
        .select({ booking: appointmentBookings, person: { id: people.id, firstName: people.firstName, lastName: people.lastName, status: people.status } })
        .from(appointmentBookings)
        .innerJoin(people, eq(people.id, appointmentBookings.personId))
        .where(inArray(appointmentBookings.appointmentId, ids))
        .orderBy(asc(appointmentBookings.createdAt))
    : [];
  const clients = Map.groupBy(booked, (b) => b.booking.appointmentId);
  const payments = await paymentsOf(tx, booked.map((b) => b.booking));
  const series = await seriesOf(tx, booked.map((b) => b.booking));
  const ahead = rows.map((r) => r.appointment).filter((a) => a.status === 'scheduled' && a.endsAt > now);
  const slots = ahead.map((a) => ({ ...a, classTypeId: null }));
  const judge = ahead.length ? await coachJudge(tx, { ...spanOf(slots), userIds: [...new Set(ahead.map((a) => a.coachUserId))] }) : undefined;
  const issues = new Map(slots.map((s) => [s.id, judge!.issues(s.coachUserId, s, 'lead').map((i) => i.message)]));
  return rows.map((r) => ({
    id: r.appointment.id,
    ...shown(r),
    capacity: r.appointment.capacity,
    status: r.appointment.status,
    clients: (clients.get(r.appointment.id) ?? []).map(({ booking: b, person }) => ({
      id: b.id,
      person,
      status: b.status,
      late: b.late,
      checkedIn: b.status === 'completed',
      payment: payments.get(b.id)!,
      series: series.get(b.seriesId) ?? null,
      createdAt: b.createdAt.toISOString(),
    })),
    issues: issues.get(r.appointment.id) ?? [],
  }));
}

export async function listAppointments(tx: Tx, query: { from: string; to: string; coachUserId?: string | undefined; locationId?: string | undefined }, now: Date) {
  const [from, to] = [new Date(query.from), new Date(query.to)];
  if (to <= from) throw badRequest('"to" must be after "from"');
  if (to.getTime() - from.getTime() > MAX_LIST_RANGE_DAYS * 86_400_000) throw badRequest(`Ask for at most ${MAX_LIST_RANGE_DAYS} days at a time`);
  const filters: SQL[] = [gte(appointments.startsAt, from), lt(appointments.startsAt, to)];
  if (query.coachUserId) filters.push(eq(appointments.coachUserId, query.coachUserId));
  if (query.locationId) filters.push(eq(appointments.locationId, query.locationId));
  const found = await withClients(tx, await select(tx).where(and(...filters)).orderBy(asc(appointments.startsAt), asc(appointments.id)), now);
  // One that its only client moved out of leaves an empty shell behind.
  return found.filter((a) => a.clients.length > 0);
}

export async function getAppointment(tx: Tx, appointmentId: string, now: Date) {
  const [view] = await withClients(tx, await select(tx).where(eq(appointments.id, appointmentId)), now);
  if (!view) throw notFound('Appointment not found');
  return view;
}

/** Whose appointment it is, to decide who may change it. */
export async function coachOf(tx: Tx, appointmentId: string): Promise<string> {
  const [row] = await tx.select({ coachUserId: appointments.coachUserId }).from(appointments).where(eq(appointments.id, appointmentId));
  if (!row) throw notFound('Appointment not found');
  return row.coachUserId;
}

/** The appointment a booking is in, for the answer to a change of that booking. */
export async function appointmentOf(tx: Tx, bookingId: string): Promise<{ id: string; coachUserId: string }> {
  const [row] = await tx
    .select({ id: appointments.id, coachUserId: appointments.coachUserId })
    .from(appointmentBookings)
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .where(eq(appointmentBookings.id, bookingId));
  if (!row) throw notFound('Appointment not found');
  return row;
}

// One person ---------------------------------------------------------------------------

/** Bookings with their appointment, its type, coach and location. */
export const bookingRows = (tx: Tx, where: SQL | undefined) =>
  tx
    .select({
      booking: appointmentBookings,
      appointment: appointments,
      type: appointmentTypes,
      coach: { userId: coachProfiles.userId, name: coachProfiles.name, photoUrl: coachProfiles.photoUrl },
      location: { id: locations.id, name: locations.name, timezone: locations.timezone },
    })
    .from(appointmentBookings)
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .innerJoin(coachProfiles, and(eq(coachProfiles.orgId, appointments.orgId), eq(coachProfiles.userId, appointments.coachUserId)))
    .innerJoin(locations, eq(locations.id, appointments.locationId))
    .where(where);

async function bookingsOf(tx: Tx, where: SQL | undefined, order: 'soonest' | 'latest') {
  const rows = await bookingRows(tx, where)
    .orderBy(order === 'soonest' ? asc(appointments.startsAt) : desc(appointments.startsAt), asc(appointmentBookings.id))
    .limit(HISTORY_LIMIT);
  const payments = await paymentsOf(tx, rows.map((r) => r.booking));
  const series = await seriesOf(tx, rows.map((r) => r.booking));
  return rows.map((r) => ({
    row: r,
    view: { id: r.booking.id, appointmentId: r.appointment.id, ...shown(r), status: r.booking.status, late: r.booking.late, payment: payments.get(r.booking.id)!, series: series.get(r.booking.seriesId) ?? null },
  }));
}

export const personAppointments = async (tx: Tx, personId: string) => (await bookingsOf(tx, eq(appointmentBookings.personId, personId), 'latest')).map((b) => b.view);

/** A series with all of its appointments, soonest first. */
export async function getSeries(tx: Tx, seriesId: string) {
  const [series] = await tx.select({ id: appointmentSeries.id, everyWeeks: appointmentSeries.everyWeeks }).from(appointmentSeries).where(eq(appointmentSeries.id, seriesId));
  return { ...series!, appointments: (await bookingsOf(tx, eq(appointmentBookings.seriesId, seriesId), 'soonest')).map((b) => b.view) };
}

function cancelNow(type: TypeRow, booking: BookingRow, startsAt: Date, now: Date): string {
  const paid = booking.creditHeld ? 'Your credit' : booking.invoiceId ? 'What you paid' : undefined;
  const late = now > cutoffOf(type, startsAt);
  const parts: string[] = [];
  if (paid) parts.push(late && type.lateCancelForfeits ? `${paid} is not returned.` : `${paid} is returned to you.`);
  if (late && type.lateCancelForfeits && booking.payWith && type.priceAmount) parts.push('Its price is still to be paid.');
  if (late && type.lateCancelFeeAmount) parts.push(`There is a fee of ${formatAmount(type.lateCancelFeeAmount, type.currency)} for canceling this late.`);
  return parts.join(' ') || 'Canceling costs nothing.';
}

/** Someone's own appointments: those that are not over, soonest first, or all of them, latest first. */
export async function myAppointments(tx: Tx, personId: string, opts: { upcoming: boolean; bookingId?: string }, now: Date) {
  const mine = eq(appointmentBookings.personId, personId);
  const which = opts.bookingId ? eq(appointmentBookings.id, opts.bookingId) : opts.upcoming ? and(gt(appointments.endsAt, now), ne(appointmentBookings.status, 'canceled')) : undefined;
  const found = await bookingsOf(tx, and(mine, which), opts.upcoming ? 'soonest' : 'latest');
  return found.map(({ row: { booking, appointment, type }, view }) => {
    const changeUntil = cutoffOf(type, appointment.startsAt);
    const open = booking.status === 'booked' && !booking.awaitingPayment && appointment.startsAt > now;
    return {
      ...view,
      checkedIn: booking.status === 'completed',
      changeUntil: changeUntil.toISOString(),
      cancelNow: cancelNow(type, booking, appointment.startsAt, now),
      canCancel: open,
      canReschedule: open && now <= changeUntil,
    };
  });
}

/** A booking as the holder of its link sees it. */
export async function guestAppointment(tx: Tx, token: string, now: Date) {
  const [found] = await bookingsOf(tx, eq(appointmentBookings.guestToken, token), 'soonest');
  if (!found) throw notFound('This booking does not exist. Check the link in your email');
  const { booking, appointment, type, coach, location } = found.row;
  const [org] = await tx.select({ name: orgs.name, slug: orgs.slug, brandColor: orgs.brandColor }).from(orgs);
  const [invoice] = booking.invoiceId ? await tx.select().from(invoices).where(eq(invoices.id, booking.invoiceId)) : [];
  return {
    gymName: org!.name,
    brandColor: org!.brandColor,
    gymSlug: org!.slug,
    type: type.name,
    coach: coach.name,
    location,
    startsAt: appointment.startsAt.toISOString(),
    endsAt: appointment.endsAt.toISOString(),
    status: booking.status,
    canCancel: booking.status === 'booked' && appointment.startsAt > now,
    dueAmount: invoice?.status === 'open' ? invoice.amount : 0,
    currency: type.currency,
  };
}
