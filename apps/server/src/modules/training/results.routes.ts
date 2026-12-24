import { api } from '@openjim/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { movements, results } from '../../db/schema.js';
import { assertPerson } from '../attendance.service.js';
import { benchmarkHistory, movementHistory, personalRecords } from './records.service.js';
import {
  addLift,
  deleteLift,
  deleteResult,
  leaderboard,
  logResult,
  memberWorkouts,
  myTraining,
  readResults,
  resultHistory,
  updateMyTraining,
  updateResult,
} from './results.service.js';
import { inRange, staffWorkout, workoutOfSession } from './workouts.service.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const PartParams = OrgParams.extend({ partId: z.uuid() });
const ResultParams = OrgParams.extend({ resultId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

export const resultRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    // Members ----------------------------------------------------------------

    app.get(
      '/my/orgs/:orgId/training',
      { schema: { tags: ['my'], summary: 'My units, leaderboard choice and groups', params: OrgParams, response: { 200: api.MyTraining, ...errors } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => myTraining(tx, ctx.personId, new Date()));
      },
    );

    app.patch(
      '/my/orgs/:orgId/training',
      {
        schema: {
          tags: ['my'],
          summary: 'Change my units, leaderboard choice and groups',
          description: 'Being in a group means being listed when a leaderboard is filtered by it.',
          params: OrgParams,
          body: api.UpdateMyTrainingBody,
          response: { 200: api.MyTraining, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          await updateMyTraining(tx, ctx.orgId, ctx.personId, req.body);
          return myTraining(tx, ctx.personId, new Date());
        });
      },
    );

    app.get(
      '/my/orgs/:orgId/workouts',
      {
        schema: {
          tags: ['my'],
          summary: 'Published workouts with my results and working weights',
          description: 'Both days included, at most 62 days. A workout is missing until its publish time.',
          params: OrgParams,
          querystring: api.ListWorkoutsQuery,
          response: { 200: z.array(api.MyWorkout), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const filters = inRange(req.query);
        return db.withOrg(ctx.orgId, (tx) => memberWorkouts(tx, ctx.personId, new Date(), ...filters));
      },
    );

    app.get(
      '/my/orgs/:orgId/class-sessions/:sessionId/workout',
      {
        schema: {
          tags: ['my'],
          summary: 'The workout a class does, once published',
          params: OrgParams.extend({ sessionId: z.uuid() }),
          response: { 200: z.object({ workout: api.MyWorkout.nullable() }), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          const which = await workoutOfSession(tx, req.params.sessionId);
          const [workout] = which ? await memberWorkouts(tx, ctx.personId, new Date(), ...which) : [];
          return { workout: workout ?? null };
        });
      },
    );

    app.post(
      '/my/orgs/:orgId/workout-parts/:partId/results',
      {
        schema: {
          tags: ['my'],
          summary: 'Log my result',
          description: 'One result per part. Repeating a request id returns the result already logged. The answer names the records it made.',
          params: PartParams,
          body: api.LogResultBody,
          response: { 201: api.LoggedResult, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { orgId, personId } = ctx;
        const logged = await db.withOrg(orgId, (tx) =>
          logResult(tx, { orgId, personId, partId: req.params.partId, byUserId: ctx.user.id, body: req.body, now: new Date() }),
        );
        return reply.code(201).send(logged);
      },
    );

    app.patch(
      '/my/orgs/:orgId/results/:resultId',
      { schema: { tags: ['my'], summary: 'Change my result', params: ResultParams, body: api.UpdateResultBody, response: { 200: api.LoggedResult, ...errors } } },
      async (req) => {
        const { orgId, personId } = await auth.personContext(req, req.params.orgId);
        return db.withOrg(orgId, (tx) => updateResult(tx, { orgId, resultId: req.params.resultId, ownerId: personId, body: req.body, now: new Date() }));
      },
    );

    app.delete(
      '/my/orgs/:orgId/results/:resultId',
      { schema: { tags: ['my'], summary: 'Delete my result', params: ResultParams, response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const { orgId, personId } = await auth.personContext(req, req.params.orgId);
        await db.withOrg(orgId, (tx) => deleteResult(tx, orgId, req.params.resultId, personId));
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/my/orgs/:orgId/workout-parts/:partId/leaderboard',
      {
        schema: {
          tags: ['my'],
          summary: 'The leaderboard of a workout part',
          description: 'Leaves out private results and members who opted out. If that includes mine, it is returned separately as `hidden`.',
          params: PartParams,
          querystring: api.LeaderboardQuery,
          response: { 200: api.Leaderboard, ...errors },
        },
      },
      async (req) => {
        const { orgId, personId } = await auth.personContext(req, req.params.orgId);
        return db.withOrg(orgId, (tx) => leaderboard(tx, req.params.partId, req.query, { personId, now: new Date() }));
      },
    );

    app.get(
      '/my/orgs/:orgId/movements',
      { schema: { tags: ['my'], summary: 'Movements I can add a lift for', params: OrgParams, response: { 200: z.array(api.ProgramRef), ...errors } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) =>
          tx
            .select({ id: movements.id, name: movements.name })
            .from(movements)
            .where(and(eq(movements.active, true), eq(movements.measure, 'load')))
            .orderBy(asc(movements.name)),
        );
      },
    );

    app.post(
      '/my/orgs/:orgId/lifts',
      {
        schema: {
          tags: ['my'],
          summary: 'Add a lift done elsewhere',
          description: 'Counts towards my records. Repeating a request id returns the same lift.',
          params: OrgParams,
          body: api.AddLiftBody,
          response: { 201: api.AddedLift, ...errors },
        },
      },
      async (req, reply) => {
        const { orgId, personId } = await auth.personContext(req, req.params.orgId);
        return reply.code(201).send(await db.withOrg(orgId, (tx) => addLift(tx, orgId, personId, req.body, new Date())));
      },
    );

    app.delete(
      '/my/orgs/:orgId/lifts/:liftId',
      { schema: { tags: ['my'], summary: 'Delete a lift I added', params: OrgParams.extend({ liftId: z.uuid() }), response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const { orgId, personId } = await auth.personContext(req, req.params.orgId);
        await db.withOrg(orgId, (tx) => deleteLift(tx, orgId, personId, req.params.liftId));
        return reply.code(204).send(null);
      },
    );

    // Coaches ----------------------------------------------------------------

    app.get(
      '/orgs/:orgId/workouts/:workoutId/results',
      {
        schema: {
          tags: ['training'],
          summary: 'Every result of a workout, private ones included',
          params: OrgParams.extend({ workoutId: z.uuid() }),
          response: { 200: z.array(api.PersonResult), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'result.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          const workout = await staffWorkout(tx, req.params.workoutId, new Date());
          return workout.parts.length ? readResults(tx, inArray(results.partId, workout.parts.map((p) => p.id))) : [];
        });
      },
    );

    app.post(
      '/orgs/:orgId/workout-parts/:partId/results',
      {
        schema: {
          tags: ['training'],
          summary: 'Log a result for a member',
          params: PartParams,
          body: api.StaffLogResultBody,
          response: { 201: api.LoggedResult, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'result.manage');
        const { personId, ...body } = req.body;
        const logged = await db.withOrg(ctx.orgId, (tx) =>
          logResult(tx, { orgId: ctx.orgId, personId, partId: req.params.partId, byUserId: ctx.user.id, body, now: new Date() }),
        );
        return reply.code(201).send(logged);
      },
    );

    app.patch(
      '/orgs/:orgId/results/:resultId',
      { schema: { tags: ['training'], summary: 'Change a member’s result', params: ResultParams, body: api.UpdateResultBody, response: { 200: api.LoggedResult, ...errors } } },
      async (req) => {
        const { orgId } = await auth.orgContext(req, req.params.orgId, 'result.manage');
        return db.withOrg(orgId, (tx) => updateResult(tx, { orgId, resultId: req.params.resultId, body: req.body, now: new Date() }));
      },
    );

    app.delete(
      '/orgs/:orgId/results/:resultId',
      { schema: { tags: ['training'], summary: 'Delete a member’s result', params: ResultParams, response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const { orgId } = await auth.orgContext(req, req.params.orgId, 'result.manage');
        await db.withOrg(orgId, (tx) => deleteResult(tx, orgId, req.params.resultId));
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/orgs/:orgId/workout-parts/:partId/leaderboard',
      {
        schema: {
          tags: ['training'],
          summary: 'The leaderboard of a workout part, as shown in the gym',
          description: 'Leaves out private results and members who opted out, and shortens last names. The full results are under the workout.',
          params: PartParams,
          querystring: api.LeaderboardQuery,
          response: { 200: api.Leaderboard, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => leaderboard(tx, req.params.partId, req.query, null));
      },
    );

    // Records and history: a member's own, and the same for coaches ----------------

    const views = [
      {
        prefix: '/my/orgs/:orgId',
        tag: 'my',
        whose: 'my',
        params: OrgParams as unknown as typeof PersonParams,
        who: (req: FastifyRequest, params: { orgId: string }) => auth.personContext(req, params.orgId),
      },
      {
        prefix: '/orgs/:orgId/people/:personId',
        tag: 'training',
        whose: 'a member’s',
        params: PersonParams,
        who: async (req: FastifyRequest, params: { orgId: string; personId: string }) => {
          const { orgId } = await auth.orgContext(req, params.orgId, 'result.manage');
          await db.withOrg(orgId, (tx) => assertPerson(tx, params.personId));
          return { orgId, personId: params.personId };
        },
      },
    ];
    for (const { prefix, tag, whose, params, who } of views) {
      app.get(
        `${prefix}/results`,
        {
          schema: { tags: [tag], summary: `Everything in ${whose} log, newest first`, params, querystring: api.HistoryQuery, response: { 200: z.array(api.PersonResultHistory), ...errors } },
        },
        async (req) => {
          const { orgId, personId } = await who(req, req.params);
          return db.withOrg(orgId, (tx) => resultHistory(tx, personId, req.query));
        },
      );

      app.get(
        `${prefix}/records`,
        { schema: { tags: [tag], summary: `The best lifts and benchmark results in ${whose} log`, params, response: { 200: api.PersonalRecords, ...errors } } },
        async (req) => {
          const { orgId, personId } = await who(req, req.params);
          return db.withOrg(orgId, (tx) => personalRecords(tx, personId));
        },
      );

      app.get(
        `${prefix}/records/movements/:movementId`,
        {
          schema: { tags: [tag], summary: `Every set of a movement in ${whose} log`, params: params.extend({ movementId: z.uuid() }), response: { 200: api.MovementHistory, ...errors } },
        },
        async (req) => {
          const { orgId, personId } = await who(req, req.params);
          return db.withOrg(orgId, (tx) => movementHistory(tx, personId, req.params.movementId));
        },
      );

      app.get(
        `${prefix}/records/benchmarks/:benchmarkId`,
        {
          schema: { tags: [tag], summary: `Every attempt at a benchmark in ${whose} log`, params: params.extend({ benchmarkId: z.uuid() }), response: { 200: api.BenchmarkHistory, ...errors } },
        },
        async (req) => {
          const { orgId, personId } = await who(req, req.params);
          return db.withOrg(orgId, (tx) => benchmarkHistory(tx, personId, req.params.benchmarkId));
        },
      );
    }
  };
