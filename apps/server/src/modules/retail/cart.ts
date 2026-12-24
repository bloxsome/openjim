import type { api } from '@openjim/contracts';
import { eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { products, productVariants, taxRates } from '../../db/schema.js';
import { badRequest, conflict } from '../../lib/errors.js';
import { priced, type Sale } from '../billing/invoices.js';
import { itemName, type ProductRow, stockOnHand, type VariantRow } from './stock.js';

type Cart = Pick<z.infer<typeof api.QuoteBody>, 'lines' | 'discount'>;

/** Far below what the amount columns can hold, and far above what anyone carries out of a gym. */
const MAX_TOTAL = 100_000_000;

/** Share an amount over parts in proportion to their size. The parts add up exactly, and none gets more than its size. */
export function spread(amount: number, sizes: number[]): number[] {
  const total = sizes.reduce((sum, s) => sum + s, 0);
  if (!total) return sizes.map(() => 0);
  const exact = sizes.map((size) => ({ size, floor: Number((BigInt(amount) * BigInt(size)) / BigInt(total)), rest: Number((BigInt(amount) * BigInt(size)) % BigInt(total)) }));
  let left = amount - exact.reduce((sum, e) => sum + e.floor, 0);
  const shares = exact.map((e) => e.floor);
  for (const [index] of [...exact.entries()].sort(([, a], [, b]) => b.rest - a.rest)) {
    if (!left) break;
    shares[index]! += 1;
    left -= 1;
  }
  return shares;
}

export interface PricedCart {
  sales: (Sale & { item: { kind: 'product'; variantId: string; costAmount: number | null }; name: string })[];
  amount: number;
  taxAmount: number;
  discountAmount: number;
  currency: string;
}

/** What a cart costs today. `rows` are its variants, locked when this is for a sale rather than a quote. */
export async function priceCart(tx: Tx, cart: Cart, rows: { variant: VariantRow; product: ProductRow }[]): Promise<PricedCart> {
  const found = new Map(rows.map((r) => [r.variant.id, r]));
  const lines = cart.lines.map((line) => {
    const row = found.get(line.variantId);
    if (!row) throw badRequest('Unknown product');
    if (!row.variant.active || !row.product.active) throw conflict(`${itemName(row.product.name, row.variant)} is no longer sold`);
    const listed = line.quantity * row.variant.priceAmount;
    if (line.discount && line.discount.amount > listed) throw badRequest('A discount cannot be more than the price');
    return { ...line, ...row, listed, rest: listed - (line.discount?.amount ?? 0) };
  });
  const currency = lines[0]!.product.currency;
  if (lines.some((l) => l.product.currency !== currency)) throw badRequest('Sell products in different currencies separately');
  const rest = lines.reduce((sum, l) => sum + l.rest, 0);
  if (cart.discount && cart.discount.amount > rest) throw badRequest('A discount cannot be more than the price');

  const shares = spread(cart.discount?.amount ?? 0, lines.map((l) => l.rest));
  const rateIds = [...new Set(lines.flatMap((l) => l.variant.taxRateId ?? []))];
  const rates = rateIds.length ? await tx.select().from(taxRates).where(inArray(taxRates.id, rateIds)) : [];
  const sales = lines.map(({ variant, product, quantity, discount }, index) => {
    const amount = (discount?.amount ?? 0) + shares[index]!;
    const reasons = [discount?.reason, shares[index] ? cart.discount?.reason : undefined].filter((r) => r !== undefined);
    const name = itemName(product.name, variant);
    return {
      item: { kind: 'product' as const, variantId: variant.id, costAmount: variant.costAmount },
      name,
      description: name,
      quantity,
      unitAmount: variant.priceAmount,
      discount: amount ? { amount, reason: [...new Set(reasons)].join('; ') } : undefined,
      taxRate: rates.find((r) => r.id === variant.taxRateId) ?? null,
    };
  });
  const totals = sales.map(priced);
  const amount = totals.reduce((sum, t) => sum + t.amount, 0);
  if (amount > MAX_TOTAL) throw badRequest('This is more than one sale can be. Split it up');
  return {
    sales,
    amount,
    taxAmount: totals.reduce((sum, t) => sum + t.taxAmount, 0),
    discountAmount: sales.reduce((sum, s) => sum + (s.discount?.amount ?? 0), 0),
    currency,
  };
}

export async function quote(tx: Tx, locationId: string, cart: Cart) {
  const ids = [...new Set(cart.lines.map((l) => l.variantId))];
  const rows = await tx
    .select({ variant: productVariants, product: products })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(inArray(productVariants.id, ids));
  const { sales, ...totals } = await priceCart(tx, cart, rows);
  const stock = await stockOnHand(tx, ids, locationId);
  return {
    ...totals,
    lines: sales.map((sale) => {
      const { variantId } = sale.item;
      const { product } = rows.find((r) => r.variant.id === variantId)!;
      const wanted = sales.reduce((sum, s) => sum + (s.item.variantId === variantId ? s.quantity : 0), 0);
      const onHand = Math.max(stock.find((s) => s.variantId === variantId)?.onHand ?? 0, 0);
      return {
        variantId,
        name: sale.name,
        quantity: sale.quantity,
        listedAmount: sale.quantity * sale.unitAmount,
        discountAmount: sale.discount?.amount ?? 0,
        amount: priced(sale).amount,
        onlyLeft: product.trackStock && !product.allowOversell && onHand < wanted ? onHand : null,
      };
    }),
  };
}
