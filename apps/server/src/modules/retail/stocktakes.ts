import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { locations, stocktakeCounts, stocktakes, users } from '../../db/schema.js';
import { conflict, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { assertLocation } from '../schedule.service.js';
import { itemName, lockVariants, moveStock, stockOnHand } from './stock.js';

export async function listStocktakes(tx: Tx, where?: SQL) {
  const rows = await tx
    .select({
      s: stocktakes,
      location: locations.name,
      startedBy: users.name,
      counted: sql<number>`(select count(*)::int from ${stocktakeCounts} c where c.stocktake_id = stocktakes.id)`,
    })
    .from(stocktakes)
    .innerJoin(locations, eq(locations.id, stocktakes.locationId))
    .leftJoin(users, eq(users.id, stocktakes.startedByUserId))
    .where(where)
    .orderBy(desc(stocktakes.createdAt))
    .limit(100);
  return rows.map(({ s, location, startedBy, counted }) => ({
    id: s.id,
    location: { id: s.locationId, name: location },
    status: s.status,
    startedBy,
    createdAt: s.createdAt.toISOString(),
    finishedAt: s.finishedAt?.toISOString() ?? null,
    countedVariants: counted,
  }));
}

export async function stocktakeDetail(tx: Tx, stocktakeId: string) {
  const [stocktake] = await listStocktakes(tx, eq(stocktakes.id, stocktakeId));
  if (!stocktake) throw notFound('Stocktake not found');
  const counts = await tx
    .select({ variantId: stocktakeCounts.variantId, counted: stocktakeCounts.counted, expected: stocktakeCounts.expected })
    .from(stocktakeCounts)
    .where(eq(stocktakeCounts.stocktakeId, stocktakeId));
  return { ...stocktake, counts };
}

export async function startStocktake(tx: Tx, orgId: string, userId: string, locationId: string): Promise<string> {
  await assertLocation(tx, locationId);
  try {
    const [stocktake] = await tx.insert(stocktakes).values({ orgId, locationId, startedByUserId: userId }).returning();
    return stocktake!.id;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('A stocktake is already under way at this location');
    throw err;
  }
}

async function lockOpen(tx: Tx, stocktakeId: string) {
  const [stocktake] = await tx.select().from(stocktakes).where(eq(stocktakes.id, stocktakeId)).for('update');
  if (!stocktake) throw notFound('Stocktake not found');
  if (stocktake.status !== 'open') throw conflict(`This stocktake is ${stocktake.status}`);
  return stocktake;
}

/** Write down how many there are, next to what the ledger says at this moment. Selling can go on: only the difference counts. */
export async function count(tx: Tx, orgId: string, userId: string, stocktakeId: string, variantId: string, counted: number | null): Promise<void> {
  const { locationId } = await lockOpen(tx, stocktakeId);
  const [row] = await lockVariants(tx, [variantId]);
  if (!row) throw notFound('Product not found');
  if (!row.product.trackStock) throw conflict(`The stock of ${itemName(row.product.name, row.variant)} is not counted`);
  if (counted === null) {
    await tx.delete(stocktakeCounts).where(and(eq(stocktakeCounts.stocktakeId, stocktakeId), eq(stocktakeCounts.variantId, variantId)));
    return;
  }
  const [stock] = await stockOnHand(tx, [variantId], locationId);
  const values = { counted, expected: stock?.onHand ?? 0, countedByUserId: userId, countedAt: new Date() };
  await tx
    .insert(stocktakeCounts)
    .values({ orgId, stocktakeId, variantId, ...values })
    .onConflictDoUpdate({ target: [stocktakeCounts.stocktakeId, stocktakeCounts.variantId], set: values });
}

/** Correct the ledger by what the counts differed from it, or drop the counts. What was not counted stays as it is. */
export async function endStocktake(tx: Tx, orgId: string, userId: string, stocktakeId: string, status: 'finished' | 'canceled', now: Date): Promise<void> {
  const { locationId } = await lockOpen(tx, stocktakeId);
  await tx.update(stocktakes).set({ status, finishedAt: now, finishedByUserId: userId }).where(eq(stocktakes.id, stocktakeId));
  if (status === 'canceled') return;
  const counts = await tx.select().from(stocktakeCounts).where(eq(stocktakeCounts.stocktakeId, stocktakeId));
  await moveStock(
    tx,
    orgId,
    counts
      .filter((c) => c.counted !== c.expected)
      .map((c) => ({ variantId: c.variantId, locationId, kind: 'adjusted', quantity: c.counted - c.expected, reason: 'Stocktake', stocktakeId, byUserId: userId })),
    'none',
  );
}
