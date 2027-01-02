import type { api } from '@openjim/contracts';
import { and, asc, eq, getTableColumns, gt, gte, inArray, lt, ne, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../db/client.js';
import {
  classSeries,
  classSeriesAssistants,
  classSessionAssistants,
  classSessions,
  classTypes,
  coachProfiles,
  coverRequests,
  locations,
  orgMembers,
  programs,
  reservations,
  users,
} from '../db/schema.js';
import { emit, emitAll } from '../events/outbox.js';
import { badRequest } from '../lib/errors.js';
import { addDays, localDate, weekdayOf, zonedTimeToUtc } from '../lib/time.js';
import { lockMembershipsOf, releaseCredits } from './eligibility.js';

/** Sessions of a series exist this many days ahead of today, in the location's time zone. */
export const GENERATION_HORIZON_DAYS = 28;
/** The widest window one schedule request may ask for. */
export const MAX_LIST_RANGE_DAYS = 62;

export type SeriesRow = typeof classSeries.$inferSelect;
export type SessionRow = typeof classSessions.$inferSelect;
type Named = { id: string; name: string } | null;
type ClassCoach = z.infer<typeof api.ClassCoach>;
export type SeriesView = SeriesRow & { classType: Named; coaches: ClassCoach[] };
export type SessionView = SessionRow & { timezone: string; classType: Named; coaches: ClassCoach[]; bookedCount: number; waitlistCount: number };

export const toSeries = (s: SeriesView) => ({
  id: s.id,
  orgId: s.orgId,
  locationId: s.locationId,
  classType: s.classType,
  name: s.name,
  description: s.description,
  coachUserId: s.coachUserId,
  coaches: s.coaches,
  weekdays: s.weekdays,
  startTime: s.startTime,
  durationMinutes: s.durationMinutes,
  capacity: s.capacity,
  startsOn: s.startsOn,
  endsOn: s.endsOn,
  active: s.active,
  programId: s.programId,
});

export const toSession = (s: SessionView) => ({
  id: s.id,
  orgId: s.orgId,
  locationId: s.locationId,
  timezone: s.timezone,
  seriesId: s.seriesId,
  classType: s.classType,
  name: s.name,
  coachUserId: s.coachUserId,
  coaches: s.coaches,
  startsAt: s.startsAt.toISOString(),
  endsAt: s.endsAt.toISOString(),
  capacity: s.capacity,
  status: s.status,
  bookedCount: s.bookedCount,
  waitlistCount: s.waitlistCount,
});

// Table names are written out because Drizzle drops the table qualifier from
// columns in a single-table select list, which would bind "id" to the inner table.
const countReservations = (status: 'booked' | 'waitlisted') =>
  sql<number>`(select count(*)::int from reservations r where r.session_id = class_sessions.id and r.status = ${status})`;

/** The lead first, then assistants by name. */
const coachesOf = (table: 'class_series' | 'class_sessions') => {
  const [owner, assistants, key] =
    table === 'class_series' ? [sql`class_series`, sql`class_series_assistants`, sql`series_id`] : [sql`class_sessions`, sql`class_session_assistants`, sql`session_id`];
  return sql<ClassCoach[]>`(
    select coalesce(json_agg(json_build_object('userId', c.user_id, 'name', p.name, 'photoUrl', p.photo_url, 'role', c.role) order by c.role desc, p.name), '[]'::json)
    from (
      select ${owner}.coach_user_id as user_id, 'lead' as role
      union all select a.user_id, 'assistant' from ${assistants} a where a.${key} = ${owner}.id
    ) c
    join coach_profiles p on p.org_id = ${owner}.org_id and p.user_id = c.user_id)`;
};

const sessionColumns = {
  id: classSessions.id,
  orgId: classSessions.orgId,
  locationId: classSessions.locationId,
  timezone: sql<string>`(select l.timezone from locations l where l.id = class_sessions.location_id)`,
  seriesId: classSessions.seriesId,
  classTypeId: classSessions.classTypeId,
  classType: { id: classTypes.id, name: classTypes.name },
  name: classSessions.name,
  coachUserId: classSessions.coachUserId,
  ownCoaches: classSessions.ownCoaches,
  coaches: coachesOf('class_sessions'),
  startsAt: classSessions.startsAt,
  endsAt: classSessions.endsAt,
  capacity: classSessions.capacity,
  status: classSessions.status,
  canceledAt: classSessions.canceledAt,
  createdAt: classSessions.createdAt,
  bookedCount: countReservations('booked'),
  waitlistCount: countReservations('waitlisted'),
};

const selectSessions = (tx: Tx) => tx.select(sessionColumns).from(classSessions).leftJoin(classTypes, eq(classTypes.id, classSessions.classTypeId));

/** Sessions this person leads or assists. */
export const isCoachOf = (userId: string): SQL =>
  sql`(${classSessions.coachUserId} = ${userId} or exists (
    select 1 from ${classSessionAssistants} where ${classSessionAssistants.sessionId} = ${classSessions.id} and ${classSessionAssistants.userId} = ${userId}))`;

export async function listSessions(
  tx: Tx,
  query: { from: string; to: string; locationId?: string | undefined },
  opts: { scheduledOnly: boolean; coachUserId?: string },
): Promise<SessionView[]> {
  const from = new Date(query.from);
  const to = new Date(query.to);
  if (to.getTime() <= from.getTime()) throw badRequest('"to" must be after "from"');
  if (to.getTime() - from.getTime() > MAX_LIST_RANGE_DAYS * 86_400_000) {
    throw badRequest(`Ask for at most ${MAX_LIST_RANGE_DAYS} days at a time`);
  }
  const filters: SQL[] = [gte(classSessions.startsAt, from), lt(classSessions.startsAt, to)];
  if (query.locationId) filters.push(eq(classSessions.locationId, query.locationId));
  if (opts.scheduledOnly) filters.push(eq(classSessions.status, 'scheduled'));
  if (opts.coachUserId) filters.push(isCoachOf(opts.coachUserId));
  return selectSessions(tx)
    .where(and(...filters))
    .orderBy(asc(classSessions.startsAt), asc(classSessions.id));
}

export async function getSession(tx: Tx, sessionId: string): Promise<SessionView | undefined> {
  const [row] = await selectSessions(tx).where(eq(classSessions.id, sessionId));
  return row;
}

/**
 * Lock one session for the rest of the transaction. Everything that reads a
 * session's bookings and then changes them (booking, canceling, promoting,
 * check-in) takes this lock first, so those steps run one at a time per session.
 */
export async function lockSession(tx: Tx, sessionId: string): Promise<SessionRow | undefined> {
  const [row] = await tx.select().from(classSessions).where(eq(classSessions.id, sessionId)).for('update');
  return row;
}

/** Lock several sessions, earliest first as everywhere. Returns the ids of those that exist. */
export async function lockSessions(tx: Tx, sessionIds: string[]): Promise<string[]> {
  if (!sessionIds.length) return [];
  const rows = await tx.select({ id: classSessions.id }).from(classSessions).where(inArray(classSessions.id, sessionIds)).orderBy(asc(classSessions.startsAt), asc(classSessions.id)).for('update');
  return rows.map((r) => r.id);
}

export async function assertLocation(tx: Tx, locationId: string): Promise<typeof locations.$inferSelect> {
  const [location] = await tx.select().from(locations).where(eq(locations.id, locationId));
  if (!location) throw badRequest('Unknown location');
  return location;
}

export async function assertProgram(tx: Tx, programId: string): Promise<void> {
  const [program] = await tx.select({ id: programs.id }).from(programs).where(eq(programs.id, programId));
  if (!program) throw badRequest('Unknown program');
}

/**
 * Check the coaches chosen for a class: staff of this gym, each of them once.
 * Someone assigned for the first time becomes a coach by it and gets a profile.
 */
export async function assertCoaches(tx: Tx, orgId: string, coachUserId: string | null | undefined, assistantUserIds: string[] = []): Promise<void> {
  const ids = [...(coachUserId ? [coachUserId] : []), ...assistantUserIds];
  if (!ids.length) return;
  if (new Set(ids).size !== ids.length) throw badRequest('The same person is chosen more than once for this class');
  const staff = await tx
    .select({ userId: orgMembers.userId, name: users.name })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(inArray(orgMembers.userId, ids));
  if (staff.length !== ids.length) throw badRequest('The coach must be a staff member of this organization');
  await tx.insert(coachProfiles).values(staff.map(({ userId, name }) => ({ orgId, userId, name }))).onConflictDoNothing();
}

export const seriesAssistants = async (tx: Tx, seriesId: string): Promise<string[]> =>
  (await tx.select({ userId: classSeriesAssistants.userId }).from(classSeriesAssistants).where(eq(classSeriesAssistants.seriesId, seriesId))).map((a) => a.userId);

export async function addSessionAssistants(tx: Tx, orgId: string, sessionIds: string[], userIds: string[]): Promise<void> {
  const rows = sessionIds.flatMap((sessionId) => userIds.map((userId) => ({ orgId, sessionId, userId })));
  if (rows.length) await tx.insert(classSessionAssistants).values(rows);
}

/** Class types newly put on a class or a plan must be in use; leave out the ones it already has. */
export async function assertClassTypes(tx: Tx, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const found = await tx.select({ id: classTypes.id }).from(classTypes).where(and(inArray(classTypes.id, ids), eq(classTypes.active, true)));
  if (found.length !== new Set(ids).size) throw badRequest('Unknown or inactive class type');
}

export const selectSeries = (tx: Tx) =>
  tx
    .select({ ...getTableColumns(classSeries), classType: { id: classTypes.id, name: classTypes.name }, coaches: coachesOf('class_series') })
    .from(classSeries)
    .leftJoin(classTypes, eq(classTypes.id, classSeries.classTypeId));

type Recurrence = Pick<SeriesRow, 'weekdays' | 'startTime' | 'durationMinutes'>;

/** When a recurring class takes place between two dates, both included. */
export function occurrences(series: Recurrence, from: string, to: string, timezone: string): Array<{ startsAt: Date; endsAt: Date }> {
  const found = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    if (!series.weekdays.includes(weekdayOf(date))) continue;
    const startsAt = zonedTimeToUtc(date, series.startTime, timezone);
    found.push({ startsAt, endsAt: new Date(startsAt.getTime() + series.durationMinutes * 60_000) });
  }
  return found;
}

