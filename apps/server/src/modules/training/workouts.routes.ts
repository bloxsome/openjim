import { api } from '@openjim/contracts';
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { benchmarks, divisions, movements, orgTrainingSettings, programs, scalingLevels, workouts } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { localDate } from '../../lib/time.js';
import { assertLocation } from '../schedule.service.js';
import {
  copyWorkouts,
  createWorkout,
  deleteWorkout,
  getProgram,
  inRange,
  listBenchmarks,
  programTimezones,
  publishWorkouts,
  staffWorkout,
  staffWorkouts,
  trainingSettings,
  unpublishWorkout,
  updateWorkout,
  visibleWorkouts,
  workoutOfSession,
  type ProgramRow,
} from './workouts.service.js';

const OrgParams = z.object({ orgId: z.uuid() });
const WorkoutParams = OrgParams.extend({ workoutId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

const toMovement = (m: typeof movements.$inferSelect) => ({
  id: m.id,
  name: m.name,
  category: m.category,
  measure: m.measure,
  description: m.description,
  active: m.active,
});

const toProgram = (p: ProgramRow, timezone: string) => ({
  id: p.id,
  name: p.name,
  description: p.description,
  locationId: p.locationId,
  timezone,
  publishDaysBefore: p.publishDaysBefore,
  publishTime: p.publishTime,
  active: p.active,
});

async function readSettings(tx: Tx) {
  const { loadUnit, showOnLeaderboards, levelsFirst } = await trainingSettings(tx);
  const levels = await tx
    .select({ id: scalingLevels.id, name: scalingLevels.name })
    .from(scalingLevels)
    .where(eq(scalingLevels.active, true))
    .orderBy(asc(scalingLevels.position));
  const allDivisions = await tx.select({ id: divisions.id, name: divisions.name }).from(divisions).orderBy(asc(divisions.position));
  return { loadUnit, showOnLeaderboards, levelsFirst, levels, divisions: allDivisions };
}

type NamedList = NonNullable<z.infer<typeof api.UpdateTrainingSettingsBody>['levels']>;

/** Write a whole ordered list: rename and move the ones with an id, add the ones without. Returns the ids now in it. */
async function saveList(tx: Tx, table: typeof scalingLevels | typeof divisions, orgId: string, items: NamedList): Promise<string[]> {
  const ids: string[] = [];
  for (const [position, { id, name }] of items.entries()) {
    const [row] = id
      ? await tx.update(table).set({ name, position }).where(eq(table.id, id)).returning({ id: table.id })
      : await tx.insert(table).values({ orgId, name, position }).returning({ id: table.id });
    if (!row) throw badRequest(`“${name}” no longer exists. Reload and try again.`);
    ids.push(row.id);
  }
  return ids;
}

const nameTaken = (what: string) => (err: unknown) => {
  throw isUniqueViolation(err) ? conflict(`There is already a ${what} with this name`) : err;
};

export const workoutRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    // Settings ---------------------------------------------------------------

    app.get(
      '/orgs/:orgId/training-settings',
      { schema: { tags: ['training'], summary: 'Units, scaling levels, divisions and leaderboard rules', params: OrgParams, response: { 200: api.TrainingSettings, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, readSettings);
      },
    );

    app.patch(
      '/orgs/:orgId/training-settings',
      {
        schema: {
          tags: ['training'],
          summary: 'Change training settings',
          description: 'Levels and divisions are sent as whole lists in order. Deleting a division also removes members from it.',
          params: OrgParams,
          body: api.UpdateTrainingSettingsBody,
          response: { 200: api.TrainingSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        const { levels, divisions: wanted, ...settings } = req.body;
        return db.withOrg(ctx.orgId, async (tx) => {
          // Also makes two people saving the lists at once take turns.
          await tx.update(orgTrainingSettings).set({ ...settings, updatedAt: new Date() });
          if (levels) {
            const ids = await saveList(tx, scalingLevels, ctx.orgId, levels);
            await tx.update(scalingLevels).set({ active: true }).where(inArray(scalingLevels.id, ids));
            // Retired levels stay on old results, ranked behind the ones in use.
            await tx
              .update(scalingLevels)
              .set({ active: false, position: sql`${levels.length} + ${scalingLevels.position}` })
              .where(and(notInArray(scalingLevels.id, ids), eq(scalingLevels.active, true)));
          }
          if (wanted) {
            const ids = await saveList(tx, divisions, ctx.orgId, wanted);
            await tx.delete(divisions).where(ids.length ? notInArray(divisions.id, ids) : undefined);
          }
          return readSettings(tx);
        });
      },
    );

    // Movements --------------------------------------------------------------

    app.get(
      '/orgs/:orgId/movements',
      { schema: { tags: ['training'], summary: 'List movements, retired ones included', params: OrgParams, response: { 200: z.array(api.Movement), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) => tx.select().from(movements).orderBy(asc(sql`lower(${movements.name})`)));
        return rows.map(toMovement);
      },
    );

    app.post(
      '/orgs/:orgId/movements',
      { schema: { tags: ['training'], summary: 'Add a movement', params: OrgParams, body: api.CreateMovementBody, response: { 201: api.Movement, ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        const [row] = await db
          .withOrg(ctx.orgId, (tx) => tx.insert(movements).values({ orgId: ctx.orgId, ...req.body }).returning())
          .catch(nameTaken('movement'));
        return reply.code(201).send(toMovement(row!));
      },
    );

    app.patch(
      '/orgs/:orgId/movements/:movementId',
      {
        schema: {
          tags: ['training'],
          summary: 'Change or retire a movement',
          description: 'A retired movement cannot be picked for new workouts. Records for it stay.',
          params: OrgParams.extend({ movementId: z.uuid() }),
          body: api.UpdateMovementBody,
          response: { 200: api.Movement, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        const row = await db
          .withOrg(ctx.orgId, async (tx) => {
            const [current] = await tx.select().from(movements).where(eq(movements.id, req.params.movementId)).for('update');
            if (!current) throw notFound('Movement not found');
            const [row] = await tx.update(movements).set({ ...req.body, name: req.body.name ?? current.name }).where(eq(movements.id, current.id)).returning();
            return row!;
          })
          .catch(nameTaken('movement'));
        return toMovement(row);
      },
    );

    // Programs ---------------------------------------------------------------

    app.get(
      '/orgs/:orgId/programs',
      { schema: { tags: ['training'], summary: 'List programs', params: OrgParams, response: { 200: z.array(api.Program), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          const timezoneOf = await programTimezones(tx);
          const rows = await tx.select().from(programs).orderBy(asc(programs.createdAt), asc(programs.id));
          return rows.map((p) => toProgram(p, timezoneOf(p)));
        });
      },
    );

    app.post(
      '/orgs/:orgId/programs',
      { schema: { tags: ['training'], summary: 'Add a program', params: OrgParams, body: api.CreateProgramBody, response: { 201: api.Program, ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        const program = await db.withOrg(ctx.orgId, async (tx) => {
          if (req.body.locationId) await assertLocation(tx, req.body.locationId);
          const [row] = await tx.insert(programs).values({ orgId: ctx.orgId, ...req.body }).returning();
          await emit(tx, ctx.orgId, 'program.created', { programId: row!.id, name: row!.name });
          return toProgram(row!, (await programTimezones(tx))(row!));
        });
        return reply.code(201).send(program);
      },
    );

    app.patch(
      '/orgs/:orgId/programs/:programId',
      {
        schema: {
          tags: ['training'],
          summary: 'Change or retire a program',
          description: 'A new publish time applies to workouts published from then on. A retired program takes no new workouts; members still see its past ones.',
          params: OrgParams.extend({ programId: z.uuid() }),
          body: api.UpdateProgramBody,
          response: { 200: api.Program, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          const current = await getProgram(tx, req.params.programId);
          if (req.body.locationId) await assertLocation(tx, req.body.locationId);
          const [row] = await tx.update(programs).set({ ...req.body, name: req.body.name ?? current.name }).where(eq(programs.id, current.id)).returning();
          await emit(tx, ctx.orgId, 'program.updated', { programId: row!.id, name: row!.name });
          return toProgram(row!, (await programTimezones(tx))(row!));
        });
      },
    );

    // Benchmarks -------------------------------------------------------------

    app.get(
      '/orgs/:orgId/benchmarks',
      { schema: { tags: ['training'], summary: 'List benchmarks with the part each was last programmed as', params: OrgParams, response: { 200: z.array(api.Benchmark), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, listBenchmarks);
      },
    );

    app.post(
      '/orgs/:orgId/benchmarks',
      { schema: { tags: ['training'], summary: 'Name a benchmark', params: OrgParams, body: api.CreateBenchmarkBody, response: { 201: api.Benchmark, ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        const [row] = await db
          .withOrg(ctx.orgId, (tx) => tx.insert(benchmarks).values({ orgId: ctx.orgId, ...req.body }).returning())
          .catch(nameTaken('benchmark'));
        return reply.code(201).send({ id: row!.id, name: row!.name, scoring: row!.scoring, timesUsed: 0, lastDate: null, latest: null });
      },
    );

    app.patch(
      '/orgs/:orgId/benchmarks/:benchmarkId',
      {
        schema: {
          tags: ['training'],
          summary: 'Rename a benchmark',
          params: OrgParams.extend({ benchmarkId: z.uuid() }),
          body: api.UpdateBenchmarkBody,
          response: { 200: api.Benchmark, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        return db
          .withOrg(ctx.orgId, async (tx) => {
            await tx.update(benchmarks).set({ name: req.body.name }).where(eq(benchmarks.id, req.params.benchmarkId));
            const benchmark = (await listBenchmarks(tx)).find((b) => b.id === req.params.benchmarkId);
            if (!benchmark) throw notFound('Benchmark not found');
            return benchmark;
          })
          .catch(nameTaken('benchmark'));
      },
    );

    // Workouts ---------------------------------------------------------------

    app.get(
      '/orgs/:orgId/workouts',
      {
        schema: {
          tags: ['training'],
          summary: 'The programming calendar',
          description: 'Drafts and coach notes included, both days included, at most 62 days.',
          params: OrgParams,
          querystring: api.ListWorkoutsQuery,
          response: { 200: z.array(api.Workout), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const filters = inRange(req.query);
        return db.withOrg(ctx.orgId, (tx) => staffWorkouts(tx, new Date(), ...filters));
      },
    );

    app.post(
      '/orgs/:orgId/workouts',
      {
        schema: {
          tags: ['training'],
          summary: 'Add a workout as a draft',
          description: 'A program has one workout per date.',
          params: OrgParams,
          body: api.SaveWorkoutBody,
          response: { 201: api.Workout, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        const workout = await db.withOrg(ctx.orgId, async (tx) => staffWorkout(tx, await createWorkout(tx, ctx.orgId, req.body), new Date()));
        return reply.code(201).send(workout);
      },
    );

    app.get(
      '/orgs/:orgId/workouts/:workoutId',
      { schema: { tags: ['training'], summary: 'Get a workout', params: WorkoutParams, response: { 200: api.Workout, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => staffWorkout(tx, req.params.workoutId, new Date()));
      },
    );

    app.put(
      '/orgs/:orgId/workouts/:workoutId',
      {
        schema: {
          tags: ['training'],
          summary: 'Save a workout',
          description:
            'Replaces its text and parts, in order; parts sent with their id keep their results. Moving a published workout to another date or program gives it the publish time that applies there. With `updatedAt`, refused (409) if someone else has saved it since.',
          params: WorkoutParams,
          body: api.UpdateWorkoutBody,
          response: { 200: api.Workout, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await updateWorkout(tx, req.params.workoutId, req.body);
          return staffWorkout(tx, req.params.workoutId, new Date());
        });
      },
    );

    app.delete(
      '/orgs/:orgId/workouts/:workoutId',
      { schema: { tags: ['training'], summary: 'Delete a workout nobody has logged a result for', params: WorkoutParams, response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        await db.withOrg(ctx.orgId, (tx) => deleteWorkout(tx, req.params.workoutId));
        return reply.code(204).send(null);
      },
    );

    app.post(
      '/orgs/:orgId/workouts/publish',
      {
        schema: {
          tags: ['training'],
          summary: 'Publish workouts, now or at a set time',
          description: 'Without a time, each becomes visible at its program’s publish time, for example 20:00 the evening before. Members cannot read a workout before then.',
          params: OrgParams,
          body: api.PublishWorkoutsBody,
          response: { 200: z.array(api.Workout), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        const now = new Date();
        return db.withOrg(ctx.orgId, async (tx) => {
          await publishWorkouts(tx, ctx.orgId, req.body, now);
          return staffWorkouts(tx, now, inArray(workouts.id, req.body.workoutIds));
        });
      },
    );

    app.post(
      '/orgs/:orgId/workouts/:workoutId/unpublish',
      { schema: { tags: ['training'], summary: 'Turn a published workout back into a draft', params: WorkoutParams, response: { 200: api.Workout, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await unpublishWorkout(tx, req.params.workoutId);
          return staffWorkout(tx, req.params.workoutId, new Date());
        });
      },
    );

    app.post(
      '/orgs/:orgId/workouts/copy',
      {
        schema: {
          tags: ['training'],
          summary: 'Copy a day or a range of days to other dates or another program',
          description: 'Copies are drafts. Dates that already have a workout are skipped and listed, so repeating the request adds nothing.',
          params: OrgParams,
          body: api.CopyWorkoutsBody,
          response: { 200: api.CopyWorkoutsResult, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'workout.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          const { createdIds, skippedDates } = await copyWorkouts(tx, ctx.orgId, req.body);
          return { created: createdIds.length ? await staffWorkouts(tx, new Date(), inArray(workouts.id, createdIds)) : [], skippedDates };
        });
      },
    );

    // Where staff meet it ------------------------------------------------------

    app.get(
      '/orgs/:orgId/class-sessions/:sessionId/workout',
      {
        schema: {
          tags: ['training'],
          summary: 'The workout a class does',
          description: 'That of its recurring class’s program on its date; null when there is none.',
          params: OrgParams.extend({ sessionId: z.uuid() }),
          response: { 200: z.object({ workout: api.Workout.nullable() }), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          const which = await workoutOfSession(tx, req.params.sessionId);
          const [workout] = which ? await staffWorkouts(tx, new Date(), ...which) : [];
          return { workout: workout ?? null };
        });
      },
    );

    app.get(
      '/orgs/:orgId/workout-display',
      {
        schema: {
          tags: ['training'],
          summary: 'Today’s workout for a screen in the gym',
          description: 'What members can see now: no drafts and no coach notes, as anyone in the room can read it.',
          params: OrgParams,
          querystring: z.object({ programId: z.uuid() }),
          response: { 200: z.object({ today: z.string(), workout: api.PublicWorkout.nullable() }), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const now = new Date();
        return db.withOrg(ctx.orgId, async (tx) => {
          const program = await getProgram(tx, req.query.programId);
          const today = localDate(now, (await programTimezones(tx))(program));
          const [workout] = await visibleWorkouts(tx, now, eq(workouts.programId, program.id), eq(workouts.date, today));
          return { today, workout: workout ?? null };
        });
      },
    );
  };
