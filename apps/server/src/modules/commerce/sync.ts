import { CommerceAccessError } from '@openjim/provider-kit';
import { and, eq, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { EventSubscriber } from '../../events/subscribers.js';
import { commerceConnections, commerceLocations, commerceLog } from '../../db/schema.js';
import { syncCatalogue } from './catalogue.js';
import { lookSoon, OutdatedSync, type CommerceDeps, type Connection } from './connection.js';
import { Findings } from './log.js';
import { syncStock } from './stock.js';

/** A sync that has shown no sign of life for this long is taken for dead. */
const LEASE_MS = 5 * 60_000;
const MINUTE = 60_000;
/** One failure is a hiccup. From this many in a row on, staff hear of it. */
const TELL_AFTER = 3;

const later = (from: Date, ms: number) => new Date(from.getTime() + ms);

interface Claim {
  connection: Connection;
  catalogue: boolean;
  stock: boolean;
}

/** Take the next gym whose other side has to be looked at. `orgId` narrows it to one. */
async function claim({ db }: CommerceDeps, now: Date, orgId?: string): Promise<Claim | undefined> {
  const { catalogueDueAt, stockDueAt, syncingUntil } = commerceConnections;
  return db.system.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(commerceConnections)
      .where(
        and(
          or(isNull(syncingUntil), lt(syncingUntil, now)),
          // Whoever left the lease behind had taken the marks away already.
          or(isNotNull(syncingUntil), lte(catalogueDueAt, now), lte(stockDueAt, now)),
          orgId ? eq(commerceConnections.orgId, orgId) : undefined,
        ),
      )
      .orderBy(sql`least(${catalogueDueAt}, ${stockDueAt}) nulls first`)
      .limit(1)
      .for('update', { skipLocked: true });
    if (!found) return undefined;
    const died = found.syncingUntil !== null;
    const isDue = (at: Date | null) => died || (at !== null && at <= now);
    const catalogue = isDue(found.catalogueDueAt);
    // New links need their counts compared.
    const stock = catalogue || isDue(found.stockDueAt);
    // Taken away before looking, so that whatever changes from here on is looked at again.
    const [connection] = await tx
      .update(commerceConnections)
      .set({ syncingUntil: later(now, LEASE_MS), ...(catalogue ? { catalogueDueAt: null } : {}), ...(stock ? { stockDueAt: null } : {}) })
      .where(eq(commerceConnections.orgId, found.orgId))
      .returning();
    return { connection: connection!, catalogue, stock };
  });
}

/** Look at one gym's other side, if any is due. Returns how many were looked at, so it can be called until nothing is left. */
export async function syncNext(deps: CommerceDeps, now = new Date(), orgId?: string): Promise<number> {
  const claimed = await claim(deps, now, orgId);
  if (!claimed) return 0;
  const { db } = deps;
  const { connection, catalogue, stock } = claimed;
  const provider = deps.commerce.find(connection.provider);
  const mine = and(eq(commerceConnections.orgId, connection.orgId), eq(commerceConnections.settingsId, connection.settingsId));
  const started = Date.now();
  let renewed = started;
  try {
    if (!provider) throw new CommerceAccessError(`This server can no longer connect to ${connection.provider}.`);
    const linked = await db.withOrg(connection.orgId, (tx) => tx.select().from(commerceLocations));
    const sync = {
      db,
      provider,
      connection,
      locations: linked,
      async stillWorking() {
        if (Date.now() - renewed < MINUTE) return;
        renewed = Date.now();
        await db.system.update(commerceConnections).set({ syncingUntil: later(now, renewed - started + LEASE_MS) }).where(mine);
      },
    };
    if (catalogue) {
      const account = await provider.readAccount(connection.orgId);
      if (account.accountId !== connection.accountId) {
        throw new CommerceAccessError(`The keys now belong to another ${provider.displayName} account, so nothing is kept alike. Enter the keys of the first account, or disconnect and connect the new one.`);
      }
      const findings = new Findings(db, connection.orgId, 'connection', ['connection']);
      for (const l of linked) {
        if (account.locations.some((a) => a.id === l.externalId && a.active)) continue;
        await findings.raise({ key: `location:${l.externalId}`, message: `${l.externalName} is closed in ${provider.displayName}. Choose another one for it in the settings.`, actions: [] });
      }
      await findings.done(now);
      await syncCatalogue(sync, now);
    }
    const again = stock && (await syncStock(sync, now));
    await db.system
      .update(commerceConnections)
      .set({
        syncingUntil: null,
        failedAttempts: 0,
        lastSyncedAt: now,
        ...(catalogue ? { catalogueCheckedAt: now } : {}),
        ...(again ? { stockDueAt: sql`coalesce(${commerceConnections.stockDueAt}, ${now})` } : {}),
      })
      .where(mine);
    await db.withOrg(connection.orgId, (tx) =>
      tx.update(commerceLog).set({ resolvedAt: now }).where(and(eq(commerceLog.problemKey, 'connection'), isNull(commerceLog.resolvedAt))),
    );
  } catch (err) {
    // The new settings are due already, and this sync's lease went with the old ones.
    if (err instanceof OutdatedSync) return 1;
    await failed(deps, claimed, err, now, provider?.displayName ?? connection.provider);
  }
  return 1;
}

