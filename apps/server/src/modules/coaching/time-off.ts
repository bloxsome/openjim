import { randomUUID } from 'node:crypto';
import type { api } from '@openjim/contracts';
import { and, asc, desc, eq, gt, inArray, lt } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { appointments, appointmentTypes, classSessions, coachProfiles, coachTimeOff, coverRequests, locations } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { alreadySent, badRequest, conflict, notFound } from '../../lib/errors.js';
import { addDays, localDate } from '../../lib/time.js';
import { isCoachOf, lockSessions } from '../schedule.service.js';
import { orgTimezone } from '../timezone.js';
import { lockCoaches } from './assignments.js';
import { leaveInterval } from './availability.js';
import { requestCover } from './cover.js';

export type TimeOffRow = typeof coachTimeOff.$inferSelect;
type AffectedClass = z.infer<typeof api.AffectedClass>;

/** Classes this coach has during the time off that have not begun, soonest first. */
export async function affectedClasses(tx: Tx, t: TimeOffRow, now: Date): Promise<AffectedClass[]> {
  const rows = await tx
    .select({ session: classSessions, location: { name: locations.name, timezone: locations.timezone }, coverId: coverRequests.id })
    .from(classSessions)
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .leftJoin(coverRequests, and(eq(coverRequests.sessionId, classSessions.id), eq(coverRequests.userId, t.userId), eq(coverRequests.status, 'open')))
    .where(
      and(
        isCoachOf(t.userId),
        eq(classSessions.status, 'scheduled'),
        gt(classSessions.startsAt, now),
        // A day either side covers every time zone; each class is then judged in its own.
        gt(classSessions.endsAt, new Date(`${addDays(t.startsOn, -1)}T00:00:00Z`)),
        lt(classSessions.startsAt, new Date(`${addDays(t.endsOn, 2)}T00:00:00Z`)),
      ),
    )
    .orderBy(asc(classSessions.startsAt), asc(classSessions.id));
  return rows
    .filter(({ session, location }) => {
      const away = leaveInterval(t, location.timezone);
      return session.startsAt.getTime() < away.to && session.endsAt.getTime() > away.from;
    })
    .map(({ session, location, coverId }) => ({
      sessionId: session.id,
      name: session.name,
      startsAt: session.startsAt.toISOString(),
      location: location.name,
      timezone: location.timezone,
      role: session.coachUserId === t.userId ? 'lead' : 'assistant',
      coverRequested: coverId !== null,
    }));
}

/** Their appointments in that time that have not begun. Nobody is asked to cover these: they are moved or canceled with the client. */
export async function affectedAppointments(tx: Tx, t: TimeOffRow, now: Date): Promise<Array<z.infer<typeof api.AffectedAppointment>>> {
  const rows = await tx
    .select({ appointment: appointments, name: appointmentTypes.name, location: { name: locations.name, timezone: locations.timezone } })
    .from(appointments)
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .innerJoin(locations, eq(locations.id, appointments.locationId))
    .where(
      and(
        eq(appointments.coachUserId, t.userId),
        eq(appointments.status, 'scheduled'),
        gt(appointments.startsAt, now),
        gt(appointments.endsAt, new Date(`${addDays(t.startsOn, -1)}T00:00:00Z`)),
        lt(appointments.startsAt, new Date(`${addDays(t.endsOn, 2)}T00:00:00Z`)),
      ),
    )
    .orderBy(asc(appointments.startsAt));
  return rows
    .filter(({ appointment: a, location }) => {
      const away = leaveInterval(t, location.timezone);
      return a.startsAt.getTime() < away.to && a.endsAt.getTime() > away.from;
    })
    .map(({ appointment: a, name, location }) => ({ appointmentId: a.id, name, startsAt: a.startsAt.toISOString(), location: location.name, timezone: location.timezone }));
}

export async function toTimeOff(tx: Tx, rows: TimeOffRow[], now: Date) {
  const names = rows.length
    ? new Map((await tx.select().from(coachProfiles).where(inArray(coachProfiles.userId, rows.map((r) => r.userId)))).map((c) => [c.userId, c.name]))
    : new Map<string, string>();
  const out = [];
  for (const t of rows) {
    // Once it is over in every time zone, nothing in it can still be to come.
    const over = new Date(`${addDays(t.endsOn, 2)}T00:00:00Z`) <= now;
    const matters = !over && (t.status === 'requested' || t.status === 'approved');
    out.push({
      id: t.id,
      userId: t.userId,
      coachName: names.get(t.userId)!,
      startsOn: t.startsOn,
      endsOn: t.endsOn,
      startTime: t.startTime,
      endTime: t.endTime,
      reason: t.reason,
      status: t.status,
      decisionNote: t.decisionNote,
      createdAt: t.createdAt.toISOString(),
      classes: matters ? await affectedClasses(tx, t, now) : [],
      appointments: matters ? await affectedAppointments(tx, t, now) : [],
    });
  }
  return out;
}

export async function getTimeOff(tx: Tx, id: string): Promise<TimeOffRow> {
  const [row] = await tx.select().from(coachTimeOff).where(eq(coachTimeOff.id, id));
  if (!row) throw notFound('Time off not found');
  return row;
}

