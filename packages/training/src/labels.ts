import type { Scoring } from './scoring.js';
import { formatDuration, formatLoad, roundToPlates, type LoadUnit } from './units.js';

export const SCORING_LABELS: Record<Scoring, string> = {
  time: 'For time',
  rounds_reps: 'Rounds and reps (AMRAP)',
  load: 'Weight',
  reps: 'Reps',
  distance: 'Distance',
  calories: 'Calories',
  pass_fail: 'Done or not done',
  none: 'No score',
};

export const PART_KINDS = ['warm_up', 'strength', 'skill', 'conditioning', 'cool_down', 'other'] as const;
export type PartKind = (typeof PART_KINDS)[number];
export const PART_KIND_LABELS: Record<PartKind, string> = {
  warm_up: 'Warm-up',
  strength: 'Strength',
  skill: 'Skill',
  conditioning: 'Conditioning',
  cool_down: 'Cool-down',
  other: 'Other',
};

/** "5 × 3 at 75%", with the member's own weight when it is known: "5 × 3 at 75% · 82.5 kg". */
export function formatPrescribedSets(line: { sets: number; reps: number; percent: number | null }, load?: { grams: number; unit: LoadUnit } | null): string {
  const percent = line.percent === null ? '' : ` at ${line.percent}%`;
  return `${line.sets} × ${line.reps}${percent}${load ? ` · ${formatLoad(load)}` : ''}`;
}

/** How a part is scored in one line: "For time, 12:00 cap". */
export function describeScoring(part: { scoring: Scoring; timeCapSeconds: number | null; repsPerRound: number | null }): string {
  if (part.timeCapSeconds !== null) return `${SCORING_LABELS[part.scoring]}, ${formatDuration(part.timeCapSeconds * 1000)} cap`;
  if (part.repsPerRound !== null) return `${SCORING_LABELS[part.scoring]}, ${part.repsPerRound} reps a round`;
  return SCORING_LABELS[part.scoring];
}

/** What to tell somebody about a record they just made: "New personal record: 5-rep Back squat". */
export function describeRecord(record: { kind: 'first' | 'improved'; name: string; reps: number | null }): string {
  const what = record.reps === null ? record.name : `${record.reps}-rep ${record.name}`;
  return record.kind === 'improved' ? `New personal record: ${what}` : `First ${what} logged. This is the one to beat.`;
}

/** An estimate is no more precise than the plates that would be loaded for it: "≈ 120 kg". */
export const formatOneRepMax = (max: { grams: number; unit: LoadUnit; estimatedFrom: object | null }): string =>
  max.estimatedFrom ? `≈ ${formatLoad({ grams: roundToPlates(max.grams, max.unit), unit: max.unit })}` : formatLoad(max);