async function failed(deps: CommerceDeps, { connection, catalogue }: Claim, err: unknown, now: Date, there: string): Promise<void> {
  const { orgId, settingsId } = connection;
  const access = err instanceof CommerceAccessError;
  const attempts = connection.failedAttempts + 1;
  const next = later(now, access ? 60 * MINUTE : Math.min(15, 2 ** (attempts - 1)) * MINUTE);
  deps.log.error({ err, orgId, attempts }, 'could not keep a gym’s products and stock alike with its other till');
  const [still] = await deps.db.system
    .update(commerceConnections)
    .set({ syncingUntil: null, failedAttempts: attempts, stockDueAt: next, ...(catalogue ? { catalogueDueAt: next } : {}) })
    .where(and(eq(commerceConnections.orgId, orgId), eq(commerceConnections.settingsId, settingsId)))
    .returning();
  if (!still || (!access && attempts < TELL_AFTER)) return;
  const message = access ? err.message : `Products and stock could not be compared with ${there} ${attempts} times in a row. It is tried again every few minutes, and nothing is lost meanwhile.`;
  await new Findings(deps.db, orgId, 'connection').raise({ key: 'connection', message, actions: [] });
}

/** Changes made here that the other side has to hear of. What came from there is known there. */
export function commerceSubscriber({ db }: Pick<CommerceDeps, 'db'>): EventSubscriber {
  return {
    name: 'commerce-sync',
    events: ['product.created', 'product.updated', 'stock.changed'],
    async handle(event) {
      const stock = event.type === 'stock.changed';
      if (stock && 'source' in event.payload && event.payload.source) return;
      await db.withOrg(event.orgId, async (tx) => {
        const [connection] = await tx.select({ owner: commerceConnections.owner }).from(commerceConnections);
        if (connection && (stock || connection.owner === 'openjim')) await lookSoon(tx, stock ? { stock } : { catalogue: true });
      });
    },
  };
}

/** Webhooks get lost, and some changes are not reported at all, so everything is compared now and then without being told. */
export async function lookAgain({ db }: Pick<CommerceDeps, 'db'>, now: Date): Promise<void> {
  const { catalogueDueAt, stockDueAt, catalogueCheckedAt } = commerceConnections;
  await db.system.update(commerceConnections).set({ stockDueAt: sql`coalesce(${stockDueAt}, ${now})` });
  await db.system
    .update(commerceConnections)
    .set({ catalogueDueAt: now })
    .where(and(isNull(catalogueDueAt), lt(catalogueCheckedAt, later(now, -55 * MINUTE))));
  await db.system.delete(commerceLog).where(
    and(
      lt(commerceLog.createdAt, later(now, -90 * 24 * 60 * MINUTE)),
      or(isNull(commerceLog.problemKey), isNotNull(commerceLog.resolvedAt)),
    ),
  );
}
