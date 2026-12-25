import type { api } from '@openjim/contracts';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, notInArray, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database, Tx } from '../../db/client.js';
import {
  benchmarks,
  classSeries,
  classSessions,
  locations,
  movements,
  orgTrainingSettings,
  programs,
  results,
  scalingLevels,
  workoutPartLevels,
  workoutParts,
  workouts,
} from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { isForeignKeyViolation, isUniqueViolation } from '../../lib/pg.js';
import { addDays, daysBetween, localDate, zonedTimeToUtc } from '../../lib/time.js';

type WorkoutRow = typeof workouts.$inferSelect;
export type ProgramRow = typeof programs.$inferSelect;
type WorkoutPart = z.infer<typeof api.WorkoutPart>;
type PublicWorkout = z.infer<typeof api.PublicWorkout>;
type StaffWorkout = z.infer<typeof api.Workout>;
type SaveBody = z.infer<typeof api.SaveWorkoutBody>;
type PartInput = z.infer<typeof api.WorkoutPartInput>;

const MAX_RANGE_DAYS = 62;

/** "Thu, Dec 24", for messages about a calendar date. */
const dayName = (date: string) =>
  new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));

// Settings and time zones --------------------------------------------------------

export async function trainingSettings(tx: Tx) {
  const [settings] = await tx.select().from(orgTrainingSettings);
  if (!settings) throw new Error('This organization has no training settings');
  return settings;
}

/** The zone of the gym's first location, as messaging uses it. */
export async function gymTimezone(tx: Tx): Promise<string> {
  const [location] = await tx.select({ timezone: locations.timezone }).from(locations).orderBy(asc(locations.createdAt)).limit(1);
  return location?.timezone ?? 'UTC';
}

export async function programTimezones(tx: Tx): Promise<(program: Pick<ProgramRow, 'locationId'>) => string> {
  const rows = await tx.select({ id: locations.id, timezone: locations.timezone }).from(locations).orderBy(asc(locations.createdAt));
  const zones = new Map<string | null, string>(rows.map((l) => [l.id, l.timezone]));
  return ({ locationId }) => zones.get(locationId) ?? rows[0]?.timezone ?? 'UTC';
}

export async function getProgram(tx: Tx, programId: string): Promise<ProgramRow> {
  const [program] = await tx.select().from(programs).where(eq(programs.id, programId));
  if (!program) throw notFound('Program not found');
  return program;
}

function assertRange(from: string, to: string): void {
  if (to < from) throw badRequest('The last day must not be before the first');
  if (addDays(from, MAX_RANGE_DAYS) <= to) throw badRequest(`Ask for at most ${MAX_RANGE_DAYS} days at a time`);
}

// Reading ------------------------------------------------------------------------

/** What makes a workout visible to members. Every member-facing query goes through this. */
export const visibleAt = (now: Date): SQL => and(eq(workouts.status, 'published'), lte(workouts.publishAt, now))!;

async function readParts(tx: Tx, where: SQL): Promise<Array<{ workoutId: string; part: WorkoutPart }>> {
  const rows = await tx
    .select({ part: workoutParts, movement: movements.name, benchmark: benchmarks.name })
    .from(workoutParts)
    .leftJoin(movements, eq(movements.id, workoutParts.movementId))
    .leftJoin(benchmarks, eq(benchmarks.id, workoutParts.benchmarkId))
    .where(where)
    .orderBy(asc(workoutParts.position));
  if (rows.length === 0) return [];
  const levels = await tx
    .select({ partId: workoutPartLevels.partId, levelId: workoutPartLevels.levelId, name: scalingLevels.name, description: workoutPartLevels.description })
    .from(workoutPartLevels)
    .innerJoin(scalingLevels, eq(scalingLevels.id, workoutPartLevels.levelId))
    .where(inArray(workoutPartLevels.partId, rows.map((r) => r.part.id)))
    .orderBy(asc(scalingLevels.position));
  return rows.map(({ part, movement, benchmark }) => ({
    workoutId: part.workoutId,
    part: {
      id: part.id,
      kind: part.kind,
      title: part.title,
      description: part.description,
      scoring: part.scoring,
      timeCapSeconds: part.timeCapSeconds,
      repsPerRound: part.repsPerRound,
      prescription: part.prescription,
      movement: part.movementId ? { id: part.movementId, name: movement! } : null,
      benchmark: part.benchmarkId ? { id: part.benchmarkId, name: benchmark! } : null,
      levels: levels.filter((l) => l.partId === part.id).map(({ levelId, name, description }) => ({ levelId, name, description })),
    },
  }));
}

