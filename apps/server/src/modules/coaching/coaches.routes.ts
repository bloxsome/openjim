import { api, type Permission } from '@openjim/contracts';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { OrgContext } from '../../auth.js';
import { coachProfiles } from '../../db/schema.js';
import { forbidden } from '../../lib/errors.js';
import {
  clearDateHours,
  getCoach,
  hoursOf,
  listCoaches,
  saveCoach,
  saveDateHours,
  saveQualifications,
  saveWeeklyHours,
} from './coaches.js';
import { emit } from '../../events/outbox.js';
import { cancelTimeOff, decideTimeOff, getTimeOff, listTimeOff, requestTimeOff, toTimeOff } from './time-off.js';

const OrgParams = z.object({ orgId: z.uuid() });
const CoachParams = OrgParams.extend({ userId: z.uuid() });
const DateParams = CoachParams.extend({ locationId: z.uuid(), date: z.iso.date() });
const TimeOffParams = OrgParams.extend({ timeOffId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

/** Coaches look after their own hours and time off; for anyone else's it takes a permission. */
export function assertSelfOr(ctx: OrgContext, userId: string, ...permissions: Permission[]): void {
  if (ctx.user.id !== userId && !permissions.some((p) => ctx.permissions.has(p))) throw forbidden();
}

const profileRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/coaches',
      {
        schema: {
          tags: ['coaches'],
          summary: 'List coaches, including inactive ones',
          description: 'Pay rates and private notes are not part of a profile; see `/coaches/{userId}/private`.',
          params: OrgParams,
          response: { 200: z.array(api.Coach), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'member.read');
        return db.withOrg(ctx.orgId, (tx) => listCoaches(tx));
      },
    );

    app.put(
      '/orgs/:orgId/coaches/:userId',
      {
        schema: {
          tags: ['coaches'],
          summary: "Make a staff member a coach, or change a coach's profile",
          params: CoachParams,
          body: api.SaveCoachBody,
          response: { 200: api.Coach, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'coach.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await saveCoach(tx, ctx.orgId, req.params.userId, req.body);
          return getCoach(tx, req.params.userId);
        });
      },
    );

    app.put(
      '/orgs/:orgId/coaches/:userId/qualifications',
      {
        schema: {
          tags: ['coaches'],
          summary: "Replace a coach's qualifications",
          description: 'One that lapses before a class counts against assigning them to it.',
          params: CoachParams,
          body: api.SaveQualificationsBody,
          response: { 200: api.Coach, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'coach.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await getCoach(tx, req.params.userId);
          await saveQualifications(tx, ctx.orgId, req.params.userId, req.body);
          return getCoach(tx, req.params.userId);
        });
      },
    );

    app.get(
      '/orgs/:orgId/coaching/profile',
      { schema: { tags: ['coaches'], summary: 'My own coach profile', params: OrgParams, response: { 200: api.Coach, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => getCoach(tx, ctx.user.id));
      },
    );

    app.patch(
      '/orgs/:orgId/coaching/profile',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Change what members see of me',
          params: OrgParams,
          body: api.UpdateMyCoachProfileBody,
          response: { 200: api.Coach, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          await tx.update(coachProfiles).set({ ...req.body, bio: req.body.bio || null }).where(eq(coachProfiles.userId, ctx.user.id));
          const coach = await getCoach(tx, ctx.user.id);
          await emit(tx, ctx.orgId, 'coach.updated', { userId: ctx.user.id, active: coach.active });
          return coach;
        });
      },
    );

    app.get(
      '/my/orgs/:orgId/coaches',
      { schema: { tags: ['my'], summary: "The gym's coaches", params: OrgParams, response: { 200: z.array(api.PublicCoach), ...errors } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) =>
          tx
            .select({ userId: coachProfiles.userId, name: coachProfiles.name, photoUrl: coachProfiles.photoUrl, bio: coachProfiles.bio })
            .from(coachProfiles)
            .where(and(eq(coachProfiles.orgId, ctx.orgId), eq(coachProfiles.active, true)))
            .orderBy(asc(coachProfiles.name)),
        );
      },
    );
  };

const hoursRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/coaches/:userId/hours',
      {
        schema: {
          tags: ['coaches'],
          summary: 'When a coach is available: weekly hours and dates that differ',
          description: "Times are wall-clock times at each location. Own hours, or anyone's with `coach.manage` or `schedule.manage`.",
          params: CoachParams,
          response: { 200: api.CoachHours, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertSelfOr(ctx, req.params.userId, 'coach.manage', 'schedule.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await getCoach(tx, req.params.userId);
          return hoursOf(tx, req.params.userId);
        });
      },
    );

    app.put(
      '/orgs/:orgId/coaches/:userId/hours',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Replace the weekly hours',
          description:
            'A range stays within one day: hours past midnight end at 24:00 and go on from 00:00 the next day. Ranges that overlap or touch are joined.',
          params: CoachParams,
          body: api.SaveWeeklyHoursBody,
          response: { 200: api.CoachHours, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertSelfOr(ctx, req.params.userId, 'coach.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await getCoach(tx, req.params.userId);
          await saveWeeklyHours(tx, ctx.orgId, req.params.userId, req.body.weekly);
          return hoursOf(tx, req.params.userId);
        });
      },
    );

    app.put(
      '/orgs/:orgId/coaches/:userId/hours/:locationId/:date',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Set different hours for one date',
          description: 'Replaces the weekly hours at that location on that date. No ranges = not there that day.',
          params: DateParams,
          body: api.SaveDateHoursBody,
          response: { 200: api.CoachHours, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertSelfOr(ctx, req.params.userId, 'coach.manage');
        const { userId, locationId, date } = req.params;
        return db.withOrg(ctx.orgId, async (tx) => {
          await getCoach(tx, userId);
          await saveDateHours(tx, ctx.orgId, { userId, locationId, date }, req.body.ranges);
          return hoursOf(tx, userId);
        });
      },
    );

    app.delete(
      '/orgs/:orgId/coaches/:userId/hours/:locationId/:date',
      {
        schema: { tags: ['coaches'], summary: 'Go back to the weekly hours on a date', params: DateParams, response: { 200: api.CoachHours, ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        assertSelfOr(ctx, req.params.userId, 'coach.manage');
        const { userId, locationId, date } = req.params;
        return db.withOrg(ctx.orgId, async (tx) => {
          await clearDateHours(tx, userId, locationId, date);
          return hoursOf(tx, userId);
        });
      },
    );
  };

const timeOffRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/time-off',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Time off, latest first, with the classes each leaves without its coach',
          description: 'Everyone’s with `coach.manage`; otherwise only your own.',
          params: OrgParams,
          querystring: api.ListTimeOffQuery,
          response: { 200: z.array(api.TimeOff), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const all = ctx.permissions.has('coach.manage');
        const userId = all ? req.query.userId : ctx.user.id;
        if (req.query.userId && req.query.userId !== userId) throw forbidden();
        return db.withOrg(ctx.orgId, async (tx) => toTimeOff(tx, await listTimeOff(tx, { ...req.query, userId }), new Date()));
      },
    );

    app.post(
      '/orgs/:orgId/time-off',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Ask for time off',
          description: 'Counts once a manager approves it. With `userId`, a manager enters it for someone else and it is approved at once.',
          params: OrgParams,
          body: api.RequestTimeOffBody,
          response: { 201: api.TimeOff, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const userId = req.body.userId ?? ctx.user.id;
        assertSelfOr(ctx, userId, 'coach.manage');
        const now = new Date();
        const timeOff = await db.withOrg(ctx.orgId, async (tx) => {
          await getCoach(tx, userId);
          const id = await requestTimeOff(tx, ctx.orgId, req.body, { userId: ctx.user.id }, now);
          return (await toTimeOff(tx, [await getTimeOff(tx, id)], now))[0]!;
        });
        return reply.code(201).send(timeOff);
      },
    );

    app.post(
      '/orgs/:orgId/time-off/:timeOffId/decision',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Approve or decline time off',
          description: 'The answer lists the classes that now need someone else. The coach stays on them, flagged, until they are reassigned or covered.',
          params: TimeOffParams,
          body: api.DecideTimeOffBody,
          response: { 200: api.TimeOff, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'coach.manage');
        const now = new Date();
        return db.withOrg(ctx.orgId, async (tx) => {
          await decideTimeOff(tx, req.params.timeOffId, req.body, ctx.user.id, now);
          return (await toTimeOff(tx, [await getTimeOff(tx, req.params.timeOffId)], now))[0]!;
        });
      },
    );

    app.post(
      '/orgs/:orgId/time-off/:timeOffId/cancel',
      {
        schema: {
          tags: ['coaches'],
          summary: 'Withdraw time off, whether approved yet or not',
          params: TimeOffParams,
          response: { 200: api.TimeOff, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const now = new Date();
        return db.withOrg(ctx.orgId, async (tx) => {
          assertSelfOr(ctx, (await getTimeOff(tx, req.params.timeOffId)).userId, 'coach.manage');
          await cancelTimeOff(tx, req.params.timeOffId, now);
          return (await toTimeOff(tx, [await getTimeOff(tx, req.params.timeOffId)], now))[0]!;
        });
      },
    );
  };

export const coachRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await app.register(profileRoutes(deps));
    await app.register(hoursRoutes(deps));
    await app.register(timeOffRoutes(deps));
  };
