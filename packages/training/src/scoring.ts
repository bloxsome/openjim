import { formatDistance, formatDuration, formatLoad, type DistanceUnit, type LoadUnit } from './units.js';

export const SCORINGS = ['time', 'rounds_reps', 'load', 'reps', 'distance', 'calories', 'pass_fail', 'none'] as const;
export type Scoring = (typeof SCORINGS)[number];

export interface LoadSet {
  reps: number;
  grams: number;
  unit: LoadUnit;
}

/** One person's result in canonical units. `type` always equals the scoring of the part it was logged for. */
export type Score =
  /** `ms` is null when the time cap ran out; `repsLeft` is then what was still to do, if they know. */
  | { type: 'time'; ms: number | null; repsLeft: number | null }
  | { type: 'rounds_reps'; rounds: number; reps: number }
  | { type: 'load'; sets: LoadSet[] }
  | { type: 'reps'; reps: number }
  | { type: 'distance'; mm: number; unit: DistanceUnit }
  | { type: 'calories'; calories: number }
  | { type: 'pass_fail'; passed: boolean };

type ScoreOf<T extends Score['type']> = Extract<Score, { type: T }>;

export function heaviestSet(sets: LoadSet[]): LoadSet {
  return sets.reduce((best, set) => (set.grams > best.grams || (set.grams === best.grams && set.reps > best.reps) ? set : best));
}

/** Each returns below zero when `a` is the better result, zero when they are equal. */
const comparators: { [T in Score['type']]: (a: ScoreOf<T>, b: ScoreOf<T>) => number } = {
  time: (a, b) => {
    if (a.ms !== null && b.ms !== null) return a.ms - b.ms;
    if (a.ms !== null || b.ms !== null) return a.ms !== null ? -1 : 1;
    // Both ran out of time. Someone who did not say how much was left goes behind those who did.
    return (a.repsLeft ?? Number.MAX_SAFE_INTEGER) - (b.repsLeft ?? Number.MAX_SAFE_INTEGER);
  },
  rounds_reps: (a, b) => b.rounds - a.rounds || b.reps - a.reps,
  load: (a, b) => heaviestSet(b.sets).grams - heaviestSet(a.sets).grams,
  reps: (a, b) => b.reps - a.reps,
  distance: (a, b) => b.mm - a.mm,
  calories: (a, b) => b.calories - a.calories,
  pass_fail: (a, b) => Number(b.passed) - Number(a.passed),
};

export function compareScores(a: Score, b: Score): number {
  if (a.type !== b.type) throw new Error(`Cannot compare a ${a.type} result with a ${b.type} result`);
  return (comparators[a.type] as (a: Score, b: Score) => number)(a, b);
}

export interface Rankable {
  score: Score;
  /** Position of the scaling level in the gym's list: 0 is as prescribed. Null when the part has no levels. */
  levelPosition: number | null;
}

/** The one ordering of results: leaderboards and benchmark records both use it. */
export function compareResults(a: Rankable, b: Rankable, levelsFirst: boolean): number {
  const byLevel = levelsFirst ? (a.levelPosition ?? 0) - (b.levelPosition ?? 0) : 0;
  return byLevel || compareScores(a.score, b.score);
}

/** Best first. Equal results share a rank and the next one skips ahead: 1, 2, 2, 4. */
export function rankResults<T extends Rankable>(results: T[], levelsFirst: boolean): Array<T & { rank: number }> {
  const sorted = [...results].sort((a, b) => compareResults(a, b, levelsFirst));
  const ranked: Array<T & { rank: number }> = [];
  for (const [i, result] of sorted.entries()) {
    const previous = ranked[i - 1];
    ranked.push({ ...result, rank: previous && compareResults(previous, result, levelsFirst) === 0 ? previous.rank : i + 1 });
  }
  return ranked;
}

export type RecordKind = 'first' | 'improved' | null;

/** What a result means for a benchmark: the first attempt, better than every other attempt, or neither. */
export function benchmarkRecord(result: Rankable, others: Rankable[]): RecordKind {
  if (others.length === 0) return 'first';
  return others.every((other) => compareResults(result, other, true) < 0) ? 'improved' : null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function formatScore(score: Score): string {
  switch (score.type) {
    case 'time':
      if (score.ms !== null) return formatDuration(score.ms);
      return score.repsLeft === null ? 'Time cap' : `Time cap, ${plural(score.repsLeft, 'rep')} left`;
    case 'rounds_reps':
      return score.reps === 0 ? plural(score.rounds, 'round') : `${plural(score.rounds, 'round')} + ${plural(score.reps, 'rep')}`;
    case 'load': {
      const best = heaviestSet(score.sets);
      return `${formatLoad(best)} × ${best.reps}`;
    }
    case 'reps':
      return plural(score.reps, 'rep');
    case 'distance':
      return formatDistance(score);
    case 'calories':
      return `${score.calories} cal`;
    case 'pass_fail':
      return score.passed ? 'Completed' : 'Not completed';
  }
}

/** What a chart of attempts plots, or null when this result has no single number. Lower is better for time only. */
export function chartValue(score: Score, repsPerRound: number | null): number | null {
  switch (score.type) {
    case 'time':
      return score.ms;
    case 'rounds_reps':
      return repsPerRound === null ? null : score.rounds * repsPerRound + score.reps;
    case 'load':
      return heaviestSet(score.sets).grams;
    case 'reps':
      return score.reps;
    case 'distance':
      return score.mm;
    case 'calories':
      return score.calories;
    case 'pass_fail':
      return null;
  }
}