/** Workouts as members see them, oldest first. Does not read the coach notes. */
export async function visibleWorkouts(tx: Tx, now: Date, ...filters: SQL[]): Promise<PublicWorkout[]> {
  const rows = await tx
    .select({
      id: workouts.id,
      date: workouts.date,
      title: workouts.title,
      description: workouts.description,
      program: { id: programs.id, name: programs.name },
    })
    .from(workouts)
    .innerJoin(programs, eq(programs.id, workouts.programId))
    .where(and(visibleAt(now), ...filters))
    .orderBy(asc(workouts.date), asc(programs.createdAt), asc(programs.id));
  if (rows.length === 0) return [];
  const parts = await readParts(tx, inArray(workoutParts.workoutId, rows.map((r) => r.id)));
  return rows.map((row) => ({ ...row, parts: parts.filter((p) => p.workoutId === row.id).map((p) => p.part) }));
}

export function inRange(query: { from: string; to: string; programId?: string | undefined }): SQL[] {
  assertRange(query.from, query.to);
  return [gte(workouts.date, query.from), lte(workouts.date, query.to), ...(query.programId ? [eq(workouts.programId, query.programId)] : [])];
}

/** Workouts as staff see them: drafts and coach notes too. */
export async function staffWorkouts(tx: Tx, now: Date, ...filters: SQL[]): Promise<StaffWorkout[]> {
  const rows = await tx
    .select({
      workout: workouts,
      program: { id: programs.id, name: programs.name },
      // Written out: inside a subquery Drizzle would drop the outer table's name.
      resultCount: sql<number>`(select count(*)::int from results r join workout_parts p on p.id = r.part_id where p.workout_id = workouts.id)`,
    })
    .from(workouts)
    .innerJoin(programs, eq(programs.id, workouts.programId))
    .where(and(...filters))
    .orderBy(asc(workouts.date), asc(programs.createdAt), asc(programs.id));
  if (rows.length === 0) return [];
  const parts = await readParts(tx, inArray(workoutParts.workoutId, rows.map((r) => r.workout.id)));
  return rows.map(({ workout: w, program, resultCount }) => ({
    id: w.id,
    program,
    date: w.date,
    title: w.title,
    description: w.description,
    coachNotes: w.coachNotes,
    status: w.status,
    publishAt: w.publishAt?.toISOString() ?? null,
    visible: w.publishAt !== null && w.publishAt <= now,
    resultCount,
    updatedAt: w.updatedAt.toISOString(),
    parts: parts.filter((p) => p.workoutId === w.id).map((p) => p.part),
  }));
}

export async function staffWorkout(tx: Tx, workoutId: string, now: Date): Promise<StaffWorkout> {
  const [workout] = await staffWorkouts(tx, now, eq(workouts.id, workoutId));
  if (!workout) throw notFound('Workout not found');
  return workout;
}

/** Which workout a class does: its series' program on the date the class starts at its location. */
export async function workoutOfSession(tx: Tx, sessionId: string): Promise<SQL[] | null> {
  const [row] = await tx
    .select({ startsAt: classSessions.startsAt, timezone: locations.timezone, programId: classSeries.programId })
    .from(classSessions)
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .leftJoin(classSeries, eq(classSeries.id, classSessions.seriesId))
    .where(eq(classSessions.id, sessionId));
  if (!row) throw notFound('Class not found');
  if (!row.programId) return null;
  return [eq(workouts.programId, row.programId), eq(workouts.date, localDate(row.startsAt, row.timezone))];
}

/** Each benchmark with the part it was last programmed as. */
export async function listBenchmarks(tx: Tx): Promise<Array<z.infer<typeof api.Benchmark>>> {
  const rows = await tx.select().from(benchmarks).orderBy(asc(sql`lower(${benchmarks.name})`));
  const uses = await tx
    .select({ partId: workoutParts.id, benchmarkId: workoutParts.benchmarkId, date: workouts.date })
    .from(workoutParts)
    .innerJoin(workouts, eq(workouts.id, workoutParts.workoutId))
    .where(isNotNull(workoutParts.benchmarkId))
    .orderBy(desc(workouts.date), desc(workoutParts.id));
  const latest = new Map<string, (typeof uses)[number]>();
  for (const use of uses) if (!latest.has(use.benchmarkId!)) latest.set(use.benchmarkId!, use);
  const parts = latest.size ? await readParts(tx, inArray(workoutParts.id, [...latest.values()].map((u) => u.partId))) : [];
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    scoring: b.scoring,
    timesUsed: uses.filter((u) => u.benchmarkId === b.id).length,
    lastDate: latest.get(b.id)?.date ?? null,
    latest: parts.find((p) => p.part.id === latest.get(b.id)?.partId)?.part ?? null,
  }));
}