/**
 * What is due of one series as of `now`: every matching local date from the day after
 * `generated_through` up to the horizon or the series' end. Undefined when that leaves no day.
 *
 * Dates before today are never generated: a series may be created with a start
 * date far in the past, and nobody can book a class that is over.
 */
export function dueOf(series: SeriesRow, timezone: string, now: Date) {
  if (!series.active) return undefined;
  const today = localDate(now, timezone);
  const horizon = addDays(today, GENERATION_HORIZON_DAYS);
  // ISO dates compare correctly as strings.
  let from = series.startsOn > today ? series.startsOn : today;
  if (series.generatedThrough && addDays(series.generatedThrough, 1) > from) from = addDays(series.generatedThrough, 1);
  const to = series.endsOn && series.endsOn < horizon ? series.endsOn : horizon;
  return from > to ? undefined : { through: to, times: occurrences(series, from, to, timezone) };
}

/**
 * Create the sessions of one series that are due as of `now`. Safe to repeat; (series_id, starts_at) is unique
 * and conflicts are skipped. The caller must hold a lock on the series row.
 */
export async function generateSessions(tx: Tx, series: SeriesRow, timezone: string, now: Date): Promise<number> {
  const due = dueOf(series, timezone, now);
  if (!due) return 0;
  const rows: Array<typeof classSessions.$inferInsert> = due.times.map(({ startsAt, endsAt }) => ({
    orgId: series.orgId,
    locationId: series.locationId,
    seriesId: series.id,
    classTypeId: series.classTypeId,
    name: series.name,
    coachUserId: series.coachUserId,
    startsAt,
    endsAt,
    capacity: series.capacity,
  }));

  let created = 0;
  if (rows.length > 0) {
    const inserted = await tx
      .insert(classSessions)
      .values(rows)
      .onConflictDoNothing({ target: [classSessions.seriesId, classSessions.startsAt] })
      .returning();
    await emitAll(
      tx,
      series.orgId,
      'class_session.created',
      inserted.map((s) => ({ sessionId: s.id, name: s.name, startsAt: s.startsAt.toISOString() })),
    );
    await addSessionAssistants(tx, series.orgId, inserted.map((s) => s.id), await seriesAssistants(tx, series.id));
    created = inserted.length;
  }
  await tx.update(classSeries).set({ generatedThrough: due.through }).where(eq(classSeries.id, series.id));
  return created;
}

