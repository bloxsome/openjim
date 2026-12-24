import { describe, expect, it } from 'vitest';
import { axisTicks, benchmarkChart, datePositions, formatTick, liftChart } from './chart.js';

describe('chart axes', () => {
  it('use a few round values around the points', () => {
    expect(axisTicks([100, 142.5], 'number')).toEqual([100, 120, 140, 160]);
    expect(axisTicks([62_000, 185_000], 'time')).toEqual([60_000, 120_000, 180_000, 240_000]);
    for (const values of [[1, 2], [0, 0], [3, 4000], [999, 1001], [225, 315, 405], [1.2, 1.4]]) {
      const ticks = axisTicks(values, 'number');
      expect(ticks[0]).toBeLessThanOrEqual(Math.min(...values));
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(Math.max(...values));
      expect(ticks.length).toBeLessThanOrEqual(6);
      expect(ticks.length).toBeGreaterThanOrEqual(2);
    }
  });
  it('place a single value off the edges', () => {
    const ticks = axisTicks([100], 'number');
    expect(ticks[0]).toBeLessThan(100);
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(100);
  });
  it('space points by date, and centre a single day', () => {
    expect(datePositions(['2026-01-01', '2026-01-02', '2026-01-11'])).toEqual([0, 0.1, 1]);
    expect(datePositions(['2026-01-01'])).toEqual([0.5]);
  });
});

describe('chart data', () => {
  it('shows lifts in the unit of the latest one', () => {
    const chart = liftChart(
      [
        { on: '2026-02-01', reps: 3, grams: 102_058, unit: 'lb' },
        { on: '2026-01-01', reps: 5, grams: 100_000, unit: 'kg' },
        { on: '2026-01-01', reps: 1, grams: 120_000, unit: 'kg' },
      ],
      3,
    );
    expect(chart).toEqual({
      kind: 'number',
      unit: 'lb',
      points: [
        { on: '2026-01-01', value: 220.46, label: '100 kg × 5' },
        { on: '2026-02-01', value: 225, label: '225 lb × 3' },
      ],
    });
    expect(liftChart([], 1).points).toEqual([]);
  });

  it('shows attempts oldest first and leaves out capped ones', () => {
    const attempts = [
      { on: '2026-03-01', score: { type: 'time' as const, ms: 240_000, repsLeft: null }, level: { name: 'Rx' } },
      { on: '2026-02-01', score: { type: 'time' as const, ms: null, repsLeft: 4 }, level: null },
      { on: '2026-01-01', score: { type: 'time' as const, ms: 300_000, repsLeft: null }, level: null },
    ];
    const chart = benchmarkChart(attempts, null);
    expect(chart.points.map((p) => p.label)).toEqual(['5:00', '4:00, Rx']);
    expect(formatTick(chart, 240_000)).toBe('4:00');
    const run = [{ on: '2026-01-01', score: { type: 'distance' as const, mm: 1_609_344, unit: 'mi' as const }, level: null }];
    expect(benchmarkChart(run, null)).toMatchObject({ unit: 'mi', points: [{ value: 1 }] });
    const rounds = [{ on: '2026-01-01', score: { type: 'rounds_reps' as const, rounds: 5, reps: 3 }, level: null }];
    expect(benchmarkChart(rounds, 30)).toMatchObject({ unit: 'reps', points: [{ value: 153 }] });
    expect(benchmarkChart(rounds, null).points).toEqual([]);
  });
});
