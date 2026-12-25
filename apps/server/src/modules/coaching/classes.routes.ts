import { api } from '@openjim/contracts';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { OrgContext } from '../../auth.js';
import type { Tx } from '../../db/client.js';
import { appointments, appointmentTypes, classSessions, coachCalendarFeeds, locations, orgs } from '../../db/schema.js';
import { hashToken, newSessionToken } from '../../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { addDays, localDate } from '../../lib/time.js';
import { assertLocation, GENERATION_HORIZON_DAYS, getSession, isCoachOf, listSessions, occurrences } from '../schedule.service.js';
import { assignCoaches, forStaff } from './assignments.js';
import { toCalendar } from './calendar-feed.js';
import { acceptCover, cancelCover, declineCover, listCover, requestCover } from './cover.js';
import { candidates } from './issues.js';
import { asMyClasses, coachRoster } from './my-classes.js';

const OrgParams = z.object({ orgId: z.uuid() });
const SessionParams = OrgParams.extend({ sessionId: z.uuid() });
const CoverParams = OrgParams.extend({ coverId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

const FEED_DAYS_BACK = 30;

/** The later sessions that change along with their recurring class. */
const followingSessions = (tx: Tx, seriesId: string, after: Date) =>
  tx
    .select()
    .from(classSessions)
    .where(
      and(eq(classSessions.seriesId, seriesId), eq(classSessions.status, 'scheduled'), eq(classSessions.ownCoaches, false), gt(classSessions.startsAt, after)),
    );

const viewer = (ctx: OrgContext) => ({ userId: ctx.user.id, manager: ctx.permissions.has('schedule.manage') });

const coverView = async (tx: Tx, ctx: OrgContext, id: string) => {
  const [cover] = await listCover(tx, viewer(ctx), { id });
  if (!cover) throw notFound('Request for cover not found');
  return cover;
};

const assigningRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/class-sessions/:sessionId/coach-candidates',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Who could coach a class, and what speaks against each',
          description:
            'Those who are qualified and free come first. With `scope=following`, judged over this session and the later ones of its recurring class that do not have their own coaches.',
          params: SessionParams,
          querystring: z.object({ scope: api.AssignScope.default('this'), role: api.CoachRole.default('lead') }),
          response: { 200: z.array(api.CoachCandidate), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          const session = await getSession(tx, req.params.sessionId);
          if (!session) throw notFound('Class not found');
          const now = new Date();
          const following =
            req.query.scope === 'following' && session.seriesId ? await followingSessions(tx, session.seriesId, session.startsAt > now ? session.startsAt : now) : [];
          return candidates(tx, [session, ...following], req.query.role);
        });
      },
    );

    app.get(
      '/orgs/:orgId/class-series/:seriesId/coach-candidates',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Who could coach a recurring class, judged over its upcoming sessions',
          params: OrgParams.extend({ seriesId: z.uuid() }),
          response: { 200: z.array(api.CoachCandidate), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
        return db.withOrg(ctx.orgId, async (tx) => candidates(tx, await followingSessions(tx, req.params.seriesId, new Date())));
      },
    );

    app.post(
      '/orgs/:orgId/coach-candidates',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Who could coach a class that is about to be created',
          description: 'A recurring class is judged over its sessions of the next four weeks.',
          params: OrgParams,
          body: api.CheckCoachesBody,
          response: { 200: z.array(api.CoachCandidate), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
        const { locationId, classTypeId, durationMinutes, startsAt, series } = req.body;
        return db.withOrg(ctx.orgId, async (tx) => {
          const location = await assertLocation(tx, locationId);
          const now = new Date();
          let times: Array<{ startsAt: Date; endsAt: Date }>;
          if (series) {
            const today = localDate(now, location.timezone);
            const from = series.startsOn > today ? series.startsOn : today;
            const horizon = addDays(from, GENERATION_HORIZON_DAYS);
            const to = series.endsOn && series.endsOn < horizon ? series.endsOn : horizon;
            times = occurrences({ ...series, durationMinutes }, from, to, location.timezone).filter((t) => t.startsAt > now);
            if (!times.length) throw badRequest('This class would never take place. Check its days and dates');
          } else {
            const start = new Date(startsAt!);
            times = [{ startsAt: start, endsAt: new Date(start.getTime() + durationMinutes * 60_000) }];
          }
          return candidates(tx, times.map((t) => ({ ...t, locationId, classTypeId })));
        });
      },
    );

    app.put(
      '/orgs/:orgId/class-sessions/:sessionId/coaches',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Choose who coaches a class, or this and all following ones',
          description:
            'Refused with `coach_issues` (409), naming the problems, when someone new to the class is not qualified, away, busy or outside their hours; `allowIssues` assigns them anyway. Coaches hear about it by email.',
          params: SessionParams,
          body: api.AssignCoachesBody,
          response: { 200: api.AssignCoachesResult, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
        const now = new Date();
        return db.withOrg(ctx.orgId, async (tx) => {
          const result = await assignCoaches(tx, req.params.sessionId, req.body, { orgId: ctx.orgId, userId: ctx.user.id }, now);
          const session = (await getSession(tx, req.params.sessionId))!;
          return { session: (await forStaff(tx, [session], now, ctx.permissions))[0]!, ...result };
        });
      },
    );
  };

const coverRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      '/orgs/:orgId/class-sessions/:sessionId/cover',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Ask colleagues to cover a class',
          description:
            'Everyone who is qualified and free is told; the first to accept takes the class. If nobody is, or nobody accepts by `respondBy`, managers are told. The coach keeps the class until someone accepts.',
          params: SessionParams,
          body: api.RequestCoverBody,
          response: { 201: api.CoverRequest, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const userId = req.body.userId ?? ctx.user.id;
        if (userId !== ctx.user.id && !ctx.permissions.has('schedule.manage')) throw forbidden();
        const { requestId, note, respondBy } = req.body;
        const cover = await db.withOrg(ctx.orgId, async (tx) => {
          const id = await requestCover(
            tx,
            { sessionId: req.params.sessionId, userId, requestedBy: ctx.user.id, requestId, note, respondBy: respondBy ? new Date(respondBy) : undefined },
            new Date(),
          );
          return coverView(tx, ctx, id);
        });
        return reply.code(201).send(cover);
      },
    );

    app.get(
      '/orgs/:orgId/cover-requests',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Requests for cover, latest class first',
          description: 'All of them with `schedule.manage`; otherwise, or with `mine`, your own and those you were asked about.',
          params: OrgParams,
          querystring: z.object({ status: api.CoverStatus.optional(), mine: z.stringbool().default(false) }),
          response: { 200: z.array(api.CoverRequest), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => listCover(tx, viewer(ctx), req.query));
      },
    );

    const coverAction = (
      name: 'accept' | 'decline' | 'cancel',
      summary: string,
      act: (tx: Tx, coverId: string, by: { userId: string; manager: boolean }, now: Date) => Promise<void>,
    ) =>
      app.post(
        `/orgs/:orgId/cover-requests/:coverId/${name}`,
        { schema: { tags: ['coaches'], summary, params: CoverParams, response: { 200: api.CoverRequest, ...errors } } },
        async (req) => {
          const ctx = await auth.orgContext(req, req.params.orgId);
          return db.withOrg(ctx.orgId, async (tx) => {
            await act(tx, req.params.coverId, viewer(ctx), new Date());
            return coverView(tx, ctx, req.params.coverId);
          });
        },
      );
    coverAction('accept', 'Take the class. Refused with `cover_taken` (409) when someone else was first', (tx, id, by, now) => acceptCover(tx, id, by.userId, now));
    coverAction('decline', 'Say that I cannot take the class', (tx, id, by, now) => declineCover(tx, id, by.userId, now));
    coverAction('cancel', 'Stop looking for cover; the coach keeps the class', cancelCover);
  };

const myClassRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/coaching/classes',
      {
        schema: {
          tags: ['coaches'],
          summary: 'The classes I coach between two instants, earliest first',
          params: OrgParams,
          querystring: api.ListSessionsQuery,
          response: { 200: z.array(api.MyCoachingClass), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) =>
          asMyClasses(tx, await listSessions(tx, req.query, { scheduledOnly: false, coachUserId: ctx.user.id }), ctx.user.id),
        );
      },
    );

    app.get(
      '/orgs/:orgId/coaching/classes/:sessionId',
      {
        schema: {
          tags: ['coaches'],
          summary: 'A class I coach, with its roster',
          description: 'Marks people who have never been here before and those with required documents left to sign.',
          params: SessionParams,
          response: { 200: api.MyCoachingClassDetail, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          const session = await getSession(tx, req.params.sessionId);
          if (!session?.coaches.some((c) => c.userId === ctx.user.id)) throw notFound('You are not a coach of this class');
          const [mine] = await asMyClasses(tx, [session], ctx.user.id);
          return { ...mine!, roster: await coachRoster(tx, session) };
        });
      },
    );
  };