// Writing ------------------------------------------------------------------------

const eventOf = (w: Pick<WorkoutRow, 'id' | 'programId' | 'date' | 'title'>) => ({ workoutId: w.id, programId: w.programId, date: w.date, title: w.title });

async function checkParts(tx: Tx, parts: PartInput[]): Promise<void> {
  const known = async (table: typeof movements | typeof benchmarks | typeof scalingLevels, ids: string[], what: string) => {
    if (ids.length === 0) return;
    const rows = await tx.select({ id: table.id }).from(table).where(inArray(table.id, ids));
    if (rows.length !== new Set(ids).size) throw badRequest(`Unknown ${what}`);
  };
  await known(movements, parts.flatMap((p) => p.movementId ?? []), 'movement');
  await known(scalingLevels, parts.flatMap((p) => p.levels.map((l) => l.levelId)), 'scaling level');

  const benchmarkIds = parts.flatMap((p) => p.benchmarkId ?? []);
  await known(benchmarks, benchmarkIds, 'benchmark');
  const named = benchmarkIds.length ? await tx.select().from(benchmarks).where(inArray(benchmarks.id, benchmarkIds)) : [];

  for (const part of parts) {
    const at = `“${part.title}”`;
    const benchmark = named.find((b) => b.id === part.benchmarkId);
    if (benchmark && benchmark.scoring !== part.scoring) throw badRequest(`${at} must be scored like the benchmark ${benchmark.name}, or its results cannot be compared`);
    if (part.timeCapSeconds !== null && part.scoring !== 'time') throw badRequest(`${at} has a time cap but is not scored by time`);
    if (part.repsPerRound !== null && part.scoring !== 'rounds_reps') throw badRequest(`${at} has reps per round but is not scored by rounds and reps`);
    if (part.levels.length > 0 && part.scoring === 'none') throw badRequest(`${at} has no score, so it cannot have scaling levels`);
    if (new Set(part.levels.map((l) => l.levelId)).size !== part.levels.length) throw badRequest(`${at} lists a scaling level twice`);
    if (!part.movementId && part.prescription.some((s) => s.percent !== null)) throw badRequest(`Choose a movement for ${at}: its percentages are of that lift`);
  }
}

const partColumns = (part: PartInput, position: number) => ({
  position,
  kind: part.kind,
  title: part.title,
  description: part.description,
  scoring: part.scoring,
  timeCapSeconds: part.timeCapSeconds,
  repsPerRound: part.repsPerRound,
  movementId: part.movementId,
  benchmarkId: part.benchmarkId,
  prescription: part.prescription,
});

/** Results point at the part, its scoring and its levels, so the database refuses what would orphan them. */
async function keepingResults(change: PromiseLike<unknown>, refusal: string): Promise<void> {
  try {
    await change;
  } catch (err) {
    throw isForeignKeyViolation(err) ? conflict(refusal) : err;
  }
}

async function writeParts(tx: Tx, workout: WorkoutRow, parts: PartInput[]): Promise<void> {
  const current = await tx.select({ id: workoutParts.id, title: workoutParts.title }).from(workoutParts).where(eq(workoutParts.workoutId, workout.id));
  const kept = new Set(parts.flatMap((p) => p.id ?? []));
  if ([...kept].some((id) => !current.some((c) => c.id === id))) throw badRequest('Unknown workout part');

  for (const part of current) {
    if (!kept.has(part.id)) {
      await keepingResults(tx.delete(workoutParts).where(eq(workoutParts.id, part.id)), `Results have been logged for “${part.title}”, so it cannot be removed`);
    }
  }
  for (const [position, part] of parts.entries()) {
    let partId = part.id;
    if (partId) {
      await keepingResults(
        tx.update(workoutParts).set(partColumns(part, position)).where(eq(workoutParts.id, partId)),
        `Results have been logged for “${part.title}”, so its scoring cannot change`,
      );
      const levelIds = part.levels.map((l) => l.levelId);
      await keepingResults(
        tx.delete(workoutPartLevels).where(and(eq(workoutPartLevels.partId, partId), levelIds.length ? notInArray(workoutPartLevels.levelId, levelIds) : undefined)),
        `Results have been logged for “${part.title}” at a level you removed. Keep that level.`,
      );
    } else {
      const [created] = await tx
        .insert(workoutParts)
        .values({ orgId: workout.orgId, workoutId: workout.id, ...partColumns(part, position) })
        .returning({ id: workoutParts.id });
      partId = created!.id;
    }
    if (part.levels.length) {
      await tx
        .insert(workoutPartLevels)
        .values(part.levels.map(({ levelId, description }) => ({ orgId: workout.orgId, partId, levelId, description })))
        .onConflictDoUpdate({ target: [workoutPartLevels.partId, workoutPartLevels.levelId], set: { description: sql`excluded.description` } });
    }
  }
}

