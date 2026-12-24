import type { api } from '@openjim/contracts';
import {
  benchmarkRecord,
  compareResults,
  liftRecords,
  oneRepMax,
  repMaxes,
  type LoadSet,
  type Rankable,
  type Score,
} from '@openjim/training';
import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { benchmarks, manualLifts, movements, resultSets, results, scalingLevels, workoutParts, workouts } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { toScore } from './scores.js';

/**
 * Records are worked out from the results each time they are read, never stored,
 * so an edited or deleted result cannot leave a stale record behind.
 */

export type RecordMade = z.infer<typeof api.RecordMade>;
type ApiLift = z.infer<typeof api.Lift>;

export interface PersonLift extends ApiLift {
  movement: { id: string; name: string };
  resultId: string | null;
}

/** Everything a person has lifted, newest first: sets of load results, and lifts added by hand. */
export async function liftsOf(tx: Tx, personId: string, movementIds?: string[]): Promise<PersonLift[]> {
  if (movementIds?.length === 0) return [];
  const only = movementIds ? inArray(movements.id, movementIds) : undefined;
  const movement = { id: movements.id, name: movements.name };
  const logged = await tx
    .select({
      movement,
      reps: resultSets.reps,
      grams: resultSets.grams,
      unit: resultSets.unit,
      on: workouts.date,
      resultId: results.id,
      workoutTitle: workouts.title,
    })
    .from(results)
    .innerJoin(resultSets, eq(resultSets.resultId, results.id))
    .innerJoin(workoutParts, eq(workoutParts.id, results.partId))
    .innerJoin(workouts, eq(workouts.id, workoutParts.workoutId))
    .innerJoin(movements, eq(movements.id, workoutParts.movementId))
    .where(and(eq(results.personId, personId), only))
    .orderBy(asc(resultSets.position));
  const byHand = await tx
    .select({
      movement,
      reps: manualLifts.reps,
      grams: manualLifts.grams,
      unit: manualLifts.unit,
      on: manualLifts.performedOn,
      manualLiftId: manualLifts.id,
    })
    .from(manualLifts)
    .innerJoin(movements, eq(movements.id, manualLifts.movementId))
    .where(and(eq(manualLifts.personId, personId), only))
    .orderBy(asc(manualLifts.createdAt));
  return [
    ...logged.map((l) => ({ ...l, manualLiftId: null })),
    ...byHand.map((l) => ({ ...l, resultId: null, workoutTitle: null })),
  ].sort((a, b) => b.on.localeCompare(a.on));
}

const publicLift = ({ reps, grams, unit, on, manualLiftId, workoutTitle }: PersonLift): ApiLift => ({ reps, grams, unit, on, manualLiftId, workoutTitle });
const publicMaxes = (lifts: PersonLift[]) => repMaxes(lifts).map(({ reps, lift }) => ({ reps, lift: publicLift(lift) }));

interface Attempt extends Rankable {
  resultId: string;
  benchmark: { id: string; name: string };
  on: string;
  level: { id: string; name: string } | null;
  note: string | null;
  repsPerRound: number | null;
}

/** A person's results on benchmarks, newest first. */
async function attemptsOf(tx: Tx, personId: string, where?: SQL): Promise<Attempt[]> {
  const rows = await tx
    .select({ result: results, benchmark: { id: benchmarks.id, name: benchmarks.name }, on: workouts.date, level: scalingLevels, repsPerRound: workoutParts.repsPerRound })
    .from(results)
    .innerJoin(workoutParts, eq(workoutParts.id, results.partId))
    .innerJoin(workouts, eq(workouts.id, workoutParts.workoutId))
    .innerJoin(benchmarks, eq(benchmarks.id, workoutParts.benchmarkId))
    .leftJoin(scalingLevels, eq(scalingLevels.id, results.levelId))
    .where(and(eq(results.personId, personId), where))
    .orderBy(desc(workouts.date), desc(results.createdAt));
  const sets = await setsOf(tx, rows.filter((r) => r.result.scoring === 'load').map((r) => r.result.id));
  return rows.map(({ result, benchmark, on, level, repsPerRound }) => ({
    resultId: result.id,
    benchmark,
    on,
    score: toScore(result, sets.get(result.id)),
    level: level && { id: level.id, name: level.name },
    levelPosition: level?.position ?? null,
    note: result.note,
    repsPerRound,
  }));
}

