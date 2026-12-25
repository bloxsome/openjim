import { randomUUID } from 'node:crypto';
import { CommerceRefusedError, type OutsideSale, type StockCount } from '@openjim/provider-kit';
import { and, eq, gt, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { commerceConnections, commerceLinks, commerceStock, commerceVariants, products, productVariants, stockMovements } from '../../db/schema.js';
import { itemName, lockVariants, moveStock, placeKey, stockOnHand, type Move } from '../retail/stock.js';
import { holdSettings, type LocationRow, type Sync } from './connection.js';
import { Findings, note } from './log.js';

/**
 * Two ledgers of the same shelf. Both change while the other does not look, so
 * neither count can simply be copied over the other: that would undo a sale.
 *
 * For every variant at every location, `commerce_stock.agreed` is the count
 * both sides had when they last agreed. What the ledger here has moved since is
 * sent to the other side as a change, not as a count, and what the count there
 * has moved since is written into the ledger here. Sales and returns count on
 * both sides. Everything else (a delivery, a new count, a loss) counts on the
 * side that keeps the stock, and is put back on the other.
 *
 * Nothing here depends on being told, or on being told once or in order. A
 * change is sent under a key that was stored before, a sale is written down
 * under the other side's id for it, and `revision` keeps what was read before
 * a change from being applied after it.
 */

type StockRow = typeof commerceStock.$inferSelect;

interface Place {
  productId: string;
  variantId: string;
  externalId: string;
  name: string;
  location: LocationRow;
}

/** How far back to look again for sales that were listed late. */
const OVERLAP_MS = 3_600_000;

/** Returns true when something moved meanwhile, so that it is worth looking again at once. */
export async function syncStock(sync: Sync, now: Date): Promise<boolean> {
  const { db, provider, connection, locations } = sync;
  const { orgId } = connection;
  const findings = new Findings(db, orgId, 'stock');
  const places = await db.withOrg(orgId, (tx) => countedPlaces(tx, locations));
  if (!places.length) {
    await findings.done(now);
    return false;
  }

  // What was sent before and not answered comes first. Until it is known, the count there cannot be read right.
  const unanswered = await db.withOrg(orgId, (tx) => tx.select().from(commerceStock).where(isNotNull(commerceStock.sending)));
  for (const place of places) {
    const row = unanswered.find((r) => r.variantId === place.variantId && r.locationId === place.location.locationId);
    if (row) await send(sync, place, row, findings);
  }

  const rows = await db.withOrg(orgId, (tx) => tx.select().from(commerceStock));
  const rowOf = new Map(rows.map((r) => [placeKey(r.variantId, r.locationId), r]));
  const variantIds = [...new Set(places.map((p) => p.externalId))];
  const locationIds = locations.map((l) => l.externalId);
  const since = new Date((connection.salesSeenUntil ?? now).getTime() - OVERLAP_MS);

  // A sale between two requests is in one answer and not in the other. Asking for the sales before and after the counts shows which places that is true of.
  const before = await provider.listSales(orgId, variantIds, locationIds, since);
  const counts = new Map((await provider.readStock(orgId, variantIds, locationIds)).map((c) => [placeKey(c.variantId, c.locationId), c]));
  const sales = await provider.listSales(orgId, variantIds, locationIds, since);
  const seen = new Set(before.map((s) => s.id));
  const busy = new Set(sales.filter((s) => !seen.has(s.id)).map((s) => placeKey(s.variantId, s.locationId)));
  const salesAt = Map.groupBy(sales, (s) => placeKey(s.variantId, s.locationId));

  let unsettled = false;
  for (const place of places) {
    const there = placeKey(place.externalId, place.location.externalId);
    if (busy.has(there)) {
      unsettled = true;
      continue;
    }
    await sync.stillWorking();
    const row = rowOf.get(placeKey(place.variantId, place.location.locationId));
    const outcome = await compare(sync, place, { read: row, count: counts.get(there), sales: salesAt.get(there) ?? [] }, now);
    if (outcome === 'overtaken') unsettled = true;
    else if (outcome === 'not whole') {
      const message = `The stock of ${place.name} at ${place.location.externalName} in ${provider.displayName} is not a whole number. Count it again there.`;
      await findings.raise({ key: `stock:${place.variantId}:${place.location.locationId}`, message, subject: place.name, productId: place.productId, actions: ['exclude'] });
    } else if (outcome) await send(sync, place, outcome, findings);
  }
  await findings.done(now);
  // Only once every sale up to then has been dealt with.
  if (!unsettled && sales.length) {
    const newest = new Date(Math.max(...sales.map((s) => s.at.getTime())));
    await db.withOrg(orgId, (tx) =>
      tx.update(commerceConnections).set({ salesSeenUntil: newest }).where(and(eq(commerceConnections.settingsId, connection.settingsId), sql`coalesce(${commerceConnections.salesSeenUntil}, '-infinity') < ${newest}`)),
    );
  } else if (!connection.salesSeenUntil) {
    await db.withOrg(orgId, (tx) => tx.update(commerceConnections).set({ salesSeenUntil: now }).where(isNull(commerceConnections.salesSeenUntil)));
  }
  return unsettled;
}

/** Every linked variant whose stock is counted, at every linked location. What is counted no longer starts from nothing when it is again. */
async function countedPlaces(tx: Tx, locations: LocationRow[]): Promise<Place[]> {
  const variants = await tx
    .select({ variant: productVariants, product: products.name, externalId: commerceVariants.externalId })
    .from(commerceVariants)
    .innerJoin(commerceLinks, eq(commerceLinks.id, commerceVariants.linkId))
    .innerJoin(productVariants, eq(productVariants.id, commerceVariants.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(commerceLinks.state, 'linked'), eq(products.trackStock, true)))
    .orderBy(productVariants.id);
  const ids = variants.map((v) => v.variant.id);
  await tx.delete(commerceStock).where(ids.length ? notInArray(commerceStock.variantId, ids) : undefined);
  return variants.flatMap(({ variant, product, externalId }) => locations.map((location) => ({ productId: variant.productId, variantId: variant.id, externalId, name: itemName(product, variant), location })));
}

const at = (place: Place) => and(eq(commerceStock.variantId, place.variantId), eq(commerceStock.locationId, place.location.locationId));

/** What one look found of a place: the row as it was read here, and the count and the sales there. */
interface Seen {
  read: StockRow | undefined;
  count: StockCount | undefined;
  sales: OutsideSale[];
}

/** A count that never was is a count of none. */
const quantityOf = (count: StockCount | undefined) => count?.quantity ?? 0;

/** Bring one place up to date with the count there. Answers with the row when a change has to be sent. */
async function compare(sync: Sync, place: Place, seen: Seen, now: Date): Promise<StockRow | 'overtaken' | 'not whole' | undefined> {
  const { db, connection } = sync;
  const { orgId } = connection;
  const { variantId, location } = place;
  const { locationId } = location;
  const { read, count, sales } = seen;
  return db.withOrg(orgId, async (tx) => {
    await holdSettings(tx, connection);
    await lockVariants(tx, [variantId]);
    const [row] = await tx.select().from(commerceStock).where(at(place)).for('update');
    if (row?.revision !== read?.revision || row?.sending) return 'overtaken';
    if ((count && !Number.isInteger(count.quantity)) || sales.some((s) => !Number.isInteger(s.quantity))) {
      await tx.delete(commerceStock).where(at(place));
      return 'not whole';
    }
    // A count that has gone missing, or is older than one seen before, says nothing.
    if (row?.seenAt && (!count || count.asOf < row.seenAt)) return;
    const outside = quantityOf(count);
    const [level] = await stockOnHand(tx, [variantId], locationId);
    const before = level?.onHand ?? 0;
    const { moves, salesAfter } = row ? await sinceAgreed(tx, sync, place, row, seen) : firstLook(sync, place, before, seen);
    // What is there now has been sold or found, whatever the ledger said.
    await moveStock(tx, orgId, moves, 'none');

    const sending = before + moves.reduce((sum, m) => sum + m.quantity, 0) - outside;
    const next = {
      agreed: outside,
      seenAt: count?.asOf ?? null,
      salesAfter,
      ...(sending
        ? { sending, sendingAs: await meaningOf(tx, sending, place, row), sendingKey: randomUUID(), sendingSince: now }
        : { sending: null, sendingAs: null, sendingKey: null, sendingSince: null }),
    };
    if (row && !sending && row.agreed === outside && row.seenAt?.getTime() === next.seenAt?.getTime()) return;
    const [saved] = await tx
      .insert(commerceStock)
      .values({ orgId, variantId, locationId, ...next })
      .onConflictDoUpdate({ target: [commerceStock.orgId, commerceStock.variantId, commerceStock.locationId], set: { ...next, revision: sql`${commerceStock.revision} + 1` } })
      .returning();
    return sending ? saved : undefined;
  });
}

/** What the ledger here has to take over, and from when on a sale there is news. */
interface CaughtUp {
  moves: Move[];
  salesAfter: Date;
}

/** What happened there since both sides agreed: its sales that are not written down here yet, and whatever else moved the count. */
async function sinceAgreed(tx: Tx, { provider, connection }: Sync, place: Place, row: StockRow, { count, sales }: Seen): Promise<CaughtUp> {
  const there = provider.displayName;
  const common = { variantId: place.variantId, locationId: place.location.locationId, source: provider.id };
  const moves: Move[] = [];
  let sold = 0;
  const fresh = sales.filter((s) => s.at > row.salesAfter);
  const known = fresh.length
    ? await tx
        .select({ id: stockMovements.externalId })
        .from(stockMovements)
        .where(and(eq(stockMovements.source, provider.id), inArray(stockMovements.externalId, fresh.map((s) => s.id))))
    : [];
  for (const s of fresh) {
    if (!s.quantity || known.some((k) => k.id === s.id)) continue;
    sold += s.quantity;
    moves.push({ ...common, kind: s.quantity < 0 ? 'sold' : 'returned', quantity: s.quantity, externalId: s.id });
  }
  // What moved the count there and was no sale.
  const rest = quantityOf(count) - row.agreed - sold;
  if (rest && connection.owner === 'outside') moves.push({ ...common, kind: 'adjusted', quantity: rest, reason: `Changed in ${there}` });
  else if (rest) {
    const message = `Someone changed the stock of ${place.name} at ${place.location.externalName} in ${there} by ${signed(rest)}. It was changed back, because the stock is kept in OpenJim.`;
    await note(tx, connection.orgId, 'stock', message, { productId: place.productId });
  }
  return { moves, salesAfter: row.salesAfter };
}

/** The first look. Every sale up to now is in the count already. */
function firstLook({ provider, connection }: Sync, place: Place, onHand: number, { count, sales }: Seen): CaughtUp {
  const salesAfter = new Date(Math.max(0, count?.asOf.getTime() ?? 0, ...sales.map((s) => s.at.getTime())));
  const rest = quantityOf(count) - onHand;
  if (!rest || connection.owner !== 'outside') return { moves: [], salesAfter };
  const taken: Move = { variantId: place.variantId, locationId: place.location.locationId, source: provider.id, kind: 'adjusted', quantity: rest, reason: `Taken over from ${provider.displayName}` };
  return { moves: [taken], salesAfter };
}

const signed = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);

