import type { api } from '@openjim/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { commerceConnections, commerceLinks, commerceLocations, commerceVariants, products, productVariants } from '../../db/schema.js';
import { conflict } from '../../lib/errors.js';
import { listProducts } from '../retail/catalogue.js';
import { itemName } from '../retail/stock.js';

/**
 * While another till owns the products and stock, what it decides cannot be
 * changed here: the change would be gone with the next sync. Gyms without one
 * pass through all of this untouched.
 */

/** The products whose names, prices and counts are decided elsewhere, with the outside system's id. */
export async function keptElsewhere(tx: Tx): Promise<Map<string, string>> {
  const rows = await tx
    .select({ productId: commerceLinks.productId, provider: commerceConnections.provider })
    .from(commerceLinks)
    .innerJoin(commerceConnections, eq(commerceConnections.orgId, commerceLinks.orgId))
    .where(and(eq(commerceLinks.state, 'linked'), eq(commerceConnections.owner, 'outside')));
  return new Map(rows.map((r) => [r.productId!, r.provider]));
}

/** Refuse a change to what the other till decides. Its category, taxes, warnings and whether it may be oversold are OpenJim's own. */
export async function assertDecidedHere(tx: Tx, productId: string, body: z.infer<typeof api.UpdateProductBody>, nameOf: (provider: string) => string): Promise<void> {
  const provider = (await keptElsewhere(tx)).get(productId);
  if (!provider) return;
  const [now] = await listProducts(tx, false, eq(products.id, productId));
  const decided = (p: Pick<typeof body, 'name' | 'description' | 'active' | 'trackStock'> & { variants: { id?: string | undefined; size: string | null; color: string | null; sku: string | null; barcode: string | null; priceAmount: number }[] }) =>
    JSON.stringify([p.name, p.description, p.active, p.trackStock, p.variants.map((v) => [v.id, v.size, v.color, v.sku, v.barcode, v.priceAmount])]);
  if (decided(now!) !== decided(body)) {
    const there = nameOf(provider);
    throw conflict(`${now!.name} is kept in ${there}. Change its name, price, variants or whether it is sold there, and it changes here too`);
  }
}

/** Refuse a count or a delivery typed in here for what is counted elsewhere. Sales and returns are not typed in, and go through. */
export async function assertCountedHere(tx: Tx, variantIds: string[], locationIds: string[], nameOf: (provider: string) => string): Promise<void> {
  if (!variantIds.length) return;
  const [found] = await tx
    .select({ provider: commerceConnections.provider, product: products.name, variant: productVariants })
    .from(commerceVariants)
    .innerJoin(commerceConnections, eq(commerceConnections.orgId, commerceVariants.orgId))
    .innerJoin(commerceLocations, eq(commerceLocations.orgId, commerceVariants.orgId))
    .innerJoin(productVariants, eq(productVariants.id, commerceVariants.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(commerceConnections.owner, 'outside'), inArray(commerceVariants.variantId, variantIds), inArray(commerceLocations.locationId, locationIds)))
    .limit(1);
  if (found) throw conflict(`The stock of ${itemName(found.product, found.variant)} is kept in ${nameOf(found.provider)}. Change it there, and it changes here too`);
}
