import { describe, expect, it } from 'vitest';
import { formatDuration, distanceNumber, loadIn, loadNumber, parseDistance, parseLoad, parseTime, roundToPlates, timeParts, DISTANCE_UNITS } from './units.js';

describe('loads', () => {
  it('gives back exactly what was typed, for every two-decimal pound and three-decimal kilogram', () => {
    for (let hundredths = 1; hundredths <= 440_000; hundredths += 37) {
      const typed = String(hundredths / 100);
      expect(loadNumber(parseLoad(typed, 'lb')!, 'lb')).toBe(typed);
    }
    for (let grams = 1; grams <= 2_000_000; grams += 211) {
      const typed = String(grams / 1000);
      expect(loadNumber(parseLoad(typed, 'kg')!, 'kg')).toBe(typed);
    }
  });

  it('accepts a decimal comma and refuses what is not a load', () => {
    expect(parseLoad('102,5', 'kg')).toBe(102_500);
    expect(parseLoad(' 225 ', 'lb')).toBe(102_058);
    for (const text of ['', '.', '-5', '1e3', '0', '12.345', '5000', 'abc', '1,000.5']) expect(parseLoad(text, 'lb'), text).toBeNull();
  });

  it('converts to the other unit for charts', () => {
    expect(loadIn(100_000, 'lb')).toBe(220.5);
  });

  it('rounds to a loadable barbell, never to nothing', () => {
    // 70% of 315 lb is 220.5 lb.
    expect(loadNumber(roundToPlates(parseLoad('220.5', 'lb')!, 'lb'), 'lb')).toBe('220');
    expect(roundToPlates(101_300, 'kg')).toBe(102_500);
    expect(roundToPlates(300, 'kg')).toBe(2_500);
  });
});

describe('distances', () => {
  it('gives back exactly what was typed in every unit', () => {
    for (const unit of DISTANCE_UNITS) for (const typed of ['1', '26.2', '99.9', '400']) expect(distanceNumber(parseDistance(typed, unit)!, unit), unit).toBe(typed);
    expect(parseDistance('0.333', 'mi')).not.toBeNull();
    expect(parseDistance('1.25', 'in')).toBeNull();
  });
});

describe('times', () => {
  it('reads minutes and seconds and writes them back', () => {
    expect(parseTime('3', '45')).toBe(225_000);
    expect(parseTime('', '58.25')).toBe(58_250);
    expect(parseTime('75', '')).toBe(4_500_000);
    expect(parseTime('', '90')).toBe(90_000);
    expect(timeParts(225_500)).toEqual({ minutes: 3, seconds: '45.5' });
  });

  it('refuses seconds past 59 after minutes, nothing, and anything else', () => {
    for (const [min, sec] of [['3', '60'], ['', ''], ['0', '0'], ['3.5', ''], ['x', '1'], ['9999', '']] as const) expect(parseTime(min, sec), `${min}:${sec}`).toBeNull();
  });

  it('shows hours only when there are any', () => {
    expect(formatDuration(5_000)).toBe('0:05');
    expect(formatDuration(225_500)).toBe('3:45.5');
    expect(formatDuration(3_723_000)).toBe('1:02:03');
  });
});
