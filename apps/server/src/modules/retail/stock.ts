import type { api } from '@openjim/contracts';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { invoices, locations, products, productVariants, saleReturns, sales, stockMovements, users } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { alreadySent, badRequest, conflict, notFound } from '../../lib/errors.js';
import type { InvoiceRow } from '../billing/invoices.js';
import { assertLocation } from '../schedule.service.js';

/**
 * The stock ledger. What is on hand is the sum of the movements and is stored
 * nowhere else, so it cannot disagree with them. Every movement is written by
 * `moveStock`, which locks the variants first: whoever comes second waits, and
 * then counts what the first one left.
 */

export type VariantRow = typeof productVariants.$inferSelect;
export type ProductRow = typeof products.$inferSelect;
type MovementInsert = typeof stockMovements.$inferInsert;
export type Move = Omit<MovementInsert, 'id' | 'orgId' | 'createdAt'>;
/** The member of staff doing it, and their gym. */
export type Who = { orgId: string; userId: string };

/** "M, black"; null for a product that comes in one kind only. */
export const variantName = (v: Pick<VariantRow, 'size' | 'color'>): string | null => [v.size, v.color].filter(Boolean).join(', ') || null;
/** "T-shirt (M, black)". */
export const itemName = (product: string, v: Pick<VariantRow, 'size' | 'color'>): string => (variantName(v) ? `${product} (${variantName(v)})` : product);

/** One variant at one location, as a key. */
export const placeKey = (variantId: string, locationId: string) => `${variantId} ${locationId}`;

/**
 * What is on hand of these variants (all of them when left out), per location that has ever had any. Summed variant by
 * variant, which keeps to the index on what is on hand; in one go over the ledger PostgreSQL reads all of the table.
 */
export function stockOnHand(tx: Tx, variantIds?: string[], locationId?: string) {
  const held = tx
    .select({ locationId: stockMovements.locationId, onHand: sql<number>`sum(${stockMovements.quantity})::int`.as('on_hand') })
    .from(stockMovements)
    .where(and(eq(stockMovements.variantId, productVariants.id), locationId ? eq(stockMovements.locationId, locationId) : undefined))
    .groupBy(stockMovements.locationId)
    .as('held');
  return tx
    .select({ variantId: productVariants.id, locationId: held.locationId, onHand: held.onHand })
    .from(productVariants)
    .crossJoinLateral(held)
    .where(variantIds && inArray(productVariants.id, variantIds));
}

/** Lock variants against any other change of their stock until the transaction ends. Always in the same order, so that two sales cannot deadlock. */
export function lockVariants(tx: Tx, variantIds: string[]) {
  return tx
    .select({ variant: productVariants, product: products })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(inArray(productVariants.id, [...new Set(variantIds)]))
    .orderBy(asc(productVariants.id))
    .for('no key update', { of: productVariants });
}

/**
 * Write movements. Refuses to take away more than there is, unless the product
 * may be oversold or this corrects the ledger to what was seen on the shelf.
 * Products that are not counted are passed over.
 */
export async function moveStock(tx: Tx, orgId: string, moves: Move[], limit: 'what is there' | 'none' = 'what is there'): Promise<void> {
  if (!moves.length) return;
  const locked = new Map((await lockVariants(tx, moves.map((m) => m.variantId))).map((r) => [r.variant.id, r]));
  const counted = moves.filter((m) => {
    const found = locked.get(m.variantId);
    if (!found) throw notFound('Product not found');
    return found.product.trackStock;
  });
  if (!counted.length) return;
  const left = new Map((await stockOnHand(tx, [...locked.keys()])).map((s) => [placeKey(s.variantId, s.locationId), s.onHand]));
  for (const move of counted) {
    const place = placeKey(move.variantId, move.locationId);
    const before = left.get(place) ?? 0;
    const after = before + move.quantity;
    left.set(place, after);
    const { variant, product } = locked.get(move.variantId)!;
    if (limit !== 'none' && move.quantity < 0 && after < 0 && !(move.kind === 'sold' && product.allowOversell)) throw outOfStock(itemName(product.name, variant), before);
  }
  await record(tx, orgId, counted);
}

async function record(tx: Tx, orgId: string, moves: Move[]): Promise<void> {
  await tx.insert(stockMovements).values(moves.map((m) => ({ ...m, orgId })));
  await emit(tx, orgId, 'stock.changed', { variantIds: [...new Set(moves.map((m) => m.variantId))], source: moves[0]!.source ?? null });
}

const outOfStock = (name: string, left: number) => conflict(left > 0 ? `Only ${left} left of ${name}` : `${name} is out of stock`);

/** Put back whatever a sale has taken out and not got back yet. */
async function putBack(tx: Tx, orgId: string, saleId: string, reason: string, byUserId: string | null): Promise<void> {
  const taken = await tx
    .select({ variantId: stockMovements.variantId, locationId: stockMovements.locationId, quantity: sql<number>`(-sum(${stockMovements.quantity}))::int` })
    .from(stockMovements)
    .where(eq(stockMovements.saleId, saleId))
    .groupBy(stockMovements.variantId, stockMovements.locationId)
    .having(sql`sum(${stockMovements.quantity}) < 0`);
  if (!taken.length) return;
  await lockVariants(tx, taken.map((t) => t.variantId));
  await record(tx, orgId, taken.map(({ variantId, locationId, quantity }) => ({ variantId, locationId, quantity, kind: 'returned', reason, saleId, byUserId })));
}