export async function setsOf(tx: Tx, resultIds: string[]): Promise<Map<string, LoadSet[]>> {
  const sets = new Map<string, LoadSet[]>();
  if (resultIds.length === 0) return sets;
  const rows = await tx.select().from(resultSets).where(inArray(resultSets.resultId, resultIds)).orderBy(asc(resultSets.position));
  for (const { resultId, reps, grams, unit } of rows) sets.set(resultId, [...(sets.get(resultId) ?? []), { reps, grams, unit }]);
  return sets;
}

/** The best attempt; of equal ones the earliest, as that is when it was reached. `attempts` are newest first. */
const bestOf = (attempts: Attempt[]): Attempt => attempts.reduce((best, a) => (compareResults(a, best, true) <= 0 ? a : best));
const publicAttempt = ({ resultId, on, score, level, note }: Attempt) => ({ resultId, on, score, level, note });

// What a change means -----------------------------------------------------------

/** The records some sets make against everything else that person has lifted; `isThis` picks out where these sets are stored. */
export async function recordsOfSets(tx: Tx, personId: string, movementId: string, sets: LoadSet[], isThis: (lift: PersonLift) => boolean): Promise<RecordMade[]> {
  const lifts = await liftsOf(tx, personId, [movementId]);
  const records = liftRecords(sets, lifts.filter((l) => !isThis(l)));
  return records.map(({ kind, reps }) => ({ kind, reps, name: lifts[0]!.movement.name, movementId, benchmarkId: null }));
}

/** The records a stored result makes. */
export async function recordsOfResult(
  tx: Tx,
  personId: string,
  resultId: string,
  part: { movementId: string | null; benchmarkId: string | null },
  score: Score,
): Promise<RecordMade[]> {
  const records: RecordMade[] = [];
  if (part.movementId && score.type === 'load') records.push(...(await recordsOfSets(tx, personId, part.movementId, score.sets, (l) => l.resultId === resultId)));
  if (part.benchmarkId) {
    const attempts = await attemptsOf(tx, personId, eq(workoutParts.benchmarkId, part.benchmarkId));
    const attempt = attempts.find((a) => a.resultId === resultId)!;
    const kind = benchmarkRecord(attempt, attempts.filter((a) => a !== attempt));
    if (kind) records.push({ kind, reps: null, name: attempt.benchmark.name, movementId: null, benchmarkId: part.benchmarkId });
  }
  return records;
}

// Reading -----------------------------------------------------------------------

export async function personalRecords(tx: Tx, personId: string): Promise<z.infer<typeof api.PersonalRecords>> {
  const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
  const group = <T>(items: T[], ref: (item: T) => { id: string; name: string }) => {
    const groups = new Map<string, { ref: { id: string; name: string }; items: T[] }>();
    for (const item of items) {
      const key = ref(item);
      const existing = groups.get(key.id);
      if (existing) existing.items.push(item);
      else groups.set(key.id, { ref: key, items: [item] });
    }
    return [...groups.values()].sort((a, b) => byName(a.ref, b.ref));
  };
  const lifts = await liftsOf(tx, personId);
  const attempts = await attemptsOf(tx, personId);
  return {
    movements: group(lifts, (l) => l.movement).map(({ ref, items }) => ({ movement: ref, oneRepMax: oneRepMax(items)!, maxes: publicMaxes(items) })),
    benchmarks: group(attempts, (a) => a.benchmark).map(({ ref, items }) => ({ benchmark: ref, best: publicAttempt(bestOf(items)), attempts: items.length })),
  };
}

export async function movementHistory(tx: Tx, personId: string, movementId: string): Promise<z.infer<typeof api.MovementHistory>> {
  const [movement] = await tx.select({ id: movements.id, name: movements.name }).from(movements).where(eq(movements.id, movementId));
  if (!movement) throw notFound('Movement not found');
  const lifts = await liftsOf(tx, personId, [movementId]);
  return { movement, oneRepMax: oneRepMax(lifts), maxes: publicMaxes(lifts), lifts: lifts.map(publicLift) };
}

export async function benchmarkHistory(tx: Tx, personId: string, benchmarkId: string): Promise<z.infer<typeof api.BenchmarkHistory>> {
  const [benchmark] = await tx.select({ id: benchmarks.id, name: benchmarks.name, scoring: benchmarks.scoring }).from(benchmarks).where(eq(benchmarks.id, benchmarkId));
  if (!benchmark) throw notFound('Benchmark not found');
  const attempts = await attemptsOf(tx, personId, eq(workoutParts.benchmarkId, benchmarkId));
  return {
    benchmark,
    repsPerRound: attempts.find((a) => a.repsPerRound !== null)?.repsPerRound ?? null,
    best: attempts.length ? publicAttempt(bestOf(attempts)) : null,
    attempts: attempts.map(publicAttempt),
  };
}
