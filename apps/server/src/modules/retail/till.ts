import { and, asc, desc, eq, gte, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { checkins, invoiceLines, invoices, paymentMethods, people, productCategories, products, productVariants, sales, taxRates } from '../../db/schema.js';
import type { ReaderProvider } from '../billing/reader-payments.js';
import { totalOf } from '../billing/tax.js';
import { nameOf, payersOf } from '../families/relations.js';
import { assertLocation } from '../schedule.service.js';
import { connectedReaders } from './readers.js';
import { nextRenewal } from './sales.js';
import { itemName, stockOnHand, variantName } from './stock.js';

const QUICK_KEYS = 8;
const DAY_MS = 86_400_000;
/** Who came in this recently is likely to be the one standing at the counter. */
const JUST_CAME_IN_MS = 2 * 3_600_000;

/** Everything the till shows for one location, so that adding to a cart needs no further request. */
export async function loadTill(tx: Tx, locationId: string, provider: ReaderProvider | undefined, now: Date) {
  await assertLocation(tx, locationId);
  const rows = await tx
    .select({ variant: productVariants, product: products, category: { id: productCategories.id, name: productCategories.name }, tax: taxRates })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(productCategories, eq(productCategories.id, products.categoryId))
    .leftJoin(taxRates, eq(taxRates.id, productVariants.taxRateId))
    .where(and(eq(products.active, true), eq(productVariants.active, true)))
    .orderBy(asc(products.name), asc(products.id), asc(productVariants.position));
  const stock = new Map((await stockOnHand(tx, undefined, locationId)).map((s) => [s.variantId, s.onHand]));
  const best = await tx
    .select({ variantId: invoiceLines.variantId })
    .from(invoiceLines)
    .innerJoin(sales, eq(sales.invoiceId, invoiceLines.invoiceId))
    .innerJoin(invoices, eq(invoices.id, sales.invoiceId))
    .innerJoin(productVariants, eq(productVariants.id, invoiceLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        eq(sales.locationId, locationId),
        gte(sales.createdAt, new Date(now.getTime() - 30 * DAY_MS)),
        sql`${invoices.status} <> 'void'`,
        eq(productVariants.active, true),
        eq(products.active, true),
      ),
    )
    .groupBy(invoiceLines.variantId)
    .orderBy(desc(sql`sum(${invoiceLines.quantity})`), asc(invoiceLines.variantId))
    .limit(QUICK_KEYS);
  const readers = provider ? await connectedReaders(tx, provider.id, locationId) : [];
  return {
    items: rows.map(({ variant: v, product: p, category, tax }) => ({
      variantId: v.id,
      productId: p.id,
      name: itemName(p.name, v),
      productName: p.name,
      variantName: variantName(v),
      category,
      sku: v.sku,
      barcode: v.barcode,
      totalAmount: totalOf(v.priceAmount, tax),
      currency: p.currency,
      onHand: p.trackStock ? (stock.get(v.id) ?? 0) : null,
      allowOversell: p.allowOversell,
    })),
    bestSellers: best.map((b) => b.variantId!),
    readers: readers.map(({ reader }) => ({ id: reader.id, name: reader.label })),
  };
}

async function toCustomers(tx: Tx, found: (typeof people.$inferSelect)[]) {
  const ids = found.map((p) => p.id);
  const payers = await payersOf(tx, ids);
  const owners = [...ids, ...[...payers.values()].map((p) => p.id)];
  const methods = owners.length
    ? await tx.select().from(paymentMethods).where(inArray(paymentMethods.personId, owners)).orderBy(desc(paymentMethods.isDefault), asc(paymentMethods.createdAt))
    : [];
  const methodsOf = (personId: string | undefined, owner: string | null) =>
    methods.filter((m) => m.personId === personId).map(({ id, kind, brand, last4 }) => ({ id, kind, brand, last4, owner }));
  const renewals = await nextRenewal(tx, ids);
  return found.map((p) => {
    const payer = payers.get(p.id);
    const renewal = renewals.get(p.id);
    return {
      id: p.id,
      firstName: p.firstName,
      lastName: p.lastName,
      email: p.email,
      paymentMethods: [...methodsOf(p.id, null), ...(payer ? methodsOf(payer.id, nameOf(payer)) : [])],
      nextRenewal: renewal?.at.toISOString() ?? null,
      renewalPaidBy: renewal && renewal.paidBy.id !== p.id ? nameOf(renewal.paidBy) : null,
    };
  });
}

/** People to sell to: those whose name or email matches, or whoever has just come in. */
export async function findCustomers(tx: Tx, locationId: string, q: string | undefined, now: Date) {
  if (q) {
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const matches: SQL = or(ilike(people.email, pattern), sql`${people.firstName} || ' ' || ${people.lastName} ilike ${pattern}`)!;
    return toCustomers(tx, await tx.select().from(people).where(and(matches, isNull(people.deletedAt))).orderBy(asc(people.lastName), asc(people.firstName), asc(people.id)).limit(10));
  }
  const recent = await tx
    .select({ personId: checkins.personId })
    .from(checkins)
    .where(and(eq(checkins.locationId, locationId), gte(checkins.checkedInAt, new Date(now.getTime() - JUST_CAME_IN_MS))))
    .groupBy(checkins.personId)
    .orderBy(desc(sql`max(${checkins.checkedInAt})`))
    .limit(6);
  if (!recent.length) return [];
  const found = new Map((await tx.select().from(people).where(and(inArray(people.id, recent.map((r) => r.personId)), isNull(people.deletedAt)))).map((p) => [p.id, p]));
  return toCustomers(tx, recent.flatMap((r) => found.get(r.personId) ?? []));
}

export const customer = async (tx: Tx, personId: string) => (await toCustomers(tx, await tx.select().from(people).where(eq(people.id, personId))))[0]!;