/** Whether a change is what was sold or taken back at OpenJim's till, for the other side's own history. The count is the same either way. */
async function meaningOf(tx: Tx, quantity: number, { variantId, location }: Place, row: StockRow | undefined): Promise<'sold' | 'returned' | 'corrected'> {
  if (!row?.seenAt) return 'corrected';
  const [till] = await tx
    .select({ quantity: sql<number>`coalesce(sum(${stockMovements.quantity}), 0)::int` })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.variantId, variantId),
        eq(stockMovements.locationId, location.locationId),
        isNotNull(stockMovements.saleId),
        gt(stockMovements.createdAt, row.seenAt),
      ),
    );
  if (till!.quantity !== quantity) return 'corrected';
  return quantity < 0 ? 'sold' : 'returned';
}

/** Send a change that is written down. Without an answer it stays written down, and the whole sync is tried again. */
async function send(sync: Sync, place: Place, row: StockRow, findings: Findings): Promise<void> {
  const { db, provider, connection } = sync;
  const { orgId } = connection;
  const { externalId, location } = place;
  await sync.stillWorking();
  let count: StockCount | undefined;
  let refused: CommerceRefusedError | undefined;
  try {
    count = await provider.changeStock(orgId, {
      key: row.sendingKey!,
      variantId: externalId,
      locationId: location.externalId,
      quantity: row.sending!,
      as: row.sendingAs!,
      firstSentAt: row.sendingSince!,
    });
  } catch (err) {
    if (!(err instanceof CommerceRefusedError)) throw err;
    refused = err;
  }
  await db.withOrg(orgId, (tx) =>
    tx
      .update(commerceStock)
      .set({
        // A refused change was not made. The next look finds the same difference and offers it again.
        ...(refused ? {} : { agreed: sql`${commerceStock.agreed} + ${commerceStock.sending}` }),
        ...(count ? { seenAt: count.asOf } : {}),
        revision: sql`${commerceStock.revision} + 1`,
        sending: null,
        sendingAs: null,
        sendingKey: null,
        sendingSince: null,
      })
      .where(and(at(place), eq(commerceStock.sendingKey, row.sendingKey!))),
  );
  if (refused) {
    const message = `The stock of ${place.name} at ${location.externalName} could not be changed in ${provider.displayName}. ${refused.message}`;
    await findings.raise({ key: `stock:${place.variantId}:${location.locationId}`, message, subject: place.name, productId: place.productId, actions: ['exclude'] });
  }
}
