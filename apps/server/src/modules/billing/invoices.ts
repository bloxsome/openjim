import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { invoiceLines, invoices, payments, people, refunds, taxRates } from '../../db/schema.js';
import { idFrom } from '../../lib/crypto.js';
import { nameOf, payerOfChild } from '../families/relations.js';
import { returnedByLine, saleIdOf } from '../retail/returned.js';
import { taxOn, toPercentage, totalOf } from './tax.js';

export type InvoiceRow = typeof invoices.$inferSelect;
export type InvoiceLineRow = typeof invoiceLines.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type TaxRateRow = typeof taxRates.$inferSelect;

/** Something being sold. The invoice line, its tax and its total are worked out from this. */
export interface Sale {
  /** What was sold: its kind, and a reference to it where one exists. */
  item: { kind: 'plan'; planId: string } | { kind: 'product'; variantId?: string; costAmount?: number | null } | { kind: 'appointment' } | { kind: 'fee' };
  description: string;
  quantity: number;
  /** The listed price of one, before any tax that is added on top. */
  unitAmount: number;
  /** The listed price of a whole billing period, when this charges or credits part of one. */
  wholeAmount?: number;
  /** Taken off quantity × unitAmount, before tax is worked out. */
  discount?: { amount: number; reason: string } | undefined;
  /** Today's rate. It is copied onto the line, so changing it later changes nothing already sold. */
  taxRate: TaxRateRow | null;
}

export interface NewInvoice {
  orgId: string;
  /** Null for a walk-in who left no name. */
  personId: string | null;
  subscriptionId: string | null;
  /** Charge it when the person's membership next renews. */
  collectOnRenewal?: boolean;
  description: string;
  currency: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  sales: Sale[];
  /**
   * Names what is being billed, for an invoice that the server writes by itself. It gives the invoice its id, so that a
   * server restored from a backup writes the same one again and does not charge it a second time: see charging.ts.
   */
  billedFor?: string;
}

/** What a sale adds to an invoice. */
export function priced({ quantity, unitAmount, discount, taxRate }: Pick<Sale, 'quantity' | 'unitAmount' | 'discount' | 'taxRate'>) {
  const listed = quantity * unitAmount - (discount?.amount ?? 0);
  return { taxAmount: taxOn(listed, taxRate), amount: totalOf(listed, taxRate) };
}

/**
 * Write an open invoice and its lines. This is the only way to create one: the
 * database refuses an invoice whose total is not the sum of its lines. Returns
 * undefined when the subscription has already been billed for this period.
 */
export async function createInvoice(tx: Tx, { sales, billedFor, ...invoice }: NewInvoice): Promise<InvoiceRow | undefined> {
  const lines = sales.map((sale, index) => {
    const { item, description, quantity, unitAmount, discount, taxRate } = sale;
    return {
      orgId: invoice.orgId,
      position: index + 1,
      kind: item.kind,
      planId: item.kind === 'plan' ? item.planId : null,
      variantId: item.kind === 'product' ? (item.variantId ?? null) : null,
      costAmount: item.kind === 'product' ? (item.costAmount ?? null) : null,
      description,
      quantity,
      unitAmount,
      wholeAmount: sale.wholeAmount ?? null,
      discountAmount: discount?.amount ?? 0,
      discountReason: discount?.reason ?? null,
      taxRateId: taxRate?.id ?? null,
      taxName: taxRate?.name ?? null,
      taxRatePpm: taxRate?.ratePpm ?? null,
      taxInclusive: taxRate?.inclusive ?? false,
      ...priced(sale),
    };
  });
  const sum = (pick: (line: (typeof lines)[number]) => number) => lines.reduce((total, line) => total + pick(line), 0);
  const payerId = invoice.personId && (await payerOfChild(tx, invoice.personId));
  const ownId = billedFor === undefined ? undefined : idFrom(billedFor);
  // Something billed once more, after the first invoice for it was called off, is a new debt.
  const taken = ownId && (await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.id, ownId))).length > 0;
  const [row] = await tx
    .insert(invoices)
    .values({ ...invoice, ...(ownId && !taken ? { id: ownId } : {}), payerId, status: 'open', amount: sum((l) => l.amount), taxAmount: sum((l) => l.taxAmount) })
    .onConflictDoNothing({ target: [invoices.subscriptionId, invoices.periodStart] })
    .returning();
  if (row) await tx.insert(invoiceLines).values(lines.map((line) => ({ ...line, invoiceId: row.id })));
  return row;
}

export async function findTaxRate(tx: Tx, taxRateId: string | null): Promise<TaxRateRow | null> {
  if (!taxRateId) return null;
  const [rate] = await tx.select().from(taxRates).where(eq(taxRates.id, taxRateId));
  return rate ?? null;
}

export const linesOf = (tx: Tx, invoiceId: string): Promise<InvoiceLineRow[]> =>
  tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId)).orderBy(asc(invoiceLines.position));

