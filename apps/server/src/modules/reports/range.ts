import type { ReportPeriod } from '@openjim/contracts';
import { badRequest } from '../../lib/errors.js';
import { addDays, daysBetween, weekdayOf } from '../../lib/time.js';

/** Calendar dates, both included. */
export interface DateRange {
  from: string;
  to: string;
}
export type Bucket = 'day' | 'week' | 'month';

const MAX_YEARS = 10;
/** More rows than this are of no use to a reader and make a chart unreadable. */
const MAX_BUCKETS = 400;

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
export const monthEnd = (date: string) => `${date.slice(0, 7)}-${daysInMonth(Number(date.slice(0, 4)), Number(date.slice(5, 7)))}`;

/** Months since year 0, so that months of different years can be subtracted. */
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

/** The same day of another month, or that month's last day if it is shorter. */
export function addMonths(date: string, months: number): string {
  const index = monthIndex(date) - 1 + months;
  const [y, m] = [Math.floor(index / 12), (index % 12) + 1];
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(Number(date.slice(8, 10)), daysInMonth(y, m))).padStart(2, '0')}`;
}

const lengthOf = ({ from, to }: DateRange) => daysBetween(from, to) + 1;

export function periodRange(period: ReportPeriod, today: string): DateRange {
  switch (period) {
    case 'last_7_days':
      return { from: addDays(today, -6), to: today };
    case 'last_30_days':
      return { from: addDays(today, -29), to: today };
    case 'last_90_days':
      return { from: addDays(today, -89), to: today };
    case 'this_month':
      return { from: monthStart(today), to: today };
    case 'last_month': {
      const to = addDays(monthStart(today), -1);
      return { from: monthStart(to), to };
    }
    case 'this_year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'last_12_months':
      return { from: monthStart(addMonths(monthStart(today), -11)), to: today };
  }
}

/** The days asked for. Nothing has happened after today, so a range ends there at the latest. */
export function resolveRange(query: { period?: ReportPeriod | undefined; from?: string | undefined; to?: string | undefined }, today: string): DateRange {
  if (!query.from && !query.to) return periodRange(query.period ?? 'last_30_days', today);
  if (query.period) throw badRequest('Choose a period or two dates, not both');
  if (!query.from || !query.to) throw badRequest('Choose both a first and a last day');
  if (query.from > query.to) throw badRequest('The first day must not be after the last day');
  if (query.from > today) throw badRequest('The first day is still to come');
  if (query.from < addMonths(today, -12 * MAX_YEARS)) throw badRequest(`Reports go back at most ${MAX_YEARS} years`);
  return { from: query.from, to: query.to < today ? query.to : today };
}

/**
 * What a range is compared with. From the first of a month, the same days the
 * same number of months earlier (1 to 24 December with 1 to 24 November, all
 * of February with all of January); otherwise the same number of days right before.
 */
export function previousRange(range: DateRange): DateRange {
  if (range.from !== monthStart(range.from)) return { from: addDays(range.from, -lengthOf(range)), to: addDays(range.from, -1) };
  const months = monthIndex(range.to) - monthIndex(range.from) + 1;
  const to = addMonths(range.to, -months);
  return { from: addMonths(range.from, -months), to: range.to === monthEnd(range.to) ? monthEnd(to) : to };
}

export function chooseBucket(range: DateRange, wanted?: Bucket): Bucket {
  const days = lengthOf(range);
  if (wanted === 'day' && days > MAX_BUCKETS) throw badRequest(`Show at most ${MAX_BUCKETS} days one by one, or group by week or month`);
  if (wanted === 'week' && days > MAX_BUCKETS * 7) throw badRequest('Group a period this long by month');
  return wanted ?? (days <= 31 ? 'day' : days <= 190 ? 'week' : 'month');
}

/** The days, weeks (from Monday) or calendar months of a range, cut off where the range begins and ends. */
export function bucketsOf(range: DateRange, bucket: Bucket): DateRange[] {
  const found: DateRange[] = [];
  for (let from = range.from; from <= range.to; from = addDays(found.at(-1)!.to, 1)) {
    const end = bucket === 'day' ? from : bucket === 'month' ? monthEnd(from) : addDays(from, (7 - weekdayOf(from)) % 7);
    found.push({ from, to: end < range.to ? end : range.to });
  }
  return found;
}

/** The position of the bucket a day of the range is in. */
export function bucketIndex(buckets: DateRange[]): (day: string) => number {
  const byDay = new Map<string, number>();
  buckets.forEach((b, i) => {
    for (let day = b.from; day <= b.to; day = addDays(day, 1)) byDay.set(day, i);
  });
  return (day) => byDay.get(day) ?? -1;
}
