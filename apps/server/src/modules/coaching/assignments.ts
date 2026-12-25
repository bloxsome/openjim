import type { api } from '@openjim/contracts';
import { and, asc, eq, gt, inArray, lt } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { appointments, appointmentTypes, classSeries, classSeriesAssistants, classSessionAssistants, classSessions, coachProfiles, coverRequests, locations } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { formatClock, formatDay } from '../../lib/format.js';
import {
  addSessionAssistants,
  assertCoaches,
  closeCover,
  lockSession,
  lockUpcomingSessionsOfSeries,
  seriesAssistants,
  toSession,
  type SeriesRow,
  type SessionRow,
  type SessionView,
} from '../schedule.service.js';
import { coachJudge, spanOf, summarize, type CoachRole } from './issues.js';

/**
 * Who coaches what. Locks are always taken in the same order: location, series,
 * sessions by start time, cover request, coaches by id.
 */

export interface Coaches {
  coachUserId: string | null;
  assistantUserIds: string[];
}

export const everyone = (c: Coaches): string[] => [...(c.coachUserId ? [c.coachUserId] : []), ...c.assistantUserIds];
export const roleIn = (c: Coaches, userId: string): CoachRole => (c.coachUserId === userId ? 'lead' : 'assistant');
export const sameCoaches = (a: Coaches, b: Coaches) =>
  a.coachUserId === b.coachUserId && a.assistantUserIds.length === b.assistantUserIds.length && a.assistantUserIds.every((id) => b.assistantUserIds.includes(id));

/** Two classes at the same time must not both find a coach free, so whoever gives a coach a class holds their row. */
export async function lockCoaches(tx: Tx, userIds: string[]): Promise<void> {
  if (userIds.length) await tx.select({ userId: coachProfiles.userId }).from(coachProfiles).where(inArray(coachProfiles.userId, userIds)).orderBy(asc(coachProfiles.userId)).for('update');
}

/**
 * Refuse to give coaches classes that fall on their appointments. Unlike other
 * issues this cannot be let pass: a client has been promised that time. Takes the coaches' locks.
 */
export async function refuseAppointmentClash(tx: Tx, gained: Array<{ userId: string; startsAt: Date; endsAt: Date }>): Promise<void> {
  if (!gained.length) return;
  const userIds = [...new Set(gained.map((g) => g.userId))];
  await lockCoaches(tx, userIds);
  const from = new Date(Math.min(...gained.map((g) => g.startsAt.getTime())));
  const to = new Date(Math.max(...gained.map((g) => g.endsAt.getTime())));
  const booked = await tx
    .select({ appointment: appointments, type: appointmentTypes.name, coach: coachProfiles.name, timezone: locations.timezone })
    .from(appointments)
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .innerJoin(coachProfiles, eq(coachProfiles.userId, appointments.coachUserId))
    .innerJoin(locations, eq(locations.id, appointments.locationId))
    .where(and(inArray(appointments.coachUserId, userIds), eq(appointments.status, 'scheduled'), lt(appointments.blockedFrom, to), gt(appointments.blockedTo, from)))
    .orderBy(asc(appointments.startsAt));
  const clash = booked.find(({ appointment: a }) => gained.some((g) => g.userId === a.coachUserId && g.startsAt < a.blockedTo && g.endsAt > a.blockedFrom));
  if (!clash) return;
  const { appointment, type, coach, timezone } = clash;
  const when = `${formatDay(appointment.startsAt, timezone)} at ${formatClock(appointment.startsAt, timezone)}`;
  throw new HttpError(409, 'coach_booked', `${coach} has an appointment then: ${type}, ${when}. Move it first, or choose another coach`);
}

export async function coachesOfSessions(tx: Tx, sessions: SessionRow[]): Promise<Map<string, Coaches>> {
  const assistants = sessions.length
    ? await tx.select().from(classSessionAssistants).where(inArray(classSessionAssistants.sessionId, sessions.map((s) => s.id)))
    : [];
  return new Map(
    sessions.map((s) => [s.id, { coachUserId: s.coachUserId, assistantUserIds: assistants.filter((a) => a.sessionId === s.id).map((a) => a.userId) }]),
  );
}

