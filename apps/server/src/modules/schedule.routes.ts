import { api } from '@openjim/contracts';
import { asc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { OrgContext } from '../auth.js';
import type { Tx } from '../db/client.js';
import { classSeries, classSeriesAssistants, classSessions, locations } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { addDays, zonedTimeToUtc } from '../lib/time.js';
import { classAccess, lockMembershipsOf } from './eligibility.js';
import { coachesOfSeries, everyone, forStaff, refuseAppointmentClash, sameCoaches, setSeriesCoaches } from './coaching/assignments.js';
import { promoteWaitlist, roster } from './attendance.service.js';
import {
  assertClassTypes,
  addSessionAssistants,
  assertCoaches,
  assertLocation,
  assertProgram,
  cancelSession,
  generateSessions,
  getSession,
  listSessions,
  lockSession,
  lockUpcomingSessionsOfSeries,
  selectSeries,
  toSeries,
  toSession,
  type SeriesRow,
  type SeriesView,
  type SessionRow,
  type SessionView,
} from './schedule.service.js';

const OrgParams = z.object({ orgId: z.uuid() });
const SessionParams = OrgParams.extend({ sessionId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };

async function withAccess(tx: Tx, personId: string, sessions: SessionView[]) {
  const access = await classAccess(tx, personId, sessions);
  return sessions.map((session, i) => ({ ...toSession(session), access: access[i]! }));
}

/** Check that the coaches of new classes have no appointments then, and tell the rest of the system who they were given to. */
async function settleCoaches(
  tx: Tx,
  ctx: OrgContext,
  sessions: SessionRow[],
  seriesId: string | null,
  body: { coachUserId?: string | undefined; assistantUserIds?: string[] | undefined },
): Promise<void> {
  const added = [...(body.coachUserId ? [body.coachUserId] : []), ...(body.assistantUserIds ?? [])];
  if (!added.length || !sessions.length) return;
  await refuseAppointmentClash(tx, sessions.flatMap(({ startsAt, endsAt }) => added.map((userId) => ({ userId, startsAt, endsAt }))));
  await emit(tx, ctx.orgId, 'coaching.changed', { sessionIds: sessions.map((s) => s.id), seriesId, added, removed: [], byUserId: ctx.user.id });
}

const seriesView = async (tx: Tx, seriesId: string) => (await selectSeries(tx).where(eq(classSeries.id, seriesId)))[0]!;

/** Everything past the end of a series goes; a deactivated series keeps nothing upcoming. */
function endOf(series: SeriesRow, timezone: string, now: Date): Date | undefined {
  if (!series.active) return now;
  return series.endsOn ? zonedTimeToUtc(addDays(series.endsOn, 1), '00:00', timezone) : undefined;
}

/** Put the name, type and capacity of a series on its sessions. `upcoming` must be locked. */
async function carryToSessions(tx: Tx, series: SeriesRow, upcoming: SessionRow[], now: Date): Promise<void> {
  const changes = { name: series.name, capacity: series.capacity, classTypeId: series.classTypeId };
  await tx.update(classSessions).set(changes).where(inArray(classSessions.id, upcoming.map((s) => s.id)));
  for (const session of upcoming) {
    if (changes.capacity > session.capacity) await promoteWaitlist(tx, { ...session, ...changes }, now);
  }
}

/** Change a series and carry the change to its sessions that have not started. */
async function changeSeries(tx: Tx, ctx: OrgContext, seriesId: string, body: z.infer<typeof api.UpdateClassSeriesBody>, now: Date): Promise<SeriesView> {
  const [current] = await tx.select().from(classSeries).where(eq(classSeries.id, seriesId)).for('update');
  if (!current) throw notFound('Class series not found');
  if (body.endsOn && body.endsOn < current.startsOn) throw badRequest('endsOn must not be before startsOn');
  const coaches = await coachesOfSeries(tx, current);
  const nextCoaches = {
    coachUserId: body.coachUserId !== undefined ? body.coachUserId : coaches.coachUserId,
    assistantUserIds: body.assistantUserIds ?? coaches.assistantUserIds,
  };
  await assertCoaches(tx, ctx.orgId, nextCoaches.coachUserId, nextCoaches.assistantUserIds);
  if (body.classTypeId && body.classTypeId !== current.classTypeId) await assertClassTypes(tx, [body.classTypeId]);
  if (body.programId) await assertProgram(tx, body.programId);
  const [location] = await tx.select().from(locations).where(eq(locations.id, current.locationId));

  const [series] = await tx
    .update(classSeries)
    .set({
      name: body.name ?? current.name,
      capacity: body.capacity ?? current.capacity,
      classTypeId: body.classTypeId !== undefined ? body.classTypeId : current.classTypeId,
      endsOn: body.endsOn !== undefined ? body.endsOn : current.endsOn,
      active: body.active ?? current.active,
      programId: body.programId !== undefined ? body.programId : current.programId,
    })
    .where(eq(classSeries.id, current.id))
    .returning();

  const cancelFrom = endOf(series!, location!.timezone, now);
  // Locked once for all of them: class by class, their order would again depend on who booked what.
  if (cancelFrom || body.capacity !== undefined) await lockMembershipsOf(tx, (await lockUpcomingSessionsOfSeries(tx, series!.id, now)).map((s) => s.id));
  if (cancelFrom) {
    for (const session of await lockUpcomingSessionsOfSeries(tx, series!.id, now, cancelFrom)) {
      await cancelSession(tx, session, now);
    }
  }

  const upcoming = await lockUpcomingSessionsOfSeries(tx, series!.id, now);
  if (body.name !== undefined || body.capacity !== undefined || body.classTypeId !== undefined) {
    await carryToSessions(tx, series!, upcoming, now);
  }

  // Only a real change: an earlier "from this class on" may have left sooner classes with someone else.
  if (!sameCoaches(coaches, nextCoaches)) {
    await setSeriesCoaches(tx, series!, upcoming, nextCoaches, ctx.user.id, now);
    series!.coachUserId = nextCoaches.coachUserId;
  }

  // A later end date or a reactivation may leave days inside the horizon without sessions.
  if (await generateSessions(tx, series!, location!.timezone, now)) {
    const known = new Set(upcoming.map((s) => s.id));
    const created = (await lockUpcomingSessionsOfSeries(tx, series!.id, now)).filter((s) => !known.has(s.id));
    await refuseAppointmentClash(tx, created.flatMap(({ startsAt, endsAt }) => everyone(nextCoaches).map((userId) => ({ userId, startsAt, endsAt }))));
  }
  return seriesView(tx, series!.id);
}

const seriesRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { db, auth }) => {
  app.get(
    '/orgs/:orgId/class-series',
    { schema: { tags: ['schedule'], summary: 'List recurring classes', params: OrgParams, response: { 200: z.array(api.ClassSeries), ...errors } } },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId);
      const rows = await db.withOrg(ctx.orgId, (tx) => selectSeries(tx).orderBy(asc(classSeries.name), asc(classSeries.id)));
      return rows.map(toSeries);
    },
  );

  app.post(
    '/orgs/:orgId/class-series',
    {
      schema: {
        tags: ['schedule'],
        summary: 'Create a recurring class',
        description: "Days and start time are in the location's time zone. Sessions for the next four weeks are created at once; a daily job keeps that window filled.",
        params: OrgParams,
        body: api.CreateClassSeriesBody,
        response: { 201: api.ClassSeries, ...errors },
      },
    },
    async (req, reply) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
      const body = req.body;
      if (body.endsOn && body.endsOn < body.startsOn) throw badRequest('endsOn must not be before startsOn');
      const series = await db.withOrg(ctx.orgId, async (tx) => {
        // Held so that its time zone does not change before the classes made in it can be seen.
        await tx.select({ id: locations.id }).from(locations).where(eq(locations.id, body.locationId)).for('share');
        const location = await assertLocation(tx, body.locationId);
        await assertCoaches(tx, ctx.orgId, body.coachUserId, body.assistantUserIds);
        if (body.classTypeId) await assertClassTypes(tx, [body.classTypeId]);
        if (body.programId) await assertProgram(tx, body.programId);
        const [created] = await tx
          .insert(classSeries)
          .values({
            orgId: ctx.orgId,
            locationId: location.id,
            classTypeId: body.classTypeId ?? null,
            name: body.name,
            description: body.description ?? null,
            coachUserId: body.coachUserId ?? null,
            weekdays: [...new Set(body.weekdays)].sort((a, b) => a - b),
            startTime: body.startTime,
            durationMinutes: body.durationMinutes,
            capacity: body.capacity,
            startsOn: body.startsOn,
            endsOn: body.endsOn ?? null,
            programId: body.programId ?? null,
          })
          .returning();
        const assistants = body.assistantUserIds ?? [];
        if (assistants.length) await tx.insert(classSeriesAssistants).values(assistants.map((userId) => ({ orgId: ctx.orgId, seriesId: created!.id, userId })));
        await emit(tx, ctx.orgId, 'class_series.created', { seriesId: created!.id, name: created!.name });
        const now = new Date();
        await generateSessions(tx, created!, location.timezone, now);
        const sessions = await lockUpcomingSessionsOfSeries(tx, created!.id, now);
        await settleCoaches(tx, ctx, sessions, created!.id, body);
        return seriesView(tx, created!.id);
      });
      return reply.code(201).send(toSeries(series));
    },
  );

  app.patch(
    '/orgs/:orgId/class-series/:seriesId',
    {
      schema: {
        tags: ['schedule'],
        summary: 'Change, end or pause a recurring class',
        description:
          'Name, class type, capacity and coach also change on sessions that have not started; people already booked keep their place. Sessions whose coaches were changed on their own (a substitute, say) keep them. Ending or deactivating the series cancels its upcoming sessions after the end date (all of them when deactivated), which cancels their reservations and returns credits. Canceled sessions are not restored if the series is later extended or reactivated.',
        params: OrgParams.extend({ seriesId: z.uuid() }),
        body: api.UpdateClassSeriesBody,
        response: { 200: api.ClassSeries, ...errors },
      },
    },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
      const now = new Date();
      return toSeries(await db.withOrg(ctx.orgId, (tx) => changeSeries(tx, ctx, req.params.seriesId, req.body, now)));
    },
  );
};

const sessionRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { db, auth }) => {
  app.get(
    '/orgs/:orgId/class-sessions',
    {
      schema: {
        tags: ['schedule'],
        summary: 'The schedule between two instants',
        description: 'Sessions starting at or after `from` and before `to`, at most 62 days apart, earliest first. Includes canceled sessions.',
        params: OrgParams,
        querystring: api.ListSessionsQuery,
        response: { 200: z.array(api.StaffClassSession), ...errors },
      },
    },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId);
      return db.withOrg(ctx.orgId, async (tx) => forStaff(tx, await listSessions(tx, req.query, { scheduledOnly: false }), new Date(), ctx.permissions));
    },
  );

  app.post(
    '/orgs/:orgId/class-sessions',
    {
      schema: {
        tags: ['schedule'],
        summary: 'Create a one-off session',
        params: OrgParams,
        body: api.CreateClassSessionBody,
        response: { 201: api.ClassSession, ...errors },
      },
    },
    async (req, reply) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
      const body = req.body;
      const startsAt = new Date(body.startsAt);
      const session = await db.withOrg(ctx.orgId, async (tx) => {
        const location = await assertLocation(tx, body.locationId);
        await assertCoaches(tx, ctx.orgId, body.coachUserId, body.assistantUserIds);
        if (body.classTypeId) await assertClassTypes(tx, [body.classTypeId]);
        const [created] = await tx
          .insert(classSessions)
          .values({
            orgId: ctx.orgId,
            locationId: location.id,
            classTypeId: body.classTypeId ?? null,
            name: body.name,
            coachUserId: body.coachUserId ?? null,
            startsAt,
            endsAt: new Date(startsAt.getTime() + body.durationMinutes * 60_000),
            capacity: body.capacity,
          })
          .returning();
        await emit(tx, ctx.orgId, 'class_session.created', {
          sessionId: created!.id,
          name: created!.name,
          startsAt: created!.startsAt.toISOString(),
        });
        await addSessionAssistants(tx, ctx.orgId, [created!.id], body.assistantUserIds ?? []);
        await settleCoaches(tx, ctx, [created!], null, body);
        return (await getSession(tx, created!.id))!;
      });
      return reply.code(201).send(toSession(session));
    },
  );

  app.get(
    '/orgs/:orgId/class-sessions/:sessionId',
    { schema: { tags: ['schedule'], summary: 'Get a session', params: SessionParams, response: { 200: api.StaffClassSession, ...errors } } },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId);
      return db.withOrg(ctx.orgId, async (tx) => {
        const session = await getSession(tx, req.params.sessionId);
        if (!session) throw notFound('Class not found');
        return (await forStaff(tx, [session], new Date(), ctx.permissions))[0]!;
      });
    },
  );

  app.post(
    '/orgs/:orgId/class-sessions/:sessionId/cancel',
    {
      schema: {
        tags: ['schedule'],
        summary: 'Cancel a session',
        description: 'Cancels every reservation and waitlist place on it and returns the credits they held. Canceling a canceled session changes nothing.',
        params: SessionParams,
        response: { 200: api.ClassSession, ...errors },
      },
    },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
      const session = await db.withOrg(ctx.orgId, async (tx) => {
        const locked = await lockSession(tx, req.params.sessionId);
        if (!locked) throw notFound('Class not found');
        await cancelSession(tx, locked, new Date());
        return (await getSession(tx, locked.id))!;
      });
      return toSession(session);
    },
  );

  app.get(
    '/orgs/:orgId/class-sessions/:sessionId/roster',
    {
      schema: {
        tags: ['schedule'],
        summary: 'Who is booked and who is waiting',
        description: 'Booked people in booking order, then the waitlist in queue order.',
        params: SessionParams,
        response: { 200: z.array(api.RosterEntry), ...errors },
      },
    },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId);
      if (!ctx.permissions.has('attendance.manage') && !ctx.permissions.has('people.read')) throw forbidden();
      return db.withOrg(ctx.orgId, async (tx) => {
        if (!(await getSession(tx, req.params.sessionId))) throw notFound('Class not found');
        return roster(tx, req.params.sessionId);
      });
    },
  );
};

const myScheduleRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { db, auth }) => {
  app.get(
    '/my/orgs/:orgId/class-sessions',
    {
      schema: {
        tags: ['my'],
        summary: 'The schedule a member can book from',
        description: 'Like the staff schedule, without canceled sessions. `access` says whether my membership covers each class, by the same rule booking applies.',
        params: OrgParams,
        querystring: api.ListSessionsQuery,
        response: { 200: z.array(api.MyClassSession), ...errors },
      },
    },
    async (req) => {
      const ctx = await auth.personContext(req, req.params.orgId);
      return db.withOrg(ctx.orgId, async (tx) => withAccess(tx, ctx.personId, await listSessions(tx, req.query, { scheduledOnly: true })));
    },
  );

  app.get(
    '/my/orgs/:orgId/class-sessions/:sessionId',
    { schema: { tags: ['my'], summary: 'One class on the schedule', params: SessionParams, response: { 200: api.MyClassSession, ...errors } } },
    async (req) => {
      const ctx = await auth.personContext(req, req.params.orgId);
      return db.withOrg(ctx.orgId, async (tx) => {
        const session = await getSession(tx, req.params.sessionId);
        if (!session) throw notFound('Class not found');
        return (await withAccess(tx, ctx.personId, [session]))[0]!;
      });
    },
  );
};

export const scheduleRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await seriesRoutes(app, deps);
    await sessionRoutes(app, deps);
    await myScheduleRoutes(app, deps);
  };