/** An open invoice for something sold over the counter will not be paid: nothing was sold after all. */
export async function releaseSale(tx: Tx, invoice: InvoiceRow): Promise<void> {
  const [sale] = await tx.select({ id: sales.id }).from(sales).where(eq(sales.invoiceId, invoice.id));
  if (!sale) return;
  await tx.update(invoices).set({ status: 'void', nextAttemptAt: null }).where(eq(invoices.id, invoice.id));
  await putBack(tx, invoice.orgId, sale.id, 'The payment did not go through', null);
  await emit(tx, invoice.orgId, 'sale.voided', { saleId: sale.id, invoiceId: invoice.id });
}

/**
 * The provider rejected the refund of a return, so the return counts for
 * nothing and staff can record it again. Takes out what it had put back, even
 * if some of that has been sold since.
 */
export async function undoReturn(tx: Tx, refund: { id: string; orgId: string }): Promise<void> {
  const restocked = await tx
    .select({ variantId: stockMovements.variantId, locationId: stockMovements.locationId, saleId: stockMovements.saleId, quantity: stockMovements.quantity })
    .from(saleReturns)
    .innerJoin(stockMovements, and(eq(stockMovements.requestId, saleReturns.requestId), eq(stockMovements.saleId, saleReturns.saleId)))
    .where(eq(saleReturns.refundId, refund.id));
  if (!restocked.length) return;
  await lockVariants(tx, restocked.map((m) => m.variantId));
  const reason = 'The refund was rejected, so the return does not count';
  await record(tx, refund.orgId, restocked.map(({ variantId, locationId, saleId, quantity }) => ({ variantId, locationId, saleId, quantity: -quantity, kind: 'adjusted', reason })));
}

// By hand ------------------------------------------------------------------------

type StockChange = z.infer<typeof api.StockChangeBody>;

/** The movements a change by hand comes to. */
function movesOf(change: StockChange) {
  const { locationId } = change;
  if (change.kind === 'adjust') return [{ kind: 'adjusted' as const, variantId: change.variantId, locationId, quantity: change.quantity }];
  if (change.kind === 'receive') return change.lines.map((line) => ({ ...line, kind: 'received' as const, locationId }));
  return change.lines.flatMap(({ variantId, quantity }) => [
    { kind: 'transferred' as const, variantId, locationId, quantity: -quantity },
    { kind: 'transferred' as const, variantId, locationId: change.toLocationId, quantity },
  ]);
}

/** Movements as one text, whatever order they come in, to tell whether two changes are the same. */
const inWords = (moves: Pick<Move, 'kind' | 'variantId' | 'locationId' | 'quantity' | 'reason'>[]): string =>
  JSON.stringify(moves.map((m) => [m.kind, m.variantId, m.locationId, m.quantity, m.reason ?? null].join(' ')).sort());

export async function changeStock(tx: Tx, orgId: string, userId: string, change: StockChange): Promise<void> {
  const { requestId, locationId } = change;
  const moves = movesOf(change).map((m) => ({ ...m, requestId, byUserId: userId, reason: change.reason ?? null }));
  // Held until this is committed, so that the same request sent twice at once is seen the second time.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${requestId}, 0))`);
  const earlier = await tx.select().from(stockMovements).where(eq(stockMovements.requestId, requestId));
  if (earlier.length) {
    if (inWords(earlier) !== inWords(moves)) throw alreadySent();
    return;
  }

  await assertLocation(tx, locationId);
  const variantIds = change.kind === 'adjust' ? [change.variantId] : change.lines.map((l) => l.variantId);
  if (new Set(variantIds).size !== variantIds.length) throw badRequest('Each product can be listed once');
  const uncounted = (await lockVariants(tx, variantIds)).find((r) => !r.product.trackStock);
  if (uncounted) throw conflict(`The stock of ${uncounted.product.name} is not counted`);
  if (change.kind === 'transfer') {
    if (change.toLocationId === locationId) throw badRequest('Choose two different locations');
    await assertLocation(tx, change.toLocationId);
  }
  await moveStock(tx, orgId, moves);
}

/** The ledger, newest first. */
export async function listMovements(tx: Tx, where: SQL | undefined, limit: number, offset: number) {
  const rows = await tx
    .select({ m: stockMovements, variant: productVariants, product: products.name, location: locations.name, by: users.name })
    .from(stockMovements)
    .innerJoin(productVariants, eq(productVariants.id, stockMovements.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(locations, eq(locations.id, stockMovements.locationId))
    .leftJoin(users, eq(users.id, stockMovements.byUserId))
    .where(where)
    .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
    .limit(limit)
    .offset(offset);
  return rows.map(({ m, variant, product, location, by }) => ({
    id: m.id,
    variantId: m.variantId,
    productName: product,
    variantName: variantName(variant),
    location: { id: m.locationId, name: location },
    kind: m.kind,
    quantity: m.quantity,
    reason: m.reason,
    saleId: m.saleId,
    source: m.source,
    by,
    createdAt: m.createdAt.toISOString(),
  }));
}