/** Stop looking for cover on a session, or only for these coaches' places in it. The session must be locked. */
export async function closeCover(tx: Tx, sessionId: string, now: Date, userIds?: string[]): Promise<void> {
  const filters = [eq(coverRequests.sessionId, sessionId), eq(coverRequests.status, 'open')];
  if (userIds) filters.push(inArray(coverRequests.userId, userIds));
  const closed = await tx.update(coverRequests).set({ status: 'canceled', closedAt: now }).where(and(...filters)).returning();
  for (const c of closed) await emit(tx, c.orgId, 'cover.closed', { coverId: c.id, sessionId, userId: c.userId, status: c.status });
}

/**
 * Cancel a session and everything booked on it: every live reservation is
 * canceled, every held credit goes back, and each change is announced.
 * `session` must be locked (lockSession). Canceling twice changes nothing.
 */
export async function cancelSession(tx: Tx, session: SessionRow, now: Date): Promise<void> {
  if (session.status === 'canceled') return;
  await tx.update(classSessions).set({ status: 'canceled', canceledAt: now }).where(eq(classSessions.id, session.id));
  await closeCover(tx, session.id, now);
  await lockMembershipsOf(tx, [session.id]);

  const live = await tx
    .select()
    .from(reservations)
    .where(and(eq(reservations.sessionId, session.id), ne(reservations.status, 'canceled')))
    .orderBy(asc(reservations.createdAt), asc(reservations.id))
    .for('update');
  await releaseCredits(tx, live.flatMap((r) => (r.creditHeld && r.subscriptionId ? [r.subscriptionId] : [])));
  await emitAll(
    tx,
    session.orgId,
    'reservation.canceled',
    live.map((r) => ({ reservationId: r.id, sessionId: session.id, personId: r.personId })),
  );
  if (live.length > 0) {
    await tx
      .update(reservations)
      .set({ status: 'canceled', canceledAt: now, creditHeld: false })
      .where(inArray(reservations.id, live.map((r) => r.id)));
  }
  await emit(tx, session.orgId, 'class_session.canceled', {
    sessionId: session.id,
    name: session.name,
    startsAt: session.startsAt.toISOString(),
  });
}

/** Lock and return the sessions of a series that have not started, earliest first. */
export async function lockUpcomingSessionsOfSeries(tx: Tx, seriesId: string, now: Date, startingAtOrAfter?: Date): Promise<SessionRow[]> {
  const filters: SQL[] = [eq(classSessions.seriesId, seriesId), eq(classSessions.status, 'scheduled'), gt(classSessions.startsAt, now)];
  if (startingAtOrAfter) filters.push(gte(classSessions.startsAt, startingAtOrAfter));
  return tx
    .select()
    .from(classSessions)
    .where(and(...filters))
    .orderBy(asc(classSessions.startsAt), asc(classSessions.id))
    .for('update');
}

export async function getSessionsByIds(tx: Tx, sessionIds: string[]): Promise<Map<string, SessionView>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await selectSessions(tx).where(inArray(classSessions.id, sessionIds));
  return new Map(rows.map((row) => [row.id, row]));
}