const taken = (program: string, date: string) => conflict(`${program} already has a workout on ${dayName(date)}`);

export async function createWorkout(tx: Tx, orgId: string, body: SaveBody): Promise<string> {
  const program = await getProgram(tx, body.programId);
  if (!program.active) throw badRequest(`${program.name} is no longer in use`);
  await checkParts(tx, body.parts);
  const { parts, ...fields } = body;
  const [workout] = await tx.insert(workouts).values({ orgId, ...fields }).onConflictDoNothing().returning();
  if (!workout) throw taken(program.name, body.date);
  await writeParts(tx, workout, parts);
  await emit(tx, orgId, 'workout.created', eventOf(workout));
  return workout.id;
}

/** Lock a workout, so that publishing, moving and editing it take turns. */
async function lockWorkout(tx: Tx, workoutId: string): Promise<WorkoutRow> {
  const [workout] = await tx.select().from(workouts).where(eq(workouts.id, workoutId)).for('update');
  if (!workout) throw notFound('Workout not found');
  return workout;
}

async function hasResults(tx: Tx, workoutId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: results.id })
    .from(results)
    .innerJoin(workoutParts, eq(workoutParts.id, results.partId))
    .where(eq(workoutParts.workoutId, workoutId))
    .limit(1);
  return row !== undefined;
}

export async function updateWorkout(tx: Tx, workoutId: string, { updatedAt, ...body }: z.infer<typeof api.UpdateWorkoutBody>): Promise<void> {
  const current = await lockWorkout(tx, workoutId);
  if (updatedAt && Date.parse(updatedAt) !== current.updatedAt.getTime()) {
    throw conflict('Someone else has changed this workout since you opened it. Copy what you want to keep, then open it again and add your changes.');
  }
  const program = await getProgram(tx, body.programId);
  await checkParts(tx, body.parts);
  const moved = body.date !== current.date || body.programId !== current.programId;
  if (moved && (await hasResults(tx, workoutId))) throw conflict('Results have been logged for this workout, so it cannot move. Copy it instead.');

  const { parts, ...fields } = body;
  // A moved workout follows the publish time of where it now is.
  const publishAt = moved && current.status === 'published' ? await publishTime(tx, program, body.date) : current.publishAt;
  try {
    await tx.update(workouts).set({ ...fields, publishAt, updatedAt: new Date() }).where(eq(workouts.id, workoutId));
  } catch (err) {
    throw isUniqueViolation(err) ? taken(program.name, body.date) : err;
  }
  await writeParts(tx, current, parts);
  await emit(tx, current.orgId, 'workout.updated', eventOf({ ...current, ...fields }));
}

export async function deleteWorkout(tx: Tx, workoutId: string): Promise<void> {
  const workout = await lockWorkout(tx, workoutId);
  try {
    await tx.delete(workouts).where(eq(workouts.id, workoutId));
  } catch (err) {
    throw isForeignKeyViolation(err) ? conflict('Results have been logged for this workout, so it cannot be deleted') : err;
  }
  await emit(tx, workout.orgId, 'workout.deleted', eventOf(workout));
}

// Publishing ---------------------------------------------------------------------

async function publishTime(tx: Tx, program: ProgramRow, date: string): Promise<Date> {
  const timezoneOf = await programTimezones(tx);
  return zonedTimeToUtc(addDays(date, -program.publishDaysBefore), program.publishTime, timezoneOf(program));
}

