import { REPORT_KEYS, type ReportKey } from '@openjim/contracts';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { locations } from '../../db/schema.js';
import { badRequest } from '../../lib/errors.js';
import { localDate } from '../../lib/time.js';
import { orgTimezone } from '../timezone.js';
import { reports } from './index.js';
import { chooseBucket, resolveRange, type Bucket } from './range.js';
import { isReportAllowed, reportContext, tilesOf, type ReportContext, type Tile } from './report.js';

type RangeQuery = Parameters<typeof resolveRange>[0];

/** Work out the days asked for on the gym's calendar and everything a report needs. */
export async function openReport(
  tx: Tx,
  orgId: string,
  query: RangeQuery & { bucket?: Bucket | undefined; locationId?: string | undefined },
  can: ReportContext['can'],
  now: Date,
): Promise<ReportContext> {
  // For the rest of this transaction. A report joins a year of rows: that fits in memory with a little more of it, and
  // compiling a query costs more than it saves at this size. A month of payments is looked up row by row: by default the
  // database expects that to be so slow that it reads every gym's invoices instead.
  await tx.execute(sql`select set_config('work_mem', '32MB', true), set_config('jit', 'off', true), set_config('random_page_cost', '2', true)`);
  const zone = await orgTimezone(tx, orgId);
  const range = resolveRange(query, localDate(now, zone));
  const own = await tx.select({ id: locations.id, timezone: locations.timezone }).from(locations).where(query.locationId ? eq(locations.id, query.locationId) : undefined);
  if (query.locationId && !own.length) throw badRequest('Unknown location');
  return reportContext({ tx, orgId, zone, now, range, bucket: chooseBucket(range, query.bucket), locations: own, everywhere: !query.locationId, can });
}

/** The headline figures of every report the caller may see: the dashboard and the summary email. */
export async function overviewTiles(ctx: ReportContext): Promise<Array<Tile & { report: ReportKey }>> {
  const found: Array<Tile & { report: ReportKey }> = [];
  for (const key of REPORT_KEYS) {
    if (!isReportAllowed(key, ctx.can)) continue;
    if (!reports[key].headline.length) continue;
    for (const tile of await tilesOf(reports[key], ctx, reports[key].headline)) found.push({ ...tile, report: key });
  }
  return found;
}