export const coachesOfSession = async (tx: Tx, session: SessionRow): Promise<Coaches> => (await coachesOfSessions(tx, [session])).get(session.id)!;
export const coachesOfSeries = async (tx: Tx, series: SeriesRow): Promise<Coaches> => ({
  coachUserId: series.coachUserId,
  assistantUserIds: await seriesAssistants(tx, series.id),
});

/**
 * Give locked sessions these coaches and announce it as one change. A request
 * for cover ends when the coach it was for is no longer on the class.
 */
async function setCoaches(
  tx: Tx,
  sessions: SessionRow[],
  next: Coaches,
  opts: { ownCoaches: boolean; seriesId: string | null; byUserId: string; now: Date },
): Promise<void> {
  const before = await coachesOfSessions(tx, sessions);
  const changed = sessions.filter((s) => !sameCoaches(before.get(s.id)!, next));
  const ids = changed.map((s) => s.id);
  await refuseAppointmentClash(
    tx,
    changed.flatMap((s) => (s.endsAt > opts.now ? everyone(next).filter((id) => !everyone(before.get(s.id)!).includes(id)).map((userId) => ({ userId, startsAt: s.startsAt, endsAt: s.endsAt })) : [])),
  );
  const added = new Set<string>();
  const removed = new Set<string>();
  for (const s of changed) {
    const was = everyone(before.get(s.id)!);
    const gone = was.filter((id) => !everyone(next).includes(id));
    for (const id of everyone(next)) if (!was.includes(id)) added.add(id);
    for (const id of gone) removed.add(id);
    if (gone.length) await closeCover(tx, s.id, opts.now, gone);
  }
  if (sessions.length) {
    await tx
      .update(classSessions)
      .set({ coachUserId: next.coachUserId, ownCoaches: opts.ownCoaches })
      .where(inArray(classSessions.id, sessions.map((s) => s.id)));
  }
  if (!changed.length) return;
  await tx.delete(classSessionAssistants).where(inArray(classSessionAssistants.sessionId, ids));
  await addSessionAssistants(tx, changed[0]!.orgId, ids, next.assistantUserIds);
  await emit(tx, changed[0]!.orgId, 'coaching.changed', {
    sessionIds: ids,
    seriesId: opts.seriesId,
    added: [...added],
    removed: [...removed],
    byUserId: opts.byUserId,
  });
}

/** Change the coaches of one locked session, apart from the recurring class it belongs to. */
export async function setSessionCoaches(tx: Tx, session: SessionRow, next: Coaches, byUserId: string, now: Date): Promise<void> {
  const [series] = session.seriesId ? await tx.select().from(classSeries).where(eq(classSeries.id, session.seriesId)) : [];
  const ownCoaches = series !== undefined && !sameCoaches(next, await coachesOfSeries(tx, series));
  await setCoaches(tx, [session], next, { ownCoaches, seriesId: null, byUserId, now });
}

/** Change the coaches of a locked series, and of those of these locked sessions that do not have their own. Returns how many kept theirs. */
export async function setSeriesCoaches(tx: Tx, series: SeriesRow, sessions: SessionRow[], next: Coaches, byUserId: string, now: Date): Promise<number> {
  await tx.update(classSeries).set({ coachUserId: next.coachUserId }).where(eq(classSeries.id, series.id));
  await tx.delete(classSeriesAssistants).where(eq(classSeriesAssistants.seriesId, series.id));
  if (next.assistantUserIds.length) {
    await tx.insert(classSeriesAssistants).values(next.assistantUserIds.map((userId) => ({ orgId: series.orgId, seriesId: series.id, userId })));
  }
  const following = sessions.filter((s) => !s.ownCoaches);
  await setCoaches(tx, following, next, { ownCoaches: false, seriesId: series.id, byUserId, now });
  return sessions.length - following.length;
}

/** Refuse a change that gives someone a class that something speaks against, naming what. */
async function refuseIssues(tx: Tx, sessions: SessionRow[], next: Coaches): Promise<void> {
  const before = await coachesOfSessions(tx, sessions);
  const names: string[] = [];
  const judge = await coachJudge(tx, { ...spanOf(sessions), userIds: everyone(next) });
  for (const { userId, name } of judge.profiles) {
    const role = roleIn(next, userId);
    const gained = sessions.filter((s) => {
      const was = before.get(s.id)!;
      return !everyone(was).includes(userId) || roleIn(was, userId) !== role;
    });
    const issues = summarize(gained.map((s) => judge.issues(userId, s, role)));
    if (issues.length) names.push(`${name}: ${issues.map((i) => i.message).join(', ')}`);
  }
  if (names.length) throw new HttpError(409, 'coach_issues', names.join('. '));
}