/** What the refunds of an invoice that stand (not rejected by the provider) have given back so far. */
export async function refundedSoFar(tx: Tx, invoiceId: string): Promise<{ amount: number; taxAmount: number }> {
  const [row] = await tx
    .select({
      amount: sql<number>`coalesce(sum(${refunds.amount}), 0)::int`,
      taxAmount: sql<number>`coalesce(sum(${refunds.taxAmount}), 0)::int`,
    })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(and(eq(payments.invoiceId, invoiceId), ne(refunds.status, 'failed')));
  return row!;
}

// As the API shows them -----------------------------------------------------------

export const toAppliedTax = (rate: Pick<TaxRateRow, 'id' | 'name' | 'ratePpm' | 'inclusive'>) => ({
  id: rate.id,
  name: rate.name,
  percentage: toPercentage(rate.ratePpm),
  inclusive: rate.inclusive,
});

const toInvoice = (i: InvoiceRow, unexpectedAmount: number, names: Map<string, string>) => ({
  id: i.id,
  orgId: i.orgId,
  personId: i.personId,
  personName: i.personId && names.get(i.personId)!,
  payer: i.payerId ? { personId: i.payerId, name: names.get(i.payerId)! } : null,
  subscriptionId: i.subscriptionId,
  collectOnRenewal: i.collectOnRenewal,
  status: i.status,
  description: i.description,
  amount: i.amount,
  taxAmount: i.taxAmount,
  currency: i.currency,
  unexpectedAmount,
  attemptCount: i.attemptCount,
  nextAttemptAt: i.nextAttemptAt?.toISOString() ?? null,
  paidAt: i.paidAt?.toISOString() ?? null,
  createdAt: i.createdAt.toISOString(),
});

/** Money that came in for these invoices after they were called off or written off, less what has been given back. */
export const unexpectedMoney = sql<number>`(
  select coalesce(sum(p.amount - p.refunded_amount), 0)::int from ${payments} p
  where p.invoice_id = invoices.id and p.status = 'succeeded' and invoices.status in ('void', 'uncollectible'))`;

export async function toInvoices(tx: Tx, rows: InvoiceRow[]) {
  const ids = rows.map((i) => i.id);
  const unexpected = ids.length ? await tx.select({ id: invoices.id, amount: unexpectedMoney }).from(invoices).where(inArray(invoices.id, ids)) : [];
  const byId = new Map(unexpected.map((u) => [u.id, u.amount]));
  const personIds = [...new Set(rows.flatMap((i) => [i.personId ?? [], i.payerId ?? []].flat()))];
  const named = personIds.length ? await tx.select({ id: people.id, firstName: people.firstName, lastName: people.lastName }).from(people).where(inArray(people.id, personIds)) : [];
  const names = new Map(named.map((p) => [p.id, nameOf(p)]));
  return rows.map((i) => toInvoice(i, byId.get(i.id)!, names));
}

const toLine = (l: InvoiceLineRow, returnedQuantity: number) => ({
  id: l.id,
  kind: l.kind,
  planId: l.planId,
  variantId: l.variantId,
  description: l.description,
  quantity: l.quantity,
  unitAmount: l.unitAmount,
  wholeAmount: l.wholeAmount,
  discountAmount: l.discountAmount,
  discountReason: l.discountReason,
  returnedQuantity,
  tax: l.taxRateId ? toAppliedTax({ id: l.taxRateId, name: l.taxName!, ratePpm: l.taxRatePpm!, inclusive: l.taxInclusive }) : null,
  taxAmount: l.taxAmount,
  amount: l.amount,
});

export async function paymentViews(tx: Tx, rows: PaymentRow[]) {
  const returned = rows.length
    ? await tx
        .select({ paymentId: refunds.paymentId, taxAmount: sql<number>`sum(${refunds.taxAmount})::int` })
        .from(refunds)
        .where(and(inArray(refunds.paymentId, rows.map((p) => p.id)), ne(refunds.status, 'failed')))
        .groupBy(refunds.paymentId)
    : [];
  return rows.map((p) => ({
    id: p.id,
    invoiceId: p.invoiceId,
    provider: p.provider,
    status: p.status,
    amount: p.amount,
    refundedAmount: p.refundedAmount,
    refundedTaxAmount: returned.find((r) => r.paymentId === p.id)?.taxAmount ?? 0,
    currency: p.currency,
    failureReason: p.failureReason,
    tender: p.tender,
    createdAt: p.createdAt.toISOString(),
  }));
}

export async function invoiceDetail(tx: Tx, invoice: InvoiceRow) {
  const rows = await tx.select().from(payments).where(eq(payments.invoiceId, invoice.id)).orderBy(asc(payments.createdAt));
  const returned = await returnedByLine(tx, invoice.id);
  return {
    ...(await toInvoices(tx, [invoice]))[0]!,
    saleId: await saleIdOf(tx, invoice.id),
    lines: (await linesOf(tx, invoice.id)).map((line) => toLine(line, returned.get(line.id) ?? 0)),
    payments: await paymentViews(tx, rows),
  };
}
