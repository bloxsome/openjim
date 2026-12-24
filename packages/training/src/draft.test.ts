import { describe, expect, it } from 'vitest';
import { readDraft, startDraft, type ScoreDraft } from './draft.js';
import type { Score, Scoring } from './scoring.js';

const part = (scoring: Scoring, reps: number[] = []) => ({ scoring, prescription: reps.map((r) => ({ reps: r })) });
const type = (scoring: Scoring, fields: Partial<ScoreDraft>, reps?: number[]) => readDraft(scoring, { ...startDraft(part(scoring, reps), 'kg'), ...fields });

describe('score drafts', () => {
  it('open a stored result and give it back unchanged', () => {
    const scores: Score[] = [
      { type: 'time', ms: 225_500, repsLeft: null },
      { type: 'time', ms: null, repsLeft: 14 },
      { type: 'time', ms: null, repsLeft: null },
      { type: 'rounds_reps', rounds: 5, reps: 0 },
      { type: 'load', sets: [{ reps: 5, grams: 102_058, unit: 'lb' }, { reps: 1, grams: 113_398, unit: 'lb' }] },
      { type: 'reps', reps: 30 },
      { type: 'distance', mm: 42_164_813, unit: 'mi' },
      { type: 'calories', calories: 20 },
      { type: 'pass_fail', passed: false },
    ];
    for (const score of scores) expect(readDraft(score.type, startDraft(part(score.type), 'kg', score)).score).toEqual(score);
  });

  it('start with the prescribed reps and skip lines without a weight', () => {
    const draft = startDraft(part('load', [5, 3, 1]), 'kg');
    expect(draft.sets.map((s) => s.reps)).toEqual(['5', '3', '1']);
    expect(type('load', { sets: [{ reps: '5', load: '' }, { reps: '3', load: '100' }] }).score).toEqual({ type: 'load', sets: [{ reps: 3, grams: 100_000, unit: 'kg' }] });
  });

  it('take an empty box as zero only where the other one says something', () => {
    expect(type('rounds_reps', { rounds: '5' }).score).toEqual({ type: 'rounds_reps', rounds: 5, reps: 0 });
    expect(type('rounds_reps', { reps: '12' }).score).toEqual({ type: 'rounds_reps', rounds: 0, reps: 12 });
    expect(type('rounds_reps', {}).error).toMatch('full rounds');
  });

  it('say what is missing or wrong', () => {
    const wrong: Array<[Scoring, Partial<ScoreDraft>, string]> = [
      ['time', {}, 'minutes and seconds'],
      ['time', { minutes: '3', seconds: '75' }, 'under 60'],
      ['time', { capped: true, repsLeft: '0' }, 'whole number'],
      ['rounds_reps', { rounds: '5.5' }, 'full rounds'],
      ['load', {}, 'at least one set'],
      ['load', { sets: [{ reps: '5', load: 'heavy' }] }, '“heavy” is not a weight'],
      ['load', { sets: [{ reps: '', load: '100' }] }, 'how many reps'],
      ['reps', { reps: 'x' }, 'whole number'],
      ['distance', {}, 'number'],
      ['calories', {}, 'whole number'],
      ['none', {}, 'no score'],
    ];
    for (const [scoring, fields, message] of wrong) expect(type(scoring, fields).error, scoring).toContain(message);
  });
});
