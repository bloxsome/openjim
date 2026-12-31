import type { api } from '@openjim/contracts';
import { and, asc, eq, inArray, notInArray, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { orgs, productCategories, products, productVariants, taxRates } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { totalOf } from '../billing/tax.js';
import { keptElsewhere } from '../commerce/ownership.js';
import { stockOnHand, variantName, type VariantRow } from './stock.js';

type ProductBody = z.infer<typeof api.ProductBody>;

/** Products as staff see them, by name; what they cost the gym only `withCost`. Variants no longer sold are left out; what they sold and hold stays in the ledger. */
export async function listProducts(tx: Tx, withCost: boolean, where?: SQL) {
  const rows = await tx
    .select({ product: products, category: { id: productCategories.id, name: productCategories.name } })
    .from(products)
    .leftJoin(productCategories, eq(productCategories.id, products.categoryId))
    .where(where)
    .orderBy(asc(products.name), asc(products.createdAt));
  if (!rows.length) return [];
  const variants = await tx
    .select({ variant: productVariants, tax: taxRates })
    .from(productVariants)
    .leftJoin(taxRates, eq(taxRates.id, productVariants.taxRateId))
    .where(and(inArray(productVariants.productId, rows.map((r) => r.product.id)), eq(productVariants.active, true)))
    .orderBy(asc(productVariants.position));
  // Asked for a few of them, by id: all of a large catalogue would be hundreds of parameters.
  const stock = Map.groupBy(await stockOnHand(tx, where && variants.map((v) => v.variant.id)), (s) => s.variantId);
  const byProduct = Map.groupBy(variants, (v) => v.variant.productId);
  const elsewhere = await keptElsewhere(tx);
  return rows.map(({ product: p, category }) => ({
    id: p.id,
    orgId: p.orgId,
    name: p.name,
    description: p.description,
    category,
    currency: p.currency,
    trackStock: p.trackStock,
    allowOversell: p.allowOversell,
    active: p.active,
    keptIn: elsewhere.get(p.id) ?? null,
    variants: (byProduct.get(p.id) ?? []).map(({ variant: v, tax }) => ({
      id: v.id,
      size: v.size,
      color: v.color,
      sku: v.sku,
      barcode: v.barcode,
      priceAmount: v.priceAmount,
      taxRateId: v.taxRateId,
      totalAmount: totalOf(v.priceAmount, tax),
      lowStockThreshold: v.lowStockThreshold,
      ...(withCost ? { costAmount: v.costAmount } : {}),
      active: v.active,
      stock: p.trackStock ? (stock.get(v.id) ?? []).map(({ locationId, onHand }) => ({ locationId, onHand })) : [],
    })),
  }));
}

export async function loadProduct(tx: Tx, withCost: boolean, productId: string) {
  const [product] = await listProducts(tx, withCost, eq(products.id, productId));
  if (!product) throw notFound('Product not found');
  return product;
}

const optionsKey = (v: Pick<VariantRow, 'size' | 'color'>) => JSON.stringify([v.size?.toLowerCase() ?? '', v.color?.toLowerCase() ?? '']);

async function assertReferences(tx: Tx, body: ProductBody, before: VariantRow[]): Promise<void> {
  if (body.categoryId) {
    const [category] = await tx.select({ id: productCategories.id }).from(productCategories).where(eq(productCategories.id, body.categoryId)).for('key share');
    if (!category) throw badRequest('Unknown category');
  }
  const wanted = [...new Set(body.variants.flatMap((v) => v.taxRateId ?? []))];
  if (wanted.length) {
    // The lock keeps a rate from being retired while it is being put on a product.
    const rates = await tx.select({ id: taxRates.id, active: taxRates.active }).from(taxRates).where(inArray(taxRates.id, wanted)).for('share');
    if (rates.filter((r) => r.active).length !== wanted.length) throw badRequest('Unknown or inactive tax rate');
  }
  const known = new Set(before.map((v) => v.id));
  if (body.variants.some((v) => v.id && !known.has(v.id))) throw badRequest('Unknown variant');
  const options = body.variants.map((v) => optionsKey(v));
  const twice = body.variants.find((v, i) => options.indexOf(options[i]!) !== i);
  if (twice) throw conflict(variantName(twice) ? `There are two variants called ${variantName(twice)}` : 'Give each variant a size or a color, to tell them apart');
}

/** Make the variants of a product what the form says. One that is left out is retired, and comes back with its stock when it is added again. */
async function saveVariants(tx: Tx, orgId: string, productId: string, body: ProductBody, before: VariantRow[]): Promise<void> {
  const retired = new Map(before.filter((v) => !v.active).map((v) => [optionsKey(v), v.id]));
  const rows = body.variants.map(({ id, ...fields }, position) => ({ ...fields, id: id ?? retired.get(optionsKey(fields)), position, active: true }));
  const kept = rows.flatMap((r) => r.id ?? []);
  if (new Set(kept).size !== kept.length) throw badRequest('A variant is listed twice');
  // Everything is retired first, so that two variants can swap their sizes or barcodes.
  await tx.update(productVariants).set({ active: false }).where(eq(productVariants.productId, productId));
  for (const { id, ...fields } of rows) {
    if (id) await tx.update(productVariants).set(fields).where(eq(productVariants.id, id));
    else await tx.insert(productVariants).values({ ...fields, orgId, productId });
  }
}

/** The database keeps barcodes and article numbers apart; say which one is taken, and by what. */
export async function explainTaken<T>(find: (codes: { barcodes: string[]; skus: string[] }) => Promise<string | undefined>, body: ProductBody, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const barcodes = body.variants.flatMap((v) => v.barcode ?? []);
    const skus = body.variants.flatMap((v) => v.sku ?? []);
    throw conflict((await find({ barcodes, skus })) ?? 'Two variants have the same barcode or SKU');
  }
}

