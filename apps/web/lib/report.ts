import type { ReportUnit } from '@openjim/contracts/reports';
import type { Report } from './api';
import { currencyDigits, formatMoney } from './format';

export type Section = Report['sections'][number];
export type Column = Section['columns'][number];
export type Row = Section['rows'][number];
export type Tile = Report['tiles'][number];
export type Bucket = Report['bucket'];

const calendar = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));

/** "Dec 3, 2026" */
export const formatDay = (date: string): string => calendar(date, { year: 'numeric', month: 'short', day: 'numeric' });
export const formatRange = ({ from, to }: { from: string; to: string }): string => (from === to ? formatDay(from) : `${formatDay(from)} to ${formatDay(to)}`);

/** A bucket on the axis of a chart, which has little room, and in full next to a value. */
export const formatBucket = (from: string, bucket: Bucket, short = false): string =>
  bucket === 'month'
    ? calendar(from, short ? { month: 'short', year: '2-digit' } : { month: 'long', year: 'numeric' })
    : short
      ? calendar(from, { month: 'short', day: 'numeric' })
      : `${bucket === 'week' ? 'From ' : ''}${formatDay(from)}`;

export function formatValue(value: string | number | null | undefined, unit: ReportUnit, currency?: string | null): string {
  if (value === null || value === undefined) return '–';
  if (typeof value === 'string') return unit === 'date' ? formatDay(value) : value;
  if (unit === 'money') return formatMoney(value, currency ?? 'USD');
  if (unit === 'percent') return new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value);
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);
}

/** The same with little room: $12K. */
export function formatTick(value: number, unit: ReportUnit, currency?: string | null): string {
  if (unit === 'money') {
    const major = value / 10 ** currencyDigits(currency ?? 'USD');
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency ?? 'USD', notation: 'compact', maximumFractionDigits: 1, minimumFractionDigits: 0 }).format(major);
  }
  if (unit === 'percent') return formatValue(value, unit);
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

/** Round values for a vertical axis that includes zero and encloses every value, lowest first. `whole` for things that cannot be split. */
export function ticksWithZero(values: number[], whole = false): number[] {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const wanted = (high - low || 1) / 4;
  const power = 10 ** Math.floor(Math.log10(wanted));
  const step = Math.max([1, 2, 5, 10].map((n) => n * power).find((s) => s >= wanted)!, whole ? 1 : 0);
  const [first, last] = [Math.floor(low / step), Math.max(1, Math.ceil(high / step))];
  // Multiplied, not added up, and rounded, so that 0.1 + 0.2 does not become a label.
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
}

export const NO_CHANGE = 'No change';

export interface Change {
  text: string;
  /** Good or bad news, or neither. */
  tone: 'good' | 'bad' | 'neutral';
}

/** How a figure moved since the period before; undefined when there is nothing to compare. */
export function changeOf({ value, previous, unit, better, currency }: Pick<Tile, 'value' | 'previous' | 'unit' | 'better' | 'currency'>): Change | undefined {
  if (value === null || previous === null) return undefined;
  const difference = value - previous;
  // Also when the two would read the same, such as 6.61% and 6.64%.
  if (formatValue(value, unit, currency) === formatValue(previous, unit, currency)) return { text: NO_CHANGE, tone: 'neutral' };
  const arrow = difference > 0 ? '▲' : '▼';
  const size = Math.abs(difference);
  // A percentage of a percentage misleads, and so does one of nothing.
  const amount =
    unit === 'percent'
      ? `${formatValue(size * 100, 'decimal')} points`
      : previous > 0 && unit !== 'decimal'
        ? formatValue(size / previous, 'percent')
        : formatValue(size, unit, currency);
  const tone = better === null ? 'neutral' : (difference > 0) === (better === 'up') ? 'good' : 'bad';
  return { text: `${arrow} ${amount}`, tone };
}
