import { addDays, localDate, localTime, zonedTimeToUtc } from '../../lib/time.js';

export type IntervalUnit = 'week' | 'month' | 'year';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** The instant at which clocks in `zone` show the time they showed at `anchor`, on another date. */
function sameTimeOn(date: string, anchor: Date, zone: string): Date {
  // zonedTimeToUtc works in whole minutes; time zones do too, so the rest carries over.
  return new Date(zonedTimeToUtc(date, localTime(anchor, zone), zone).getTime() + (anchor.getTime() % MINUTE_MS));
}

/** `anchor` plus `n` calendar days in `zone`, at the same time of day there. */
export const addLocalDays = (anchor: Date, n: number, zone: string): Date => sameTimeOn(addDays(localDate(anchor, zone), n), anchor, zone);

/**
 * `anchor` plus `n` weeks, months or years on the calendar in `zone`. A day
 * that does not exist in the target month clamps to its last day (Jan 31 + 1
 * month = Feb 28 or 29). Always computed from the anchor, never from the
 * previous result, so Jan 31 + 2 months is Mar 31 rather than Mar 28.
 */
export function addInterval(anchor: Date, unit: IntervalUnit, n: number, zone: string): Date {
  if (unit === 'week') return addLocalDays(anchor, n * 7, zone);
  const [year, month, day] = localDate(anchor, zone).split('-').map(Number) as [number, number, number];
  const index = year * 12 + month - 1 + (unit === 'year' ? n * 12 : n);
  const first = new Date(Date.UTC(Math.floor(index / 12), index % 12, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, lastDay));
  return sameTimeOn(first.toISOString().slice(0, 10), anchor, zone);
}

/** The period of anchor + k × interval (k ≥ 0) that `at` falls in. */
export function periodAround(anchor: Date, unit: IntervalUnit, count: number, at: Date, zone: string): { start: Date; end: Date } {
  // Start from a k that cannot be too high (no interval is longer than this), then step to the boundary.
  const longestDays = { week: 7, month: 31, year: 366 }[unit] * count;
  let k = Math.max(1, Math.floor((at.getTime() - anchor.getTime()) / (longestDays * DAY_MS)) - 1);
  let end = addInterval(anchor, unit, k * count, zone);
  while (end.getTime() <= at.getTime()) end = addInterval(anchor, unit, ++k * count, zone);
  return { start: addInterval(anchor, unit, (k - 1) * count, zone), end };
}

/** The first period boundary (anchor + k × interval, k ≥ 1) that falls after `after`. */
export const nextPeriodEnd = (anchor: Date, unit: IntervalUnit, count: number, after: Date, zone: string): Date => periodAround(anchor, unit, count, after, zone).end;

/** Calendar days in `zone` from one instant to another. */
export const localDaysBetween = (from: Date, to: Date, zone: string): number =>
  Math.round((Date.parse(localDate(to, zone)) - Date.parse(localDate(from, zone))) / DAY_MS);
