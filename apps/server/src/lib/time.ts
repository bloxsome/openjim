/**
 * Time-zone helpers. Schedules are defined in a location's wall-clock time and
 * stored as UTC instants; these convert between the two with Intl only.
 *
 * A calendar date is always a 'YYYY-MM-DD' string here, never a Date, so it
 * cannot silently pick up the server's own time zone.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** What a clock on the wall in `zone` shows at `instantMs`, encoded as if that reading were UTC. */
function wallClockMs(instantMs: number, zone: string): number {
  // "03/04/2026, 18:00:00". Asking for the parts one by one takes twice as long, and a calendar reads thousands of clocks.
  const [month, day, year, hour, minute, second] = formatterFor(zone).format(instantMs).split(/\D+/).map(Number) as [number, number, number, number, number, number];
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/** Milliseconds `zone` is ahead of UTC at `instantMs` (negative west of Greenwich). */
export function zoneOffsetMs(instantMs: number, zone: string): number {
  const wholeSecond = Math.floor(instantMs / 1000) * 1000;
  return wallClockMs(wholeSecond, zone) - wholeSecond;
}

/**
 * The UTC instant at which clocks in `zone` read `date` `time` ('YYYY-MM-DD', 'HH:MM').
 *
 * Two readings need a rule because daylight saving makes them irregular:
 * - a time the clocks skip (spring forward) resolves to the instant the gap
 *   ends, i.e. the first moment that exists after it;
 * - a time the clocks show twice (fall back) resolves to the first occurrence.
 */
export function zonedTimeToUtc(date: string, time: string, zone: string): Date {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const local = dateToUtcMs(date) + hour * HOUR_MS + minute * MINUTE_MS;

  // Offsets never exceed a day, so these two probes sit on either side of any
  // transition that could affect this reading.
  const offsetBefore = zoneOffsetMs(local - DAY_MS, zone);
  const offsetAfter = zoneOffsetMs(local + DAY_MS, zone);
  const matches = [local - offsetBefore, local - offsetAfter].filter((utc) => utc + zoneOffsetMs(utc, zone) === local);
  if (matches.length > 0) return new Date(Math.min(...matches));

  // No instant reads as this time: it falls in a gap. Find where the offset changes.
  let lo = local - Math.max(offsetBefore, offsetAfter);
  let hi = local - Math.min(offsetBefore, offsetAfter);
  const offsetAtLo = zoneOffsetMs(lo, zone);
  while (hi - lo > 1000) {
    const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
    if (zoneOffsetMs(mid, zone) === offsetAtLo) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

/** The calendar date in `zone` at `instant`. */
export function localDate(instant: Date, zone: string): string {
  return new Date(wallClockMs(instant.getTime(), zone)).toISOString().slice(0, 10);
}

/** The wall-clock 'HH:MM' in `zone` at `instant`. */
export function localTime(instant: Date, zone: string): string {
  return new Date(wallClockMs(instant.getTime(), zone)).toISOString().slice(11, 16);
}

function dateToUtcMs(date: string): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, day);
}

export function addDays(date: string, days: number): string {
  return new Date(dateToUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from one date to another. */
export const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / DAY_MS;

/** 0 = Sunday ... 6 = Saturday. */
export function weekdayOf(date: string): number {
  return new Date(dateToUtcMs(date)).getUTCDay();
}