const calendarFeedRoutes =
  ({ db, auth, config }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/coaching/calendar-feed',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Whether I have a calendar address',
          description: '`createdAt` is null without one. The address itself is shown only when it is made.',
          params: OrgParams,
          response: { 200: api.CalendarFeed, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const [feed] = await db.withOrg(ctx.orgId, (tx) => tx.select().from(coachCalendarFeeds).where(eq(coachCalendarFeeds.userId, ctx.user.id)));
        return { createdAt: feed?.createdAt.toISOString() ?? null };
      },
    );

    app.post(
      '/orgs/:orgId/coaching/calendar-feed',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Make a secret calendar address; the one before it stops working',
          params: OrgParams,
          response: { 201: api.CalendarFeedIssued, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const { token, tokenHash } = newSessionToken();
        const createdAt = new Date();
        await db.withOrg(ctx.orgId, (tx) =>
          tx
            .insert(coachCalendarFeeds)
            .values({ orgId: ctx.orgId, userId: ctx.user.id, tokenHash, createdAt })
            .onConflictDoUpdate({ target: [coachCalendarFeeds.orgId, coachCalendarFeeds.userId], set: { tokenHash, createdAt } }),
        );
        return reply.code(201).send({ url: `${config.publicApiUrl}/v1/public/calendar/${token}.ics`, createdAt: createdAt.toISOString() });
      },
    );

    app.delete(
      '/orgs/:orgId/coaching/calendar-feed',
      { schema: { tags: ['coaches'], summary: 'Turn my calendar address off', params: OrgParams, response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        await db.withOrg(ctx.orgId, (tx) => tx.delete(coachCalendarFeeds).where(eq(coachCalendarFeeds.userId, ctx.user.id)));
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/public/calendar/:file',
      {
        // The address is a secret, and requests are logged with their address below this level.
        logLevel: 'warn',
        schema: {
          tags: ['public'],
          summary: "A coach's classes and appointments as an iCalendar feed",
          description: 'Names of classes and appointment types, times and places from a month ago on. Nothing about members.',
          params: z.object({ file: z.string().max(100) }),
          response: { 200: z.string().describe('text/calendar'), 404: api.ErrorResponse },
        },
      },
      async (req, reply) => {
        const token = req.params.file.replace(/\.ics$/, '');
        const [feed] = await db.system.select().from(coachCalendarFeeds).where(eq(coachCalendarFeeds.tokenHash, hashToken(token)));
        if (!feed) throw notFound('This calendar address does not exist or was turned off');
        const now = new Date();
        const calendar = await db.withOrg(feed.orgId, async (tx) => {
          const [org] = await tx.select({ name: orgs.name }).from(orgs);
          const since = new Date(now.getTime() - FEED_DAYS_BACK * 86_400_000);
          const rows = await tx
            .select({ session: classSessions, location: locations.name })
            .from(classSessions)
            .innerJoin(locations, eq(locations.id, classSessions.locationId))
            .where(and(eq(classSessions.status, 'scheduled'), isCoachOf(feed.userId), gt(classSessions.startsAt, since)))
            .orderBy(asc(classSessions.startsAt));
          const booked = await tx
            .select({ id: appointments.id, name: appointmentTypes.name, location: locations.name, startsAt: appointments.startsAt, endsAt: appointments.endsAt })
            .from(appointments)
            .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
            .innerJoin(locations, eq(locations.id, appointments.locationId))
            .where(and(eq(appointments.status, 'scheduled'), eq(appointments.coachUserId, feed.userId), gt(appointments.startsAt, since)))
            .orderBy(asc(appointments.startsAt));
          return toCalendar(
            org!.name,
            [
              ...rows.map(({ session: s, location }) => ({ id: s.id, name: s.name, location, startsAt: s.startsAt, endsAt: s.endsAt, assisting: s.coachUserId !== feed.userId })),
              ...booked.map((a) => ({ ...a, assisting: false })),
            ],
            now,
          );
        });
        return reply.type('text/calendar; charset=utf-8').header('cache-control', 'private, max-age=300').send(calendar);
      },
    );
  };

export const classCoachRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await app.register(assigningRoutes(deps));
    await app.register(coverRoutes(deps));
    await app.register(myClassRoutes(deps));
    await app.register(calendarFeedRoutes(deps));
  };
