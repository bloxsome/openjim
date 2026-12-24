import { asc, eq, sql, type SQL } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { locations } from '../db/schema.js';

/**
 * The time zone a gym's own dates are in (billing days, quiet hours, amounts
 * owed "on March 4"): that of its first location. Classes use the zone of the
 * location they are at.
 */
export async function orgTimezone(tx: Tx | Db, orgId: string): Promise<string> {
  const [location] = await tx.select({ timezone: locations.timezone }).from(locations).where(eq(locations.orgId, orgId)).orderBy(asc(locations.createdAt)).limit(1);
  return location?.timezone ?? 'UTC';
}

/** The same for a list. `orgId` is written out with its table, because Drizzle would bind an unqualified org_id to the inner one. */
export const orgTimezoneOf = (orgId: SQL) =>
  sql<string>`coalesce((select l.timezone from ${locations} l where l.org_id = ${orgId} order by l.created_at limit 1), 'UTC')`;
