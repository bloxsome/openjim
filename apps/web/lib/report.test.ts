import { describe, expect, it } from 'vitest';
import { changeOf, ticksWithZero } from './report';

describe('ticksWithZero', () => {
  it('encloses the values and always includes zero', () => {
    expect(ticksWithZero([3, 18])).toEqual([0, 5, 10, 15, 20]);
    expect(ticksWithZero([-3, 7])).toEqual([-5, 0, 5, 10]);
    expect(ticksWithZero([0.1, 0.3])).toEqual([0, 0.1, 0.2, 0.3]);
    expect(ticksWithZero([-4])).toEqual([-4, -3, -2, -1, 0, 1]);
  });

  it('has labels when there is nothing to show, and does not split people', () => {
    expect(ticksWithZero([0, 0], true)).toEqual([0, 1]);
    expect(ticksWithZero([2], true)).toEqual([0, 1, 2]);
  });
});

describe('changeOf', () => {
  const tile = { unit: 'count', better: 'up', currency: null } as const;
  it('gives the change as a share, and calls it good or bad by what is wanted', () => {
    expect(changeOf({ ...tile, value: 110, previous: 100 })).toEqual({ text: '▲ 10%', tone: 'good' });
    expect(changeOf({ ...tile, better: 'down', value: 110, previous: 100 })).toEqual({ text: '▲ 10%', tone: 'bad' });
    expect(changeOf({ ...tile, better: null, value: 90, previous: 100 })).toEqual({ text: '▼ 10%', tone: 'neutral' });
  });

  it('avoids shares of nothing, of a loss and of a percentage', () => {
    expect(changeOf({ ...tile, value: 3, previous: 0 })?.text).toBe('▲ 3');
    expect(changeOf({ ...tile, unit: 'money', currency: 'USD', value: 500, previous: -500 })?.text).toBe('▲ $10.00');
    expect(changeOf({ ...tile, unit: 'percent', value: 0.5, previous: 0.42 })?.text).toBe('▲ 8 points');
    expect(changeOf({ ...tile, unit: 'percent', value: 0.0661, previous: 0.0664 })?.text).toBe('No change');
    expect(changeOf({ ...tile, value: 3, previous: null })).toBeUndefined();
  });
});
