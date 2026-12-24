import { expect, it } from 'vitest';
import { describeRecord, describeScoring, formatOneRepMax, formatPrescribedSets } from './labels.js';

it('describes prescriptions, scoring and records', () => {
  expect(formatPrescribedSets({ sets: 5, reps: 3, percent: null })).toBe('5 × 3');
  expect(formatPrescribedSets({ sets: 5, reps: 3, percent: 75 }, { grams: 82_500, unit: 'kg' })).toBe('5 × 3 at 75% · 82.5 kg');
  expect(describeScoring({ scoring: 'time', timeCapSeconds: 720, repsPerRound: null })).toBe('For time, 12:00 cap');
  expect(describeScoring({ scoring: 'rounds_reps', timeCapSeconds: null, repsPerRound: 30 })).toBe('Rounds and reps (AMRAP), 30 reps a round');
  expect(describeRecord({ kind: 'improved', name: 'Back squat', reps: 5 })).toBe('New personal record: 5-rep Back squat');
  expect(describeRecord({ kind: 'first', name: 'Dusty', reps: null })).toBe('First Dusty logged. This is the one to beat.');
  expect(formatOneRepMax({ grams: 119_583, unit: 'kg', estimatedFrom: { reps: 5 } })).toBe('≈ 120 kg');
  expect(formatOneRepMax({ grams: 119_500, unit: 'kg', estimatedFrom: null })).toBe('119.5 kg');
});
