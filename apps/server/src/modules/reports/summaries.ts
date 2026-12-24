import { and, eq } from 'drizzle-orm';
import type { Config } from '../../config.js';
import { effectivePermissions } from '../../auth.js';
import type { Database, Tx } from '../../db/client.js';
import { orgMembers, reportSummaries, roles, users } from '../../db/schema.js';
import { formatAmount } from '../../lib/format.js';
import { addDays, localDate, localTime, weekdayOf } from '../../lib/time.js';
import type { Messenger } from '../messaging/messenger.js';
import { orgTimezone } from '../timezone.js';
import { openReport, overviewTiles } from './overview.js';
import { addMonths, previousRange, type DateRange } from './range.js';
import type { Tile } from './report.js';

export type SummaryFrequency = (typeof reportSummaries.$inferSelect)['frequency'];

/** By now the last evening's check-ins and payments are in, and the day has not begun. */
const SEND_FROM = '07:00';

/** The latest week (Monday to Sunday) or calendar month that is over. */
export function latestPeriod(frequency: SummaryFrequency, today: string): DateRange {
  if (frequency === 'monthly') {
    const first = `${today.slice(0, 7)}-01`;
    return { from: addMonths(first, -1), to: addDays(first, -1) };
  }
  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  return { from: addDays(monday, -7), to: addDays(monday, -1) };
}

export async function getSummary(tx: Tx, userId: string): Promise<SummaryFrequency | null> {
  const [row] = await tx.select({ frequency: reportSummaries.frequency }).from(reportSummaries).where(eq(reportSummaries.userId, userId));
  return row?.frequency ?? null;
}

/** Start, change or stop someone's own summary. The first one is about the week or month that is running now. */
export async function setSummary(tx: Tx, orgId: string, userId: string, frequency: SummaryFrequency | null, now: Date): Promise<void> {
  if ((await getSummary(tx, userId)) === frequency) return;
  if (!frequency) {
    await tx.delete(reportSummaries).where(eq(reportSummaries.userId, userId));
    return;
  }
  const coveredTo = latestPeriod(frequency, localDate(now, await orgTimezone(tx, orgId))).to;
  await tx
    .insert(reportSummaries)
    .values({ orgId, userId, frequency, coveredTo })
    .onConflictDoUpdate({ target: [reportSummaries.orgId, reportSummaries.userId], set: { frequency, coveredTo } });
}

const formatDate = (date: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
const formatRange = ({ from, to }: DateRange) => `${formatDate(from)} to ${formatDate(to)}`;

function formatValue(tile: Tile, value: number | null): string {
  if (value === null) return 'none';
  if (tile.unit === 'money') return formatAmount(value, tile.currency!);
  if (tile.unit === 'percent') return `${(value * 100).toFixed(1)}%`;
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value);
}

const describe = (tile: Tile) => `${tile.label}: ${formatValue(tile, tile.value)} (before: ${formatValue(tile, tile.previous)})`;

interface SummaryDeps {
  db: Database;
  messenger: Messenger;
  config: Pick<Config, 'publicWebUrl'>;
}

/** Send one person the summary they are due, if any. The row is locked and checked again, so running twice sends once. */
export async function sendSummary({ db, messenger, config }: SummaryDeps, orgId: string, userId: string, now: Date): Promise<boolean> {
  return db.withOrg(orgId, async (tx) => {
    const [row] = await tx.select().from(reportSummaries).where(eq(reportSummaries.userId, userId)).for('update', { skipLocked: true });
    if (!row) return false;
    const zone = await orgTimezone(tx, orgId);
    const today = localDate(now, zone);
    const period = latestPeriod(row.frequency, today);
    if (period.to <= row.coveredTo || (today === addDays(period.to, 1) && localTime(now, zone) < SEND_FROM)) return false;
    await tx.update(reportSummaries).set({ coveredTo: period.to }).where(eq(reportSummaries.userId, userId));

    // The role as it is today decides what the email shows.
    const [reader] = await tx
      .select({ name: users.name, email: users.email, role: roles })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .innerJoin(roles, eq(roles.id, orgMembers.roleId))
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)));
    const permissions = new Set(reader ? effectivePermissions(reader.role) : []);
    const ctx = await openReport(tx, orgId, period, (p) => permissions.has(p), now);
    const tiles = await overviewTiles(ctx);
    if (!reader || !tiles.length) return false;

    await messenger.enqueue(tx, orgId, {
      template: { key: 'report.summary' },
      to: { address: reader.email, name: reader.name },
      data: {
        summary: {
          period: formatRange(ctx.range),
          previous: formatRange(previousRange(ctx.range)),
          figures: tiles.map(describe).join('\n'),
        },
        link: { url: `${config.publicWebUrl}/reports?from=${period.from}&to=${period.to}` },
      },
      key: `report.summary:${userId}:${row.frequency}:${period.to}`,
    });
    return true;
  });
}