export async function whoHasCode(tx: Tx, productId: string | undefined, { barcodes, skus }: { barcodes: string[]; skus: string[] }): Promise<string | undefined> {
  const lower = new Set(skus.map((s) => s.toLowerCase()));
  const others = await tx
    .select({ name: products.name, barcode: productVariants.barcode, sku: productVariants.sku })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(productVariants.active, true), productId ? notInArray(productVariants.productId, [productId]) : undefined));
  for (const other of others) {
    if (other.barcode && barcodes.includes(other.barcode)) return `Barcode ${other.barcode} already belongs to ${other.name}`;
    if (other.sku && lower.has(other.sku.toLowerCase())) return `SKU ${other.sku} already belongs to ${other.name}`;
  }
  return undefined;
}

export async function createProduct(tx: Tx, orgId: string, body: ProductBody): Promise<string> {
  await assertReferences(tx, body, []);
  const [org] = await tx.select({ currency: orgs.defaultCurrency }).from(orgs);
  const { variants: _, ...fields } = body;
  const [product] = await tx.insert(products).values({ ...fields, orgId, currency: org!.currency }).returning();
  await saveVariants(tx, orgId, product!.id, body, []);
  await emit(tx, orgId, 'product.created', { productId: product!.id, name: product!.name });
  return product!.id;
}

export async function updateProduct(tx: Tx, orgId: string, productId: string, body: z.infer<typeof api.UpdateProductBody>): Promise<void> {
  const [current] = await tx.select({ id: products.id }).from(products).where(eq(products.id, productId)).for('update');
  if (!current) throw notFound('Product not found');
  const before = await tx.select().from(productVariants).where(eq(productVariants.productId, productId));
  await assertReferences(tx, body, before);
  const { variants: _, ...fields } = body;
  await tx.update(products).set(fields).where(eq(products.id, productId));
  await saveVariants(tx, orgId, productId, body, before);
  await emit(tx, orgId, 'product.updated', { productId, name: body.name, active: body.active });
}
