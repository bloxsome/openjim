import type { api } from '@openjim/contracts';
import { compareResults, formatDuration, liftRecords, oneRepMax, rankResults, roundToPlates, type Score } from '@openjim/training';
import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import {
  checkins,
  classSeries,
  classSessions,
  divisions,
  locations,
  manualLifts,
  movements,
  people,
  personDivisions,
  programs,
  reservations,
  resultSets,
  results,
  scalingLevels,
  trainingPreferences,
  workoutPartLevels,
  workoutParts,
  workouts,
} from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { alreadySent, badRequest, conflict, forbidden, HttpError, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { localDate } from '../../lib/time.js';
import { liftsOf, recordsOfResult, recordsOfSets, setsOf, type RecordMade } from './records.service.js';
import { scoreColumns, toScore } from './scores.js';
import { gymTimezone, programTimezones, trainingSettings, visibleAt, visibleWorkouts } from './workouts.service.js';

type ResultRow = typeof results.$inferSelect;
type ApiResult = z.infer<typeof api.Result>;
type LogBody = z.infer<typeof api.LogResultBody>;

// Reading ------------------------------------------------------------------------

export async function readResults(tx: Tx, where: SQL): Promise<Array<ApiResult & { person: { id: string; firstName: string; lastName: string } }>> {
  const rows = await tx
    .select({ result: results, level: { id: scalingLevels.id, name: scalingLevels.name }, person: { id: people.id, firstName: people.firstName, lastName: people.lastName } })
    .from(results)
    .innerJoin(people, eq(people.id, results.personId))
    .leftJoin(scalingLevels, eq(scalingLevels.id, results.levelId))
    .where(where)
    .orderBy(asc(people.firstName), asc(people.lastName), asc(results.createdAt));
  const sets = await setsOf(tx, rows.map((r) => r.result.id));
  return rows.map(({ result: r, level, person }) => ({
    id: r.id,
    partId: r.partId,
    personId: r.personId,
    score: toScore(r, sets.get(r.id)),
    level,
    sessionId: r.sessionId,
    note: r.note,
    private: r.private,
    updatedAt: r.updatedAt.toISOString(),
    person,
  }));
}

/** Workouts as one member sees them: with their results, and percentages turned into weights from their own records. */
export async function memberWorkouts(tx: Tx, personId: string, now: Date, ...filters: SQL[]): Promise<Array<z.infer<typeof api.MyWorkout>>> {
  const found = await visibleWorkouts(tx, now, ...filters);
  const parts = found.flatMap((w) => w.parts);
  if (parts.length === 0) return found.map((w) => ({ ...w, parts: [] }));
  const mine = await readResults(tx, and(eq(results.personId, personId), inArray(results.partId, parts.map((p) => p.id)))!);
  const wantsLoads = (p: (typeof parts)[number]) => p.movement !== null && p.prescription.some((s) => s.percent !== null);
  const lifts = await liftsOf(tx, personId, [...new Set(parts.filter(wantsLoads).map((p) => p.movement!.id))]);
  const { loadUnit: unit } = await memberSettings(tx, personId);
  return found.map((w) => ({
    ...w,
    parts: w.parts.map((part) => {
      const max = wantsLoads(part) ? oneRepMax(lifts.filter((l) => l.movement.id === part.movement!.id)) : null;
      return {
        ...part,
        percentOf: max,
        workingLoads: part.prescription.map((s) => (max && s.percent !== null ? { grams: roundToPlates((max.grams * s.percent) / 100, unit), unit } : null)),
        myResult: mine.find((r) => r.partId === part.id) ?? null,
      };
    }),
  }));
}

export async function resultHistory(tx: Tx, personId: string, { limit, offset }: { limit: number; offset: number }) {
  const page = await tx
    .select({ id: results.id, date: workouts.date, workoutTitle: workouts.title, partTitle: workoutParts.title, programName: programs.name })
    .from(results)
    .innerJoin(workoutParts, eq(workoutParts.id, results.partId))
    .innerJoin(workouts, eq(workouts.id, workoutParts.workoutId))
    .innerJoin(programs, eq(programs.id, workouts.programId))
    .where(eq(results.personId, personId))
    .orderBy(desc(workouts.date), desc(results.createdAt), desc(results.id))
    .limit(limit)
    .offset(offset);
  const found = page.length ? await readResults(tx, inArray(results.id, page.map((r) => r.id))) : [];
  return page.map(({ id, ...where }) => ({ ...where, result: found.find((r) => r.id === id)! }));
}

// Preferences --------------------------------------------------------------------

export async function memberSettings(tx: Tx, personId: string) {
  const gym = await trainingSettings(tx);
  const [own] = await tx.select().from(trainingPreferences).where(eq(trainingPreferences.personId, personId));
  return { loadUnit: own?.loadUnit ?? gym.loadUnit, showOnLeaderboards: own?.showOnLeaderboards ?? gym.showOnLeaderboards };
}

export async function myTraining(tx: Tx, personId: string, now: Date): Promise<z.infer<typeof api.MyTraining>> {
  const settings = await memberSettings(tx, personId);
  const active = await tx
    .select({ id: programs.id, name: programs.name })
    .from(programs)
    .where(eq(programs.active, true))
    .orderBy(asc(programs.createdAt), asc(programs.id));
  const all = await tx
    .select({ id: divisions.id, name: divisions.name, personId: personDivisions.personId })
    .from(divisions)
    .leftJoin(personDivisions, and(eq(personDivisions.divisionId, divisions.id), eq(personDivisions.personId, personId)))
    .orderBy(asc(divisions.position));
  return {
    ...settings,
    today: localDate(now, await gymTimezone(tx)),
    programs: active,
    divisions: all.map(({ id, name, personId: member }) => ({ id, name, mine: member !== null })),
  };
}

export async function updateMyTraining(tx: Tx, orgId: string, personId: string, body: z.infer<typeof api.UpdateMyTrainingBody>): Promise<void> {
  const { divisionIds, ...preferences } = body;
  if (Object.values(preferences).some((v) => v !== undefined)) {
    await tx
      .insert(trainingPreferences)
      .values({ orgId, personId, ...preferences })
      .onConflictDoUpdate({ target: [trainingPreferences.orgId, trainingPreferences.personId], set: preferences });
  }
  if (divisionIds) {
    const wanted = [...new Set(divisionIds)];
    const known = wanted.length ? await tx.select({ id: divisions.id }).from(divisions).where(inArray(divisions.id, wanted)) : [];
    if (known.length !== wanted.length) throw badRequest('One of these groups no longer exists. Reload and try again.');
    await tx.delete(personDivisions).where(eq(personDivisions.personId, personId));
    if (wanted.length) await tx.insert(personDivisions).values(wanted.map((divisionId) => ({ orgId, personId, divisionId }))).onConflictDoNothing();
  }
}

// Logging ------------------------------------------------------------------------

/** One change at a time per person, so that two results logged at once do not both claim the same record. */
async function lockPerson(tx: Tx, personId: string): Promise<void> {
  const [person] = await tx.select({ id: people.id }).from(people).where(eq(people.id, personId)).for('no key update');
  if (!person) throw notFound('Person not found');
}

/** The part to log for, locked so that its workout is not hidden or rewritten meanwhile. */
async function loggablePart(tx: Tx, partId: string, now: Date) {
  const [row] = await tx
    .select({ part: workoutParts, workout: workouts, program: programs })
    .from(workoutParts)
    .innerJoin(workouts, eq(workouts.id, workoutParts.workoutId))
    .innerJoin(programs, eq(programs.id, workouts.programId))
    .where(and(eq(workoutParts.id, partId), visibleAt(now)))
    .for('share', { of: workouts });
  if (!row) throw notFound('This workout is not published');
  const today = localDate(now, (await programTimezones(tx))(row.program));
  if (row.workout.date > today) throw badRequest('This workout has not taken place yet. Log your result on the day.');
  return row;
}

type LoggablePart = Awaited<ReturnType<typeof loggablePart>>;

function checkScore({ part }: LoggablePart, score: Score): void {
  if (part.scoring === 'none') throw badRequest(`“${part.title}” is not scored`);
  if (score.type !== part.scoring) throw badRequest(`“${part.title}” is not scored that way. Reload the workout and try again.`);
  if (score.type === 'time' && part.timeCapSeconds !== null && score.ms !== null && score.ms > part.timeCapSeconds * 1000) {
    throw badRequest(`The time cap is ${formatDuration(part.timeCapSeconds * 1000)}. If time ran out, log it as capped.`);
  }
  if (score.type === 'time' && part.timeCapSeconds === null && score.ms === null) throw badRequest('This part has no time cap, so enter a time');
  if (score.type === 'rounds_reps' && part.repsPerRound !== null && score.reps >= part.repsPerRound) {
    throw badRequest(`A round is ${part.repsPerRound} reps, so extra reps must be fewer than that`);
  }
}

async function checkLevel(tx: Tx, { part }: LoggablePart, levelId: string | null): Promise<void> {
  const offered = await tx.select({ id: workoutPartLevels.levelId }).from(workoutPartLevels).where(eq(workoutPartLevels.partId, part.id));
  if (levelId === null && offered.length > 0) throw badRequest('Choose how you did it, for example as prescribed or scaled');
  if (levelId !== null && !offered.some((l) => l.id === levelId)) throw badRequest(`“${part.title}” does not offer that level`);
}

async function checkSession(tx: Tx, { workout }: LoggablePart, sessionId: string): Promise<void> {
  const [session] = await tx
    .select({ startsAt: classSessions.startsAt, timezone: locations.timezone })
    .from(classSessions)
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .where(and(eq(classSessions.id, sessionId), eq(classSessions.status, 'scheduled')));
  if (!session || localDate(session.startsAt, session.timezone) !== workout.date) throw badRequest('That class was not on the day of this workout');
}

/** The class they booked or checked in to that day: the one that did this program, or the only one if it follows none. */
async function sessionAttended(tx: Tx, { workout }: LoggablePart, personId: string): Promise<string | null> {
  const attended = or(
    sql`exists (select 1 from ${reservations} r where r.session_id = ${classSessions.id} and r.person_id = ${personId} and r.status = 'booked')`,
    sql`exists (select 1 from ${checkins} c where c.session_id = ${classSessions.id} and c.person_id = ${personId})`,
  );
  const rows = await tx
    .select({ id: classSessions.id, startsAt: classSessions.startsAt, timezone: locations.timezone, programId: classSeries.programId })
    .from(classSessions)
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .leftJoin(classSeries, eq(classSeries.id, classSessions.seriesId))
    .where(
      and(
        eq(classSessions.status, 'scheduled'),
        // A day either side covers every time zone; the exact date is checked below.
        sql`${classSessions.startsAt} between ${workout.date}::date - 1 and ${workout.date}::date + 2`,
        attended,
      ),
    )
    .orderBy(asc(classSessions.startsAt));
  const that = rows.filter((s) => localDate(s.startsAt, s.timezone) === workout.date);
  const following = that.find((s) => s.programId === workout.programId);
  if (following) return following.id;
  return that.length === 1 && that[0]!.programId === null ? that[0]!.id : null;
}

async function writeSets(tx: Tx, orgId: string, resultId: string, score: Score): Promise<void> {
  await tx.delete(resultSets).where(eq(resultSets.resultId, resultId));
  if (score.type === 'load') await tx.insert(resultSets).values(score.sets.map((set, position) => ({ orgId, resultId, position, ...set })));
}

const eventOf = (result: ResultRow, workoutId: string) => ({
  resultId: result.id,
  partId: result.partId,
  workoutId,
  personId: result.personId,
  private: result.private,
});

async function announceRecords(tx: Tx, orgId: string, records: RecordMade[], about: { personId: string; resultId?: string; liftId?: string; private: boolean }): Promise<void> {
  for (const { kind, movementId, benchmarkId, name, reps } of records) {
    await emit(tx, orgId, 'record.set', { resultId: null, liftId: null, ...about, movementId, benchmarkId, name, reps, first: kind === 'first' });
  }
}

const oneResult = async (tx: Tx, id: string): Promise<ApiResult> => (await readResults(tx, eq(results.id, id)))[0]!;

const requestReused = () => conflict('This request id was already used for something else');

/** Whether a repeated request carries the result it logged. One that was edited since no longer tells what was sent. */
async function sameResult(tx: Tx, logged: ResultRow, body: LogBody): Promise<boolean> {
  if (logged.updatedAt.getTime() !== logged.createdAt.getTime()) return true;
  const sent = { ...scoreColumns(body.score), levelId: body.levelId ?? null, note: body.note || null, private: body.private ?? false };
  if (Object.entries(sent).some(([key, value]) => logged[key as keyof typeof sent] !== value)) return false;
  // Left out, the class was looked up.
  if (body.sessionId !== undefined && body.sessionId !== logged.sessionId) return false;
  if (body.score.type !== 'load') return true;
  const sets = (await setsOf(tx, [logged.id])).get(logged.id) ?? [];
  return sets.length === body.score.sets.length && body.score.sets.every((s, i) => s.reps === sets[i]!.reps && s.grams === sets[i]!.grams && s.unit === sets[i]!.unit);
}

export async function logResult(
  tx: Tx,
  input: { orgId: string; personId: string; partId: string; byUserId: string; body: LogBody; now: Date },
): Promise<{ result: ApiResult; records: RecordMade[] }> {
  const { orgId, personId, partId, body, now } = input;
  await lockPerson(tx, personId);

  const [repeated] = await tx.select().from(results).where(eq(results.requestId, body.requestId));
  if (repeated) {
    if (repeated.partId !== partId || repeated.personId !== personId) throw requestReused();
    if (!(await sameResult(tx, repeated, body))) throw alreadySent();
    const [part] = await tx.select().from(workoutParts).where(eq(workoutParts.id, partId));
    const result = await oneResult(tx, repeated.id);
    return { result, records: await recordsOfResult(tx, personId, repeated.id, part!, result.score) };
  }

  const at = await loggablePart(tx, partId, now);
  const { score } = body;
  const levelId = body.levelId ?? null;
  checkScore(at, score);
  await checkLevel(tx, at, levelId);
  if (body.sessionId) await checkSession(tx, at, body.sessionId);
  const sessionId = body.sessionId === undefined ? await sessionAttended(tx, at, personId) : body.sessionId;

  const [existing] = await tx.select({ id: results.id }).from(results).where(and(eq(results.partId, partId), eq(results.personId, personId)));
  if (existing) throw new HttpError(409, 'already_logged', `There already is a result for “${at.part.title}”. Change that one instead.`);

  const [row] = await tx
    .insert(results)
    .values({
      orgId,
      personId,
      partId,
      requestId: body.requestId,
      levelId,
      sessionId,
      note: body.note || null,
      private: body.private ?? false,
      loggedBy: input.byUserId,
      ...scoreColumns(score),
    })
    .returning()
    .catch((err: unknown) => {
      // The person is locked, so only another person's result can hold this request id.
      throw isUniqueViolation(err) ? requestReused() : err;
    });
  await writeSets(tx, orgId, row!.id, score);
  await emit(tx, orgId, 'result.logged', eventOf(row!, at.workout.id));

  const records = await recordsOfResult(tx, personId, row!.id, at.part, score);
  await announceRecords(tx, orgId, records, { personId, resultId: row!.id, private: row!.private });
  return { result: await oneResult(tx, row!.id), records };
}

/** `ownerId` limits this to that person's own results; staff leave it out. */
async function lockResult(tx: Tx, resultId: string, ownerId: string | undefined): Promise<ResultRow> {
  const find = () => tx.select().from(results).where(and(eq(results.id, resultId), ownerId ? eq(results.personId, ownerId) : undefined));
  const [found] = await find();
  if (!found) throw notFound('Result not found');
  await lockPerson(tx, found.personId);
  // Read again: it may have changed while waiting for the lock.
  const [result] = await find().for('update');
  if (!result) throw notFound('Result not found');
  return result;
}

/**
 * Which records an edit makes that the result did not hold before it. Correcting
 * a note, or a number downwards, is no news; nor is a first result that stays the only one.
 */
async function isNews(tx: Tx, before: { score: Score; levelId: string | null }, after: { score: Score; levelId: string | null }) {
  const levels = await tx.select({ id: scalingLevels.id, position: scalingLevels.position }).from(scalingLevels);
  const rankable = ({ score, levelId }: typeof before) => ({ score, levelPosition: levels.find((l) => l.id === levelId)?.position ?? null });
  const better = compareResults(rankable(after), rankable(before), true) < 0;
  const betterReps = before.score.type === 'load' && after.score.type === 'load' ? liftRecords(after.score.sets, before.score.sets).map((r) => r.reps) : [];
  return (record: RecordMade) => record.kind === 'improved' && (record.reps === null ? better : betterReps.includes(record.reps));
}

export async function updateResult(
  tx: Tx,
  input: { orgId: string; resultId: string; ownerId?: string; body: z.infer<typeof api.UpdateResultBody>; now: Date },
): Promise<{ result: ApiResult; records: RecordMade[] }> {
  const { orgId, resultId, body, now } = input;
  const current = await lockResult(tx, resultId, input.ownerId);
  if (!input.ownerId && current.private && body.private === false) throw forbidden('Only the member can take “private” off their result');
  const before = await oneResult(tx, resultId);
  const at = await loggablePart(tx, current.partId, now);

  const score = body.score ?? before.score;
  const levelId = body.levelId === undefined ? current.levelId : body.levelId;
  if (body.score) checkScore(at, score);
  if (levelId !== current.levelId) await checkLevel(tx, at, levelId);
  if (body.sessionId && body.sessionId !== current.sessionId) await checkSession(tx, at, body.sessionId);

  const [row] = await tx
    .update(results)
    .set({
      ...scoreColumns(score),
      levelId,
      sessionId: body.sessionId === undefined ? current.sessionId : body.sessionId,
      note: body.note === undefined ? current.note : body.note || null,
      private: body.private ?? current.private,
      updatedAt: now,
    })
    .where(eq(results.id, resultId))
    .returning();
  if (body.score) await writeSets(tx, orgId, resultId, score);
  await emit(tx, orgId, 'result.updated', eventOf(row!, at.workout.id));

  const made = await recordsOfResult(tx, current.personId, resultId, at.part, score);
  const records = made.filter(await isNews(tx, { score: before.score, levelId: current.levelId }, { score, levelId }));
  await announceRecords(tx, orgId, records, { personId: current.personId, resultId, private: row!.private });
  return { result: await oneResult(tx, resultId), records };
}

export async function deleteResult(tx: Tx, orgId: string, resultId: string, ownerId?: string): Promise<void> {
  const result = await lockResult(tx, resultId, ownerId);
  const [part] = await tx.select({ workoutId: workoutParts.workoutId }).from(workoutParts).where(eq(workoutParts.id, result.partId));
  await tx.delete(results).where(eq(results.id, resultId));
  await emit(tx, orgId, 'result.deleted', eventOf(result, part!.workoutId));
}

// Lifts by hand --------------------------------------------------------------------

export async function addLift(
  tx: Tx,
  orgId: string,
  personId: string,
  body: z.infer<typeof api.AddLiftBody>,
  now: Date,
): Promise<{ id: string; records: RecordMade[] }> {
  await lockPerson(tx, personId);
  const recordsOf = (id: string) => recordsOfSets(tx, personId, body.movementId, [body], (l) => l.manualLiftId === id);
  const [repeated] = await tx.select().from(manualLifts).where(eq(manualLifts.requestId, body.requestId));
  if (repeated) {
    if (repeated.personId !== personId) throw requestReused();
    const sent = ['movementId', 'reps', 'grams', 'unit', 'performedOn'] as const;
    if (sent.some((key) => repeated[key] !== body[key])) throw alreadySent();
    return { id: repeated.id, records: await recordsOf(repeated.id) };
  }

  const [movement] = await tx.select().from(movements).where(eq(movements.id, body.movementId));
  if (!movement) throw notFound('Movement not found');
  if (movement.measure !== 'load') throw badRequest(`${movement.name} is not measured by weight`);
  if (body.performedOn > localDate(now, await gymTimezone(tx))) throw badRequest('The date is in the future');
  const { requestId, movementId, reps, grams, unit, performedOn } = body;
  const [lift] = await tx.insert(manualLifts).values({ orgId, personId, requestId, movementId, reps, grams, unit, performedOn }).returning();
  await emit(tx, orgId, 'lift.added', { liftId: lift!.id, movementId, personId });
  const records = await recordsOf(lift!.id);
  await announceRecords(tx, orgId, records, { personId, liftId: lift!.id, private: false });
  return { id: lift!.id, records };
}

export async function deleteLift(tx: Tx, orgId: string, personId: string, liftId: string): Promise<void> {
  const [lift] = await tx.delete(manualLifts).where(and(eq(manualLifts.id, liftId), eq(manualLifts.personId, personId))).returning();
  if (!lift) throw notFound('Lift not found');
  await emit(tx, orgId, 'lift.deleted', { liftId, movementId: lift.movementId, personId });
}

// Leaderboards ---------------------------------------------------------------------

/**
 * The board everyone in the gym may see. Private results and people who opted
 * out are left out before ranking, so a gap in the ranks cannot give them away.
 * A `viewer` also gets their own result back when others do not see it.
 */
export async function leaderboard(
  tx: Tx,
  partId: string,
  query: z.infer<typeof api.LeaderboardQuery>,
  viewer: { personId: string; now: Date } | null,
): Promise<z.infer<typeof api.Leaderboard>> {
  const [part] = await tx
    .select({ id: workoutParts.id, title: workoutParts.title, scoring: workoutParts.scoring })
    .from(workoutParts)
    .innerJoin(workouts, eq(workouts.id, workoutParts.workoutId))
    .where(and(eq(workoutParts.id, partId), viewer ? visibleAt(viewer.now) : undefined));
  if (!part) throw notFound('Workout part not found');

  const settings = await trainingSettings(tx);
  const rows = await tx
    .select({
      result: results,
      person: { id: people.id, firstName: people.firstName, lastName: people.lastName },
      show: trainingPreferences.showOnLeaderboards,
      level: scalingLevels,
      session: { id: classSessions.id, name: classSessions.name, startsAt: classSessions.startsAt },
      timezone: locations.timezone,
    })
    .from(results)
    .innerJoin(people, eq(people.id, results.personId))
    .leftJoin(trainingPreferences, eq(trainingPreferences.personId, results.personId))
    .leftJoin(scalingLevels, eq(scalingLevels.id, results.levelId))
    .leftJoin(classSessions, eq(classSessions.id, results.sessionId))
    .leftJoin(locations, eq(locations.id, classSessions.locationId))
    .where(eq(results.partId, partId))
    .orderBy(asc(results.createdAt), asc(results.id));
  const sets = part.scoring === 'load' ? await setsOf(tx, rows.map((r) => r.result.id)) : undefined;

  const all = rows.map((row) => ({
    ...row,
    score: toScore(row.result, sets?.get(row.result.id)),
    level: row.level && { id: row.level.id, name: row.level.name },
    levelPosition: row.level?.position ?? null,
    hidden: row.result.private ? ('private' as const) : (row.show ?? settings.showOnLeaderboards) ? null : ('opted_out' as const),
  }));
  const visible = all.filter((r) => r.hidden === null);

  const inDivision = query.divisionId
    ? new Set((await tx.select({ personId: personDivisions.personId }).from(personDivisions).where(eq(personDivisions.divisionId, query.divisionId))).map((d) => d.personId))
    : null;
  const shown = visible.filter(
    (r) =>
      (!query.levelId || r.level?.id === query.levelId) &&
      (!query.sessionId || r.session?.id === query.sessionId) &&
      (!inDivision || inDivision.has(r.person.id)),
  );

  const levels = await tx
    .select({ id: scalingLevels.id, name: scalingLevels.name })
    .from(workoutPartLevels)
    .innerJoin(scalingLevels, eq(scalingLevels.id, workoutPartLevels.levelId))
    .where(eq(workoutPartLevels.partId, partId))
    .orderBy(asc(scalingLevels.position));
  const sessions = new Map(visible.flatMap((r) => (r.session ? [[r.session.id, { ...r.session, timezone: r.timezone! }] as const] : [])));
  const mine = viewer && all.find((r) => r.person.id === viewer.personId);
  return {
    part,
    entries: rankResults(shown, settings.levelsFirst).map((r) => ({
      resultId: r.result.id,
      rank: r.rank,
      // As members are told they appear to others. Staff get the same, as this may be on a screen in the gym.
      name: `${r.person.firstName} ${r.person.lastName.slice(0, 1)}`.trim() + (r.person.lastName ? '.' : ''),
      score: r.score,
      level: r.level,
      isMe: r.person.id === viewer?.personId,
    })),
    hidden: mine?.hidden ? { score: mine.score, level: mine.level, reason: mine.hidden } : null,
    filters: {
      levels,
      sessions: [...sessions.values()]
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
        .map((s) => ({ ...s, startsAt: s.startsAt.toISOString() })),
      divisions: await tx.select({ id: divisions.id, name: divisions.name }).from(divisions).orderBy(asc(divisions.position)),
    },
  };
}
