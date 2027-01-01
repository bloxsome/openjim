import { METRICS, REPORTS, type api, type MetricKey, type ReportKey, type ReportUnit } from '@openjim/contracts';
import { sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { addDays, localDate, zonedTimeToUtc } from '../../lib/time.js';
import { bucketIndex, bucketsOf, previousRange, type Bucket, type DateRange } from './range.js';

export type Tile = z.infer<typeof api.ReportTile>;
export type Section = z.infer<typeof api.ReportSection>;
export type Row = Section['rows'][number];

/** What a report is worked out from: whose, over which days, and as of when. */
export interface ReportContext {
  tx: Tx;
  orgId: string;
  /** The gym's own time zone. Classes and visits use that of their location. */
  zone: string;
  now: Date;
  range: DateRange;
  /** From the first day of the period before to the last of this one, for what is slow to read: once for both. */
  both: DateRange;
  bucket: Bucket;
  buckets: DateRange[];
  /** All the gym's locations, or the one the caller chose. */
  locations: Array<{ id: string; timezone: string }>;
  /** Whether that is all of them. */
  everywhere: boolean;
  can: (permission: string) => boolean;
  /** Read something about this range once, however many figures are worked out from it. */
  once: <T>(key: string, read: () => Promise<T>) => Promise<T>;
  /** The same for what does not depend on the range; the period before shares it. */
  shared: ReportContext['once'];
}

function memo(): ReportContext['once'] {
  const seen = new Map<string, Promise<unknown>>();
  return <T>(key: string, read: () => Promise<T>) => {
    if (!seen.has(key)) seen.set(key, read());
    return seen.get(key) as Promise<T>;
  };
}

export const reportContext = (base: Omit<ReportContext, 'both' | 'buckets' | 'once' | 'shared'> & { both?: DateRange }, shared = memo()): ReportContext => ({
  ...base,
  both: base.both ?? { from: previousRange(base.range).from, to: base.range.to },
  buckets: bucketsOf(base.range, base.bucket),
  once: memo(),
  shared,
});

const contextBefore = (ctx: ReportContext): ReportContext => reportContext({ ...ctx, range: previousRange(ctx.range) }, ctx.shared);

/** One figure at the top of a report. `now` marks a figure that is the same for every period, so there is nothing to compare. */
export interface Figure {
  metric: MetricKey;
  value: number | null;
  currency?: string;
  now?: boolean;
}

/**
 * A report. The routes, the web page, the CSV files, the dashboard and the
 * summary email all work from this, so a new one only needs an entry in
 * REPORTS and METRICS (packages/contracts) and in `reports` (index.ts).
 */
export interface ReportDefinition {
  /** `wants` says whether any of some figures will be shown. The others are dropped whatever they are, so what only they need is better not read. */
  figures(ctx: ReportContext, wants: (...anyOf: MetricKey[]) => boolean): Promise<Figure[]>;
  /** The figures that also go on the dashboard and into the summary email. */
  headline: MetricKey[];
  /** In the order they are shown. A section returns undefined when this caller may not see it. */
  sections: Record<string, (ctx: ReportContext) => Promise<Omit<Section, 'key'> | undefined>>;
}

/** A column that shows a metric takes everything from its definition. */
export const metric = (key: MetricKey, column: string = key) => ({ key: column, label: METRICS[key].label, unit: METRICS[key].unit, definition: METRICS[key].definition });
export const column = (key: string, label: string, unit: ReportUnit = 'text', definition: string | null = null) => ({ key, label, unit, definition });
export const CURRENCY = column('currency', 'Currency');

export const sum = <T>(rows: T[], pick: (row: T) => number): number => rows.reduce((n, row) => n + pick(row), 0);
export const currenciesOf = (rows: Array<{ currency: string }>): string[] => [...new Set(rows.map((r) => r.currency))].sort();
/** Null instead of a made-up number when there is nothing to divide by. */
export const ratio = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

/** A row for each bucket of the range, worked out from what happened on its days. */
export function overTime<T extends { day: string }>(ctx: Pick<ReportContext, 'buckets'>, days: T[], totals: (own: T[]) => Row): Row[] {
  const at = bucketIndex(ctx.buckets);
  const own = Map.groupBy(days, (d) => at(d.day));
  return ctx.buckets.map((b, i) => ({ date: b.from, ...totals(own.get(i) ?? []) }));
}

const sameFigure = (a: Figure, b: Figure) => a.metric === b.metric && a.currency === b.currency;

/** Tiles with the figures of the period before next to them. */
export async function tilesOf(report: ReportDefinition, ctx: ReportContext, only?: MetricKey[]): Promise<Tile[]> {
  const wants = (...anyOf: MetricKey[]) => !only || anyOf.some((key) => only.includes(key));
  const figuresOf = async (of: ReportContext) => (await report.figures(of, wants)).filter((f) => wants(f.metric));
  const current = await figuresOf(ctx);
  const before = await figuresOf(contextBefore(ctx));
  // A currency taken in the period before and no longer is still worth a line.
  const gone = before.filter((b) => !b.now && !current.some((c) => sameFigure(b, c))).map((b) => ({ ...b, value: 0 }));
  return [...current, ...gone].map((figure) => {
    const { label, definition, unit, better } = METRICS[figure.metric];
    const earlier = before.find((b) => sameFigure(b, figure));
    // Money in a currency that was not in use before was zero, not unknown.
    const previous = figure.now ? null : (earlier?.value ?? (figure.currency && !earlier ? 0 : null));
    return { metric: figure.metric, label, definition, unit, better: better ?? null, currency: figure.currency ?? null, value: figure.value, previous };
  });
}

export const isReportAllowed = (key: ReportKey, can: ReportContext['can']): boolean => can(REPORTS[key].permission);

// Dates in SQL ------------------------------------------------------------------

/** The calendar day an instant falls on in one time zone. To group by, this is faster than `isoDay`, whose text has to be made for every row. */
export const dayOf = (instant: SQL, zone: SQL | string): SQL => sql`(${instant} at time zone ${zone})::date`;

export const isoDay = (instant: SQL, zone: SQL | string): SQL => sql`to_char(${instant} at time zone ${zone}, 'YYYY-MM-DD')`;

/** The first instant of the range in one time zone, and the first after it. */
const limits = ({ from, to }: DateRange, zone: string): { start: Date; end: Date } => ({ start: zonedTimeToUtc(from, '00:00', zone), end: zonedTimeToUtc(addDays(to, 1), '00:00', zone) });

const between = (instant: SQL, start: Date, end: Date): SQL => sql`(${instant} >= ${start.toISOString()}::timestamptz and ${instant} < ${end.toISOString()}::timestamptz)`;

/** An instant falls on one of the range's days in one time zone. */
export function within(instant: SQL, range: DateRange, zone: string): SQL {
  const { start, end } = limits(range, zone);
  return between(instant, start, end);
}

/**
 * A class or visit falls on one of the range's days at its location. Working out
 * the instants for each time zone first, instead of a local date for each row,
 * is what lets the database use its index and choose a good plan. Join the
 * locations themselves with a left join: an inner one changes nothing, but the
 * database would expect it to drop most of the rows.
 *
 * With several time zones, take the time from the first of them to begin to the
 * last to end, and leave out the few hours that are not in the range at each
 * location. Asked instead for the hours of one zone or those of another, the
 * database expected a hundredth of the rows and compared them all with each other.
 */
export function atLocations({ locations, everywhere, range }: Pick<ReportContext, 'locations' | 'everywhere' | 'range'>, instant: SQL, location: SQL): SQL {
  if (!locations.length) return sql`false`;
  const zones = [...Map.groupBy(locations, (l) => l.timezone)].map(([zone, own]) => ({ ...limits(range, zone), ids: sql`${sql.param(own.map((l) => l.id))}::uuid[]` }));
  const start = new Date(Math.min(...zones.map((z) => z.start.getTime())));
  const end = new Date(Math.max(...zones.map((z) => z.end.getTime())));
  const conditions = [between(instant, start, end)];
  // Naming every location would make the database expect a fraction of the rows, and read them one by one.
  if (!everywhere) conditions.push(sql`${location} = any(${sql.param(locations.map((l) => l.id))}::uuid[])`);
  for (const z of zones) {
    if (z.start > start) conditions.push(sql`not (${location} = any(${z.ids}) and ${between(instant, start, z.start)})`);
    if (z.end < end) conditions.push(sql`not (${location} = any(${z.ids}) and ${between(instant, z.end, end)})`);
  }
  return sql`(${sql.join(conditions, sql` and `)})`;
}

export async function query<T>(tx: Tx, statement: SQL): Promise<T[]> {
  return (await tx.execute(statement)).rows as T[];
}

export const today = (ctx: Pick<ReportContext, 'now' | 'zone'>): string => localDate(ctx.now, ctx.zone);
