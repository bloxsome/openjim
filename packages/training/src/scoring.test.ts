import { describe, expect, it } from 'vitest';
import { benchmarkRecord, chartValue, compareScores, formatScore, rankResults, type Score } from './scoring.js';

const kg = (reps: number, kilos: number) => ({ reps, grams: kilos * 1000, unit: 'kg' as const });
const time = (ms: number | null, repsLeft: number | null = null): Score => ({ type: 'time', ms, repsLeft });

describe('compareScores', () => {
  // Best to worst; every pair in a list is checked in both directions.
  const orders: Record<string, Score[]> = {
    'finished before capped, capped by reps left, unknown reps left last': [time(200_000), time(200_001), time(null, 1), time(null, 40), time(null, null)],
    'rounds before reps': [
      { type: 'rounds_reps', rounds: 6, reps: 0 },
      { type: 'rounds_reps', rounds: 5, reps: 12 },
      { type: 'rounds_reps', rounds: 5, reps: 11 },
    ],
    'the heaviest set, wherever it stands in the list': [
      { type: 'load', sets: [kg(3, 80), kg(1, 101), kg(1, 60)] },
      { type: 'load', sets: [kg(5, 100), kg(5, 100)] },
      { type: 'load', sets: [kg(12, 99)] },
    ],
    'more reps': [{ type: 'reps', reps: 30 }, { type: 'reps', reps: 29 }],
    'further, whatever the unit': [{ type: 'distance', mm: 1_609_344, unit: 'mi' }, { type: 'distance', mm: 1_600_000, unit: 'm' }],
    'more calories': [{ type: 'calories', calories: 21 }, { type: 'calories', calories: 20 }],
    'done before not done': [{ type: 'pass_fail', passed: true }, { type: 'pass_fail', passed: false }],
  };
  for (const [name, scores] of Object.entries(orders)) {
    it(`puts ${name}`, () => {
      scores.forEach((a, i) =>
        scores.forEach((b, j) => {
          expect(Math.sign(compareScores(a, b)), `${i} against ${j}`).toBe(Math.sign(i - j));
        }),
      );
    });
  }

  it('refuses to compare different kinds of result', () => {
    expect(() => compareScores(time(1), { type: 'reps', reps: 1 })).toThrow('Cannot compare');
  });
});

describe('rankResults', () => {
  const entry = (who: string, ms: number, levelPosition: number | null) => ({ who, score: time(ms), levelPosition });
  const field = [entry('scaled fast', 100, 1), entry('rx slow', 300, 0), entry('rx tie', 200, 0), entry('rx tie too', 200, 0)];
  const ranks = (levelsFirst: boolean) => rankResults(field, levelsFirst).map((r) => [r.who, r.rank]);

  it('puts Rx above scaled when asked, and equal results share a rank', () => {
    expect(ranks(true)).toEqual([['rx tie', 1], ['rx tie too', 1], ['rx slow', 3], ['scaled fast', 4]]);
  });

  it('goes by the score alone otherwise', () => {
    expect(ranks(false)).toEqual([['scaled fast', 1], ['rx tie', 2], ['rx tie too', 2], ['rx slow', 4]]);
  });

  it('does not share a rank between levels with the same score', () => {
    expect(rankResults([entry('scaled', 200, 1), entry('rx', 200, 0)], true).map((r) => r.rank)).toEqual([1, 2]);
  });
});

describe('benchmarkRecord', () => {
  const rx = (ms: number) => ({ score: time(ms), levelPosition: 0 });
  const scaled = (ms: number) => ({ score: time(ms), levelPosition: 1 });
  it('knows a first attempt, an improvement and neither', () => {
    expect(benchmarkRecord(rx(300), [])).toBe('first');
    expect(benchmarkRecord(rx(299), [rx(300), rx(400)])).toBe('improved');
    expect(benchmarkRecord(rx(300), [rx(300)])).toBeNull();
    // The first time as prescribed beats any scaled time, and a scaled one never beats it back.
    expect(benchmarkRecord(rx(900), [scaled(300)])).toBe('improved');
    expect(benchmarkRecord(scaled(100), [rx(900)])).toBeNull();
  });
});

describe('showing results', () => {
  it('says each kind in words', () => {
    const cases: Array<[Score, string]> = [
      [time(225_000), '3:45'],
      [time(null, 1), 'Time cap, 1 rep left'],
      [time(null, 14), 'Time cap, 14 reps left'],
      [time(null), 'Time cap'],
      [{ type: 'rounds_reps', rounds: 1, reps: 0 }, '1 round'],
      [{ type: 'rounds_reps', rounds: 5, reps: 12 }, '5 rounds + 12 reps'],
      [{ type: 'load', sets: [kg(3, 100), kg(5, 100), kg(1, 60)] }, '100 kg × 5'],
      [{ type: 'reps', reps: 31 }, '31 reps'],
      [{ type: 'distance', mm: 5_000_000, unit: 'km' }, '5 km'],
      [{ type: 'calories', calories: 40 }, '40 cal'],
      [{ type: 'pass_fail', passed: true }, 'Completed'],
      [{ type: 'pass_fail', passed: false }, 'Not completed'],
    ];
    for (const [score, words] of cases) expect(formatScore(score)).toBe(words);
  });

  it('plots only results that are one number', () => {
    expect(chartValue(time(1000), null)).toBe(1000);
    expect(chartValue(time(null, 3), null)).toBeNull();
    expect(chartValue({ type: 'rounds_reps', rounds: 5, reps: 12 }, 30)).toBe(162);
    expect(chartValue({ type: 'rounds_reps', rounds: 5, reps: 12 }, null)).toBeNull();
    expect(chartValue({ type: 'load', sets: [kg(3, 100), kg(1, 120)] }, null)).toBe(120_000);
    expect(chartValue({ type: 'pass_fail', passed: true }, null)).toBeNull();
  });
});