export const listTimeOff = (tx: Tx, query: { status?: TimeOffRow['status'] | undefined; userId?: string | undefined }): Promise<TimeOffRow[]> =>
  tx
    .select()
    .from(coachTimeOff)
    .where(and(query.status ? eq(coachTimeOff.status, query.status) : undefined, query.userId ? eq(coachTimeOff.userId, query.userId) : undefined))
    .orderBy(desc(coachTimeOff.startsOn), asc(coachTimeOff.id))
    .limit(200);

/** Ask for time off. Entered by a manager for someone else, it is approved at once. */
export async function requestTimeOff(
  tx: Tx,
  orgId: string,
  body: z.infer<typeof api.RequestTimeOffBody>,
  by: { userId: string },
  now: Date,
): Promise<string> {
  const userId = body.userId ?? by.userId;
  if (body.endsOn < body.startsOn) throw badRequest('The last day must not be before the first');
  if (body.endsOn === body.startsOn && (body.endTime ?? '24:00') <= (body.startTime ?? '00:00')) throw badRequest('On a single day, the end time must be after the start time');
  if (body.endsOn < localDate(now, await orgTimezone(tx, orgId))) throw badRequest('Time off has to end today or later');
  const forSomeoneElse = userId !== by.userId;
  // Nobody books an appointment while the time is being taken off.
  if (forSomeoneElse) await lockCoaches(tx, [userId]);
  const asked = { userId, startsOn: body.startsOn, endsOn: body.endsOn, startTime: body.startTime, endTime: body.endTime, reason: body.reason || null };
  const [row] = await tx
    .insert(coachTimeOff)
    .values({
      orgId,
      ...asked,
      requestId: body.requestId,
      ...(forSomeoneElse ? { status: 'approved' as const, decidedBy: by.userId, decidedAt: now } : {}),
    })
    .onConflictDoNothing({ target: [coachTimeOff.orgId, coachTimeOff.requestId] })
    .returning();
  if (!row) {
    // What was asked for never changes afterwards, only what became of it.
    const [earlier] = await tx.select().from(coachTimeOff).where(eq(coachTimeOff.requestId, body.requestId));
    if (Object.entries(asked).some(([key, value]) => earlier![key as keyof typeof asked] !== value)) throw alreadySent();
    return earlier!.id;
  }
  if (forSomeoneElse) await emit(tx, orgId, 'time_off.decided', { timeOffId: row.id, userId, approved: true });
  else await emit(tx, orgId, 'time_off.requested', { timeOffId: row.id, userId });
  return row.id;
}

const lockTimeOff = async (tx: Tx, id: string): Promise<TimeOffRow> => {
  const [row] = await tx.select().from(coachTimeOff).where(eq(coachTimeOff.id, id)).for('update');
  if (!row) throw notFound('Time off not found');
  return row;
};

export async function decideTimeOff(tx: Tx, id: string, body: z.infer<typeof api.DecideTimeOffBody>, byUserId: string, now: Date): Promise<void> {
  const row = await lockTimeOff(tx, id);
  const status = body.approve ? 'approved' : 'declined';
  if (row.status !== 'requested') {
    if (row.status === status) return;
    throw conflict(row.status === 'canceled' ? 'This request was withdrawn' : `This request has already been ${row.status}`);
  }
  // Classes before their coach, as whoever changes the coaches of a class does.
  const toCover = async () => (body.approve && body.askForCover ? affectedClasses(tx, row, now) : []);
  const locked = await lockSessions(tx, (await toCover()).map((c) => c.sessionId));
  if (body.approve) await lockCoaches(tx, [row.userId]);
  // Nobody gives them another class from here on, but someone may have while the locks were taken.
  const classes = await toCover();
  if (classes.some((c) => !locked.includes(c.sessionId))) throw conflict('Their classes have just been changed. Look at the request again, then approve it');
  await tx
    .update(coachTimeOff)
    .set({ status, decisionNote: body.note || null, decidedBy: byUserId, decidedAt: now })
    .where(eq(coachTimeOff.id, id));
  await emit(tx, row.orgId, 'time_off.decided', { timeOffId: id, userId: row.userId, approved: body.approve });
  for (const c of classes) {
    if (!c.coverRequested) await requestCover(tx, { sessionId: c.sessionId, userId: row.userId, requestedBy: byUserId, requestId: randomUUID() }, now);
  }
}

/** Withdraw a request, or give approved time off back. */
export async function cancelTimeOff(tx: Tx, id: string, now: Date): Promise<void> {
  const row = await lockTimeOff(tx, id);
  if (row.status === 'canceled') return;
  if (row.status === 'declined') throw conflict('This request was declined');
  if (row.endsOn < localDate(now, await orgTimezone(tx, row.orgId))) throw conflict('This time off is over');
  await tx.update(coachTimeOff).set({ status: 'canceled' }).where(eq(coachTimeOff.id, id));
  await emit(tx, row.orgId, 'time_off.canceled', { timeOffId: id, userId: row.userId });
}
