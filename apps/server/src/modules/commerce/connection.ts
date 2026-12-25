import type { CommerceProvider, CommerceRegistry } from '@openjim/provider-kit';
import { and, eq, sql } from 'drizzle-orm';
import type { Database, Tx } from '../../db/client.js';
import { commerceConnections, commerceLocations } from '../../db/schema.js';

export interface CommerceDeps {
  db: Database;
  commerce: CommerceRegistry;
  log: { info(obj: object, msg: string): void; error(obj: object, msg: string): void };
}

/** What a provider calls itself. One this server no longer has goes by its id. */
export const displayNameOf = (commerce: CommerceRegistry) => (id: string) => commerce.find(id)?.displayName ?? id;

export type Connection = typeof commerceConnections.$inferSelect;
export type LocationRow = typeof commerceLocations.$inferSelect;

/** Everything one sync works with. */
export interface Sync {
  db: Database;
  provider: CommerceProvider;
  connection: Connection;
  locations: LocationRow[];
  /** Called between requests, so that a long sync is not taken for a dead one. */
  stillWorking(): Promise<void>;
}

/** The settings have been changed since the sync began. What it was about to write may be wrong now. */
export class OutdatedSync extends Error {}

/** Keep the settings as they are until this transaction ends. */
export async function holdSettings(tx: Tx, { orgId, settingsId }: Connection): Promise<void> {
  const [current] = await tx
    .select({ orgId: commerceConnections.orgId })
    .from(commerceConnections)
    .where(and(eq(commerceConnections.orgId, orgId), eq(commerceConnections.settingsId, settingsId)))
    .for('share');
  if (!current) throw new OutdatedSync();
}

const soon = (column: typeof commerceConnections.stockDueAt) => sql`coalesce(${column}, now())`;

/** Look at the other side soon. While it does not answer, this waits for the next attempt with everything else. */
export async function lookSoon(tx: Tx, what: { catalogue?: boolean; stock?: boolean }): Promise<void> {
  await tx.update(commerceConnections).set({
    ...(what.catalogue ? { catalogueDueAt: soon(commerceConnections.catalogueDueAt) } : {}),
    ...(what.stock ? { stockDueAt: soon(commerceConnections.stockDueAt) } : {}),
  });
}

/** Someone asked for it, so now, whatever happened before. */
export async function lookNow(tx: Tx): Promise<void> {
  await tx.update(commerceConnections).set({ catalogueDueAt: sql`now()`, stockDueAt: sql`now()` });
}

export const connectionOf = async (tx: Tx): Promise<Connection | undefined> => (await tx.select().from(commerceConnections))[0];
