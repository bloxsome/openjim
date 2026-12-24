import { describe, expect, it } from 'vitest';
import { liftRecords, oneRepMax, progress, repMax, repMaxes, type Lift } from './lifts.js';

const lift = (reps: number, kilos: number, on = '2026-01-01'): Lift => ({ reps, grams: kilos * 1000, unit: 'kg', on });

describe('rep maxes', () => {
  const lifts = [lift(5, 100, '2026-02-01'), lift(3, 90), lift(1, 110, '2026-03-01'), lift(1, 110, '2026-01-15'), lift(10, 70)];

  it('counts a heavier set of more reps', () => {
    expect(repMaxes(lifts).map((r) => [r.reps, r.lift.grams / 1000, r.lift.reps])).toEqual([[1, 110, 1], [3, 100, 5], [5, 100, 5], [10, 70, 10]]);
  });

  it('dates a tie to the day it was first reached', () => {
    expect(repMax(lifts, 1)!.on).toBe('2026-01-15');
    expect(repMax(lifts, 11)).toBeUndefined();
  });
});

describe('liftRecords', () => {
  const others = [lift(1, 100), lift(5, 80)];
  const found = (...sets: Lift[]) => liftRecords(sets, others).map((r) => [r.reps, r.grams / 1000, r.kind]);

  it('needs more weight than every set of as many reps or more', () => {
    expect(found(lift(5, 80))).toEqual([]);
    expect(found(lift(5, 82.5))).toEqual([[5, 82.5, 'improved']]);
    expect(found(lift(3, 80))).toEqual([]);
    expect(found(lift(3, 85))).toEqual([[3, 85, 'improved']]);
  });

  it('calls the first set of that many reps a first', () => {
    expect(found(lift(8, 60))).toEqual([[8, 60, 'first']]);
  });

  it('calls more reps than ever at more weight than the longest sets an improvement', () => {
    expect(found(lift(8, 82.5))).toEqual([[8, 82.5, 'improved']]);
    expect(found(lift(8, 105))).toEqual([[8, 105, 'improved']]);
    expect(liftRecords([lift(3, 60)], [])).toMatchObject([{ kind: 'first' }]);
  });

  it('reports each record of a session once and leaves out sets that a better one covers', () => {
    expect(found(lift(5, 85), lift(5, 85), lift(5, 82.5), lift(3, 85), lift(1, 105))).toEqual([[1, 105, 'improved'], [5, 85, 'improved']]);
  });
});

describe('oneRepMax', () => {
  const kilos = (lifts: Lift[]) => {
    const max = oneRepMax(lifts);
    return max && [max.grams / 1000, max.estimatedFrom && max.estimatedFrom.reps];
  };
  it('takes a single over an estimate', () => {
    expect(kilos([lift(1, 100), lift(5, 95)])).toEqual([100, null]);
  });
  it('estimates when there is no single, or when it has been outgrown', () => {
    expect(kilos([lift(3, 100)])).toEqual([110, 3]);
    expect(kilos([lift(1, 100), lift(3, 105)])).toEqual([115.5, 3]);
    // Five at 90 suggests more than three at 92.
    expect(kilos([lift(3, 92), lift(5, 90)])).toEqual([105, 5]);
  });
  it('does not extrapolate long sets', () => {
    expect(kilos([lift(20, 60)])).toEqual([60, 20]);
    expect(kilos([lift(20, 60), lift(10, 58.5)])).toEqual([78, 10]);
  });
  it('has nothing to say without lifts', () => {
    expect(oneRepMax([])).toBeNull();
  });
});

it('plots the best set of each day in order', () => {
  const points = progress([lift(5, 90, '2026-02-01'), lift(3, 80, '2026-01-01'), lift(5, 85, '2026-02-01'), lift(1, 120, '2026-01-01')], 3);
  expect(points.map((p) => [p.on, p.grams / 1000])).toEqual([['2026-01-01', 80], ['2026-02-01', 90]]);
});