export async function assignCoaches(
  tx: Tx,
  sessionId: string,
  body: z.infer<typeof api.AssignCoachesBody>,
  by: { orgId: string; userId: string },
  now: Date,
): Promise<{ changed: number; kept: number }> {
  const [found] = await tx.select({ seriesId: classSessions.seriesId }).from(classSessions).where(eq(classSessions.id, sessionId));
  if (!found) throw notFound('Class not found');
  const next: Coaches = { coachUserId: body.coachUserId, assistantUserIds: body.assistantUserIds };
  await assertCoaches(tx, by.orgId, next.coachUserId, next.assistantUserIds);

  if (body.scope === 'this') {
    const session = (await lockSession(tx, sessionId))!;
    if (session.status === 'canceled') throw conflict('This class has been canceled');
    await lockCoaches(tx, everyone(next));
    // A class that is over can still be put right, for the record of who taught it.
    if (!body.allowIssues && session.endsAt > now) await refuseIssues(tx, [session], next);
    await setSessionCoaches(tx, session, next, by.userId, now);
    return { changed: 1, kept: 0 };
  }

  if (!found.seriesId) throw badRequest('This class does not repeat, so there are no following ones to change');
  const [series] = await tx.select().from(classSeries).where(eq(classSeries.id, found.seriesId)).for('update');
  const [start] = await tx.select({ startsAt: classSessions.startsAt }).from(classSessions).where(eq(classSessions.id, sessionId));
  const sessions = await lockUpcomingSessionsOfSeries(tx, series!.id, now, start!.startsAt);
  const chosen = sessions.find((s) => s.id === sessionId);
  if (!chosen) throw conflict('This class has begun or was canceled. Change it on its own, or start from a later one');
  // The class the change starts from follows the series again, whatever was done to it before.
  chosen.ownCoaches = false;
  await lockCoaches(tx, everyone(next));
  const following = sessions.filter((s) => !s.ownCoaches);
  if (!body.allowIssues) await refuseIssues(tx, following, next);
  const kept = await setSeriesCoaches(tx, series!, sessions, next, by.userId, now);
  return { changed: following.length, kept };
}

/**
 * Sessions as staff see them: with whether cover is being looked for and, for those who
 * arrange the coaches, what is wrong with them, which tells of leave and qualifications.
 */
export async function forStaff(tx: Tx, sessions: SessionView[], now: Date, viewer: Set<string>) {
  const arranges = viewer.has('schedule.manage') || viewer.has('coach.manage');
  const ahead = sessions.filter((s) => s.status === 'scheduled' && s.endsAt > now);
  const covers = await openCover(tx, sessions);
  const userIds = [...new Set(ahead.flatMap((s) => s.coaches.map((c) => c.userId)))];
  const judge = arranges && userIds.length ? await coachJudge(tx, { ...spanOf(ahead), userIds }) : undefined;
  return sessions.map((s) => ({
    ...toSession(s),
    ownCoaches: s.ownCoaches,
    coachIssues: judge && ahead.includes(s) ? s.coaches.flatMap((c) => judge.issues(c.userId, s, c.role).map((issue) => ({ ...issue, userId: c.userId }))) : [],
    cover: covers.get(s.id) ?? null,
  }));
}

/** The open request for cover on each session; with `userId`, only for that coach's place. */
export async function openCover(tx: Tx, sessions: SessionView[], userId?: string) {
  const rows = sessions.length
    ? await tx
        .select()
        .from(coverRequests)
        .where(and(eq(coverRequests.status, 'open'), inArray(coverRequests.sessionId, sessions.map((s) => s.id)), userId ? eq(coverRequests.userId, userId) : undefined))
        .orderBy(asc(coverRequests.createdAt))
    : [];
  return new Map(rows.map((c) => [c.sessionId, { id: c.id, userId: c.userId, respondBy: c.respondBy.toISOString(), escalated: c.escalatedAt !== null }]));
}