/** Announce a workout that members can now see. Once: a second caller finds announced_at set. */
async function announce(tx: Tx, orgId: string, now: Date, ids: string[]): Promise<number> {
  const announced = await tx
    .update(workouts)
    .set({ announcedAt: now })
    .where(and(inArray(workouts.id, ids), visibleAt(now), isNull(workouts.announcedAt)))
    .returning();
  for (const workout of announced) await emit(tx, orgId, 'workout.published', eventOf(workout));
  return announced.length;
}

export async function publishWorkouts(tx: Tx, orgId: string, body: z.infer<typeof api.PublishWorkoutsBody>, now: Date): Promise<void> {
  const ids = [...new Set(body.workoutIds)].sort();
  for (const id of ids) {
    const workout = await lockWorkout(tx, id);
    const publishAt =
      body.at === 'now' ? now : body.at ? new Date(body.at) : await publishTime(tx, await getProgram(tx, workout.programId), workout.date);
    if (publishAt > now && (await hasResults(tx, id))) throw conflict('Results have been logged for this workout, so it cannot be hidden again');
    await tx.update(workouts).set({ status: 'published', publishAt, updatedAt: now }).where(eq(workouts.id, id));
  }
  await announce(tx, orgId, now, ids);
}

export async function unpublishWorkout(tx: Tx, workoutId: string): Promise<void> {
  await lockWorkout(tx, workoutId);
  if (await hasResults(tx, workoutId)) throw conflict('Results have been logged for this workout, so it cannot be hidden again');
  await tx.update(workouts).set({ status: 'draft', publishAt: null, updatedAt: new Date() }).where(eq(workouts.id, workoutId));
}

/** Send workout.published for workouts whose time has come. Members could already see them. */
export async function announceDue(db: Database, now: Date, onError: (err: unknown, orgId: string) => void): Promise<number> {
  const due = await db.system
    .select({ id: workouts.id, orgId: workouts.orgId })
    .from(workouts)
    .where(and(visibleAt(now), isNull(workouts.announcedAt)));
  let sent = 0;
  for (const orgId of new Set(due.map((w) => w.orgId))) {
    try {
      const ids = due.filter((w) => w.orgId === orgId).map((w) => w.id);
      sent += await db.withOrg(orgId, (tx) => announce(tx, orgId, now, ids));
    } catch (err) {
      onError(err, orgId);
    }
  }
  return sent;
}

// Copying ------------------------------------------------------------------------

/** Copies are drafts. A date that already has a workout keeps it, so repeating a copy adds nothing. */
export async function copyWorkouts(
  tx: Tx,
  orgId: string,
  body: z.infer<typeof api.CopyWorkoutsBody>,
): Promise<{ createdIds: string[]; skippedDates: string[] }> {
  assertRange(body.from, body.to);
  const target = await getProgram(tx, body.toProgramId);
  if (!target.active) throw badRequest(`${target.name} is no longer in use`);
  await getProgram(tx, body.fromProgramId);
  const sources = await tx
    .select()
    .from(workouts)
    .where(and(eq(workouts.programId, body.fromProgramId), gte(workouts.date, body.from), lte(workouts.date, body.to)))
    .orderBy(asc(workouts.date));
  if (sources.length === 0) throw badRequest('There is nothing to copy on those days');
  const parts = await readParts(tx, inArray(workoutParts.workoutId, sources.map((w) => w.id)));
  const active = new Set((await tx.select({ id: scalingLevels.id }).from(scalingLevels).where(eq(scalingLevels.active, true))).map((l) => l.id));

  const createdIds: string[] = [];
  const skippedDates = new Set<string>();
  for (const toDate of new Set(body.toDates)) {
    for (const source of sources) {
      const date = addDays(toDate, daysBetween(body.from, source.date));
      const [copy] = await tx
        .insert(workouts)
        .values({ orgId, programId: target.id, date, title: source.title, description: source.description, coachNotes: source.coachNotes })
        .onConflictDoNothing()
        .returning();
      if (!copy) {
        skippedDates.add(date);
        continue;
      }
      await writeParts(
        tx,
        copy,
        parts
          .filter((p) => p.workoutId === source.id)
          .map(({ part: { id: _, movement, benchmark, levels, ...part } }) => ({
            ...part,
            movementId: movement?.id ?? null,
            benchmarkId: benchmark?.id ?? null,
            levels: levels.filter((l) => active.has(l.levelId)).map(({ levelId, description }) => ({ levelId, description })),
          })),
      );
      await emit(tx, orgId, 'workout.created', eventOf(copy));
      createdIds.push(copy.id);
    }
  }
  return { createdIds, skippedDates: [...skippedDates].sort() };
}
