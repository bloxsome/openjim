import type { LoadSet, RecordKind } from './scoring.js';
import type { LoadUnit } from './units.js';

/** A set somebody lifted on a day (YYYY-MM-DD). */
export interface Lift extends LoadSet {
  on: string;
}

/** Estimates from longer sets are too far off to train by. */
const ESTIMATE_MAX_REPS = 10;

/**
 * The heaviest set of at least `reps` repetitions: five reps at a weight also
 * prove three reps at it. The earliest wins a tie, as that is when it was reached.
 */
export function repMax<T extends Lift>(lifts: T[], reps: number): T | undefined {
  let best: T | undefined;
  for (const lift of lifts) {
    if (lift.reps < reps) continue;
    if (!best || lift.grams > best.grams || (lift.grams === best.grams && lift.on < best.on)) best = lift;
  }
  return best;
}

/** One row per number of reps they have ever lifted, fewest first. */
export function repMaxes<T extends Lift>(lifts: T[]): Array<{ reps: number; lift: T }> {
  return [...new Set(lifts.map((l) => l.reps))].sort((a, b) => a - b).map((reps) => ({ reps, lift: repMax(lifts, reps)! }));
}

export interface LiftRecord extends LoadSet {
  kind: Exclude<RecordKind, null>;
}

/** The records a group of sets makes against everything else that person has lifted. */
export function liftRecords(sets: LoadSet[], others: LoadSet[]): LiftRecord[] {
  const records: LiftRecord[] = [];
  const longest = Math.max(0, ...others.map((o) => o.reps));
  for (const set of sets) {
    const beatenBySibling = sets.some((s) => s !== set && s.reps >= set.reps && s.grams >= set.grams && (s.reps > set.reps || s.grams > set.grams));
    const repeated = records.some((r) => r.reps === set.reps && r.grams === set.grams);
    if (beatenBySibling || repeated) continue;
    // More reps than ever before still beat an earlier best when they are heavier than the longest sets so far.
    const comparable = others.filter((o) => o.reps >= Math.min(set.reps, longest));
    if (comparable.length > 0 && comparable.every((o) => o.grams < set.grams)) records.push({ ...set, kind: 'improved' });
    else if (set.reps > longest) records.push({ ...set, kind: 'first' });
  }
  return records.sort((a, b) => a.reps - b.reps);
}

/** Epley's formula: weight × (1 + reps / 30), and the weight itself for a single. */
export const estimateOneRepMax = (set: { reps: number; grams: number }) => (set.reps === 1 ? set.grams : Math.round(set.grams * (1 + set.reps / 30)));

export interface OneRepMax {
  grams: number;
  unit: LoadUnit;
  /** Null when it was lifted as a single; otherwise the set it is worked out from. */
  estimatedFrom: LoadSet | null;
}

/**
 * What percentages are taken from. A single somebody has lifted counts for more
 * than an estimate, unless they have since lifted as much for several reps.
 */
export function oneRepMax(lifts: Lift[]): OneRepMax | null {
  const best = repMax(lifts, 1);
  if (!best) return null;
  const single = repMax(
    lifts.filter((l) => l.reps === 1),
    1,
  );
  if (single && single.grams >= best.grams) return { grams: single.grams, unit: single.unit, estimatedFrom: null };
  // Their heaviest set stands in when no shorter set suggests more.
  let from: Lift = best;
  let grams = best.reps <= ESTIMATE_MAX_REPS ? estimateOneRepMax(best) : best.grams;
  for (const lift of lifts) {
    if (lift.reps > ESTIMATE_MAX_REPS || estimateOneRepMax(lift) <= grams) continue;
    from = lift;
    grams = estimateOneRepMax(lift);
  }
  return { grams, unit: from.unit, estimatedFrom: { reps: from.reps, grams: from.grams, unit: from.unit } };
}

/** The heaviest set of at least `reps` on each day, oldest first: the points of a progress chart. */
export function progress<T extends Lift>(lifts: T[], reps: number): T[] {
  const days = [...new Set(lifts.filter((l) => l.reps >= reps).map((l) => l.on))].sort();
  return days.map((on) => repMax(lifts.filter((l) => l.on === on), reps)!);
}
