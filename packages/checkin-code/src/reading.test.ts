import { expect, it } from 'vitest';
import { newReadings } from './reading.js';

it('reads a code once for as long as it is held up, and again after it was away for ten seconds', () => {
  const isNew = newReadings();
  expect(isNew('card-1', 0)).toBe(true);
  // Held up for half a minute: every sight of it counts from the one before.
  for (let at = 200; at <= 30_000; at += 200) expect(isNew('card-1', at)).toBe(false);
  expect(isNew('card-1', 40_000)).toBe(false);
  expect(isNew('card-1', 50_001)).toBe(true);
});

it('reads another code at once, and the first again after it', () => {
  const isNew = newReadings();
  expect(['card-1', 'card-2', 'card-1', 'card-1'].map((value, i) => isNew(value, i * 200))).toEqual([true, true, true, false]);
});
