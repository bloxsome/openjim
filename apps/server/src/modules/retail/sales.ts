import { api } from '@openjim/contracts';
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql, type SQL } from 'drizzle-orm';
import type { DeclineReason } from '@openjim/provider-kit';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { invoiceLines, invoices, locations, paymentMethods, payments, people, plans, refunds, saleReturnLines, saleReturns, sales, subscriptions, users } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { alreadySent, badRequest, conflict, notFound } from '../../lib/errors.js';
import { collect, DECLINE_MESSAGES, interruptedAttempt, startAttempt, type Attempt } from '../billing/charging.js';
import { afterHold, agreedHolds } from '../billing/holds.js';
import { createInvoice, linesOf, type InvoiceLineRow, type InvoiceRow, type PaymentRow } from '../billing/invoices.js';
import { requirePerson } from '../billing/person.js';
import { MANUAL_PROVIDER, providerUnavailable, type BillingDeps } from '../billing/provider.js';
import { declined } from '../billing/purchasing.js';
import { followReaderPayment, presentReaderPayment, startReaderPayment } from '../billing/reader-payments.js';
import { refunderOf, requestIdTaken, reserveRefund, sendRefund } from '../billing/refunds.js';
import { lockInvoice, payInvoice, recordManualPayment } from '../billing/subscriptions.js';
import { share } from '../billing/tax.js';
import { usableMethod } from '../families/relations.js';
import { assertLocation } from '../schedule.service.js';
import { priceCart } from './cart.js';
import { returnedByLine } from './returned.js';
import { lockVariants, moveStock } from './stock.js';

type Who = { orgId: string; userId: string };
type SaleRow = typeof sales.$inferSelect;
type CreateSale = z.infer<typeof api.CreateSaleBody>;
type ReturnInput = z.infer<typeof api.ReturnBody>;

// Selling ------------------------------------------------------------------------

/** When the next renewal takes along what these people buy on account, and whose stored method it is charged to. */
export async function nextRenewal(tx: Tx, personIds: string[]): Promise<Map<string, { at: Date; paidBy: typeof people.$inferSelect }>> {
  if (!personIds.length) return new Map();
  const rows = await tx
    .select({ sub: subscriptions, paidBy: people })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    // One that is paid by hand has nothing to charge the purchase to.
    .innerJoin(paymentMethods, eq(paymentMethods.id, subscriptions.paymentMethodId))
    .innerJoin(people, eq(people.id, paymentMethods.personId))
    .where(
      and(
        inArray(subscriptions.personId, personIds),
        eq(subscriptions.status, 'active'),
        eq(subscriptions.cancelAtPeriodEnd, false),
        eq(plans.kind, 'recurring'),
        isNotNull(subscriptions.currentPeriodEnd),
      ),
    );
  const holds = await agreedHolds(tx, rows.map((r) => r.sub.id));
  // On hold without an end there is no renewal to wait for.
  const renewing = rows.flatMap(({ sub, paidBy }) => {
    const at = afterHold(sub, holds.get(sub.id))?.currentPeriodEnd;
    return at ? [{ personId: sub.personId, at, paidBy }] : [];
  });
  // The soonest comes last and stays.
  renewing.sort((a, b) => b.at.getTime() - a.at.getTime());
  return new Map(renewing.map((s) => [s.personId, s]));
}

interface Started {
  sale: SaleRow;
  /** The charge still to be made, or to be asked about again. */
  attempt?: Attempt | undefined;
  /** A payment no card reader has been asked to show yet. */
  readerPaymentId?: string | undefined;
  /** Set when this request has been made before and its payment failed. */
  declined?: DeclineReason;
}

const sameRequest = (sale: SaleRow, invoice: InvoiceRow, input: CreateSale) =>
  sale.locationId === input.locationId && invoice.personId === input.personId && invoice.amount === input.expectedAmount;

async function repeatedSale(tx: Tx, input: CreateSale): Promise<Started | undefined> {
  const [row] = await tx.select({ sale: sales, invoice: invoices }).from(sales).innerJoin(invoices, eq(invoices.id, sales.invoiceId)).where(eq(sales.requestId, input.requestId));
  if (!row) return undefined;
  const { sale, invoice } = row;
  if (!sameRequest(sale, invoice, input)) throw conflict('This request id was already used for something else');
  const [first] = await tx.select().from(payments).where(eq(payments.invoiceId, invoice.id)).orderBy(asc(payments.createdAt)).limit(1);
  if (first?.status === 'pending' && first.tender === 'reader') return first.providerPaymentId ? { sale } : { sale, readerPaymentId: first.id };
  const attempt = await interruptedAttempt(tx, invoice);
  if (attempt) return { sale, attempt };
  return invoice.status === 'void' && first?.status === 'failed' ? { sale, declined: first.failureReason as DeclineReason } : { sale };
}

const describe = (names: { name: string; quantity: number }[]): string => {
  const [first] = names;
  const more = names.length - 1;
  return `${first!.quantity > 1 ? `${first!.quantity} × ` : ''}${first!.name}${more ? ` and ${more} more` : ''}`;
};

/**
 * Sell a cart. One transaction writes the invoice, the sale and the stock it
 * takes, so none of them exists without the others; the payment is then
 * collected like any other. When that fails while the buyer is still at the
 * till, the invoice is void and the stock is back: see `failSaleInvoice`. A
 * repeated request gets the outcome of the first.
 */
export async function createSale(deps: BillingDeps, who: Who, input: CreateSale, now: Date): Promise<string> {
  const { orgId, userId } = who;
  const { payment, personId, locationId } = input;
  const started = await deps.db.withOrg(orgId, async (tx): Promise<Started> => {
    // The same request sent twice at once: the second waits here, and then finds what the first one did.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.requestId}, 0))`);
    const earlier = await repeatedSale(tx, input);
    if (earlier) return earlier;

    await assertLocation(tx, locationId);
    if (personId) await requirePerson(tx, personId);
    const cart = await priceCart(tx, input, await lockVariants(tx, input.lines.map((l) => l.variantId)));
    if (cart.amount !== input.expectedAmount) throw conflict('A price has changed. Look at the total again before you take the payment');
    if (payment.type === 'account') {
      if (!personId) throw badRequest('Choose a member to put this on their account');
      if (!(await nextRenewal(tx, [personId])).has(personId)) throw conflict('They have no membership that is charged when it renews, so there is nothing to collect this with');
    }
    if (payment.type === 'method' && !(personId && (await usableMethod(tx, personId, payment.paymentMethodId)))) throw badRequest('Unknown payment method');

    const invoice = await createInvoice(tx, {
      orgId,
      personId,
      subscriptionId: null,
      collectOnRenewal: payment.type === 'account' && cart.amount > 0,
      description: describe(cart.sales),
      currency: cart.currency,
      periodStart: null,
      periodEnd: null,
      sales: cart.sales,
    });
    const [sale] = await tx.insert(sales).values({ orgId, locationId, invoiceId: invoice!.id, requestId: input.requestId, soldByUserId: userId }).returning();
    await moveStock(
      tx,
      orgId,
      cart.sales.map((s) => ({ variantId: s.item.variantId, locationId, kind: 'sold', quantity: -s.quantity, saleId: sale!.id, byUserId: userId })),
    );
    await emit(tx, orgId, 'sale.created', { saleId: sale!.id, invoiceId: invoice!.id, locationId, personId, amount: cart.amount, currency: cart.currency });

    if (cart.amount === 0) await payInvoice(tx, invoice!, undefined, now);
    else if (payment.type === 'cash') await recordManualPayment(tx, invoice!, undefined, undefined, now, 'cash');
    else if (payment.type === 'terminal') await recordManualPayment(tx, invoice!, undefined, payment.note, now, 'terminal');
    else if (payment.type === 'method') return { sale: sale!, attempt: await startAttempt(tx, invoice!, payment.paymentMethodId, false) };
    else if (payment.type === 'reader') return { sale: sale!, readerPaymentId: await startReaderPayment(tx, invoice!, payment.readerId) };
    return { sale: sale! };
  });

  if (started.declined) throw declined(started.declined);
  if (started.readerPaymentId) await presentReaderPayment(deps, orgId, started.readerPaymentId, now);
  if (started.attempt) {
    const result = await collect(deps, started.attempt, now);
    if (!result) throw providerUnavailable();
    if (result.status === 'failed') throw declined(result.reason);
  }
  return started.sale.id;
}

/** Ask how the payment at the card reader is going, or cancel it. */
export async function followSale(deps: BillingDeps, orgId: string, saleId: string, what: 'look' | 'cancel', now: Date): Promise<void> {
  const payment = await deps.db.withOrg(orgId, async (tx) => {
    const sale = await requireSale(tx, saleId);
    const [payment] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.invoiceId, sale.invoiceId), eq(payments.status, 'pending'), eq(payments.tender, 'reader')));
    return payment;
  });
  if (payment) await followReaderPayment(deps, orgId, payment.id, what, now);
}

export async function requireSale(tx: Tx, saleId: string): Promise<SaleRow> {
  const [sale] = await tx.select().from(sales).where(eq(sales.id, saleId));
  if (!sale) throw notFound('Sale not found');
  return sale;
}

// Bringing back ------------------------------------------------------------------

/** What `quantity` more of a line comes to, of its price or its tax. Worked out from the running total, so that all of it comes to exactly what was paid. */
const partOf = (line: InvoiceLineRow, what: 'amount' | 'taxAmount', returned: number, quantity: number): number =>
  share(line[what], returned + quantity, line.quantity) - share(line[what], returned, line.quantity);

/** Whether a repeated request asks for the return it made. A refund without an amount given is not looked at: how much that was depended on what was left then. */
async function sameReturn(tx: Tx, made: typeof saleReturns.$inferSelect, refund: typeof refunds.$inferSelect | null, input: ReturnInput): Promise<boolean> {
  if (made.reason !== (input.reason ?? null)) return false;
  if (input.refundAmount !== undefined && input.refundAmount !== (refund?.amount ?? 0)) return false;
  const lines = await tx.select().from(saleReturnLines).where(eq(saleReturnLines.returnId, made.id));
  return lines.length === input.lines.length && input.lines.every((sent) => lines.some((l) => l.invoiceLineId === sent.lineId && l.quantity === sent.quantity && l.restocked === sent.restock));
}

/**
 * Take goods back. The refund is reserved in the same transaction that writes
 * the return and the stock, and then sent like any other. Goods that have not
 * been paid for can only come back all at once, which calls the invoice off.
 */
export async function returnSale(deps: BillingDeps, who: Who, saleId: string, input: ReturnInput): Promise<void> {
  const { orgId, userId } = who;
  const [taken] = await deps.db.withOrg(orgId, async (tx) => {
    const sale = await requireSale(tx, saleId);
    return tx.select({ provider: payments.provider }).from(payments).where(and(eq(payments.invoiceId, sale.invoiceId), eq(payments.status, 'succeeded')));
  });
  const refunder = taken && (await refunderOf(deps, orgId, taken.provider));

  const refundId = await deps.db.withOrg(orgId, async (tx): Promise<string | null> => {
    const sale = await requireSale(tx, saleId);
    const { invoice } = (await lockInvoice(tx, sale.invoiceId))!;
    const [earlier] = await tx
      .select({ made: saleReturns, refund: refunds })
      .from(saleReturns)
      .leftJoin(refunds, eq(refunds.id, saleReturns.refundId))
      .where(eq(saleReturns.requestId, input.requestId));
    if (earlier) {
      if (earlier.made.saleId !== saleId) throw conflict('This request id was already used for something else');
      if (earlier.refund?.status === 'failed') throw conflict('The payment provider rejected the refund, so nothing was returned');
      if (!(await sameReturn(tx, earlier.made, earlier.refund, input))) throw alreadySent();
      return earlier.refund?.status === 'pending' && !earlier.refund.providerRefundId ? earlier.refund.id : null;
    }

    if (invoice.status === 'void') throw conflict('This sale was called off. There is nothing to return');
    const rows = await tx.select().from(payments).where(eq(payments.invoiceId, invoice.id)).for('update');
    if (rows.some((p) => p.status === 'pending')) throw conflict('The payment for this sale is still being processed. Try again once it has gone through');
    const lines = new Map((await linesOf(tx, invoice.id)).map((l) => [l.id, l]));
    const returned = await returnedByLine(tx, invoice.id);
    if (new Set(input.lines.map((l) => l.lineId)).size !== input.lines.length) throw badRequest('Each item can be listed once');
    const back = input.lines.map(({ lineId, ...given }) => {
      const line = lines.get(lineId);
      if (!line) throw badRequest('Unknown item');
      const before = returned.get(lineId) ?? 0;
      if (given.quantity > line.quantity - before) {
        throw conflict(before === line.quantity ? `${line.description} has already been returned` : `Only ${line.quantity - before} of ${line.description} can still be returned`);
      }
      return { ...given, line, worth: partOf(line, 'amount', before, given.quantity), tax: partOf(line, 'taxAmount', before, given.quantity) };
    });

    const due = back.reduce((sum, b) => sum + b.worth, 0);
    const paid = rows.find((p) => p.status === 'succeeded');
    let refundId: string | null = null;
    if (invoice.status !== 'paid') {
      const everything = [...lines.values()].every((l) => back.some((b) => b.line.id === l.id && b.quantity === l.quantity));
      if (!everything) throw conflict('This has not been paid for yet. Take all of it back, or take the payment first and then return a part');
      if (input.refundAmount) throw badRequest('Nothing has been paid yet, so there is nothing to give back');
      await tx.update(invoices).set({ status: 'void', nextAttemptAt: null }).where(eq(invoices.id, invoice.id));
    } else {
      // Money given back earlier without a return may leave less than the goods are worth.
      const left = paid ? paid.amount - paid.refundedAmount : 0;
      const amount = input.refundAmount ?? Math.min(due, left);
      if (amount > due) throw badRequest('That is more than was paid for these');
      if (amount > left) throw badRequest('A refund cannot exceed what is left of the payment');
      if (amount > 0) {
        if (!refunder) throw conflict('The payment for this sale has just gone through. Try again');
        const tax = back.reduce((sum, b) => sum + b.tax, 0);
        refundId = await reserveRefund(tx, paid!, refunder, { amount, taxOfGoods: share(tax, amount, due), reason: input.reason });
      }
    }

    const [made] = await tx
      .insert(saleReturns)
      .values({ orgId, saleId, requestId: input.requestId, refundId, reason: input.reason ?? null, returnedByUserId: userId })
      .returning();
    await tx
      .insert(saleReturnLines)
      .values(back.map((b) => ({ orgId, returnId: made!.id, invoiceLineId: b.line.id, quantity: b.quantity, restocked: b.restock })));
    const restocked = new Map<string, number>();
    for (const { restock, line, quantity } of back) if (restock && line.variantId) restocked.set(line.variantId, (restocked.get(line.variantId) ?? 0) + quantity);
    await moveStock(
      tx,
      orgId,
      [...restocked].map(([variantId, quantity]) => ({
        variantId,
        locationId: sale.locationId,
        kind: 'returned',
        quantity,
        reason: input.reason ?? null,
        saleId,
        requestId: input.requestId,
        byUserId: userId,
      })),
    );
    await emit(tx, orgId, 'sale.returned', { saleId, returnId: made!.id, invoiceId: invoice.id });
    return refundId;
  }).catch(requestIdTaken);
  if (refundId && refunder?.provider) await sendRefund(deps, orgId, refundId, refunder.provider);
}

// Looking back -------------------------------------------------------------------

function statusOf(invoice: InvoiceRow, rows: PaymentRow[]): z.infer<typeof api.SaleStatus> {
  if (invoice.status === 'uncollectible') return 'written_off';
  if (invoice.status !== 'open') return invoice.status;
  const pending = rows.find((p) => p.status === 'pending');
  if (pending) return pending.tender === 'reader' ? 'at_reader' : 'settling';
  return invoice.collectOnRenewal ? 'on_account' : 'unpaid';
}

/** How the buyer chose to pay, whatever became of that later. */
const paidWith = (invoice: InvoiceRow, [first]: PaymentRow[]): z.infer<typeof api.SaleDetail>['paidWith'] => {
  if (invoice.collectOnRenewal) return 'account';
  return first ? (first.tender ?? 'method') : null;
};

export async function listSales(tx: Tx, where: SQL | undefined, limit: number, offset: number) {
  const rows = await tx
    .select({ sale: sales, invoice: invoices, location: locations.name, first: people.firstName, last: people.lastName, soldBy: users.name })
    .from(sales)
    .innerJoin(invoices, eq(invoices.id, sales.invoiceId))
    .innerJoin(locations, eq(locations.id, sales.locationId))
    .leftJoin(people, eq(people.id, invoices.personId))
    .leftJoin(users, eq(users.id, sales.soldByUserId))
    .where(where)
    .orderBy(desc(sales.createdAt), desc(sales.id))
    .limit(limit)
    .offset(offset);
  const paid = rows.length
    ? await tx.select().from(payments).where(inArray(payments.invoiceId, rows.map((r) => r.invoice.id))).orderBy(asc(payments.createdAt))
    : [];
  return rows.map(({ sale, invoice, location, first, last, soldBy }) => {
    const own = paid.filter((p) => p.invoiceId === invoice.id);
    return {
      invoice,
      payments: own,
      view: {
        id: sale.id,
        invoiceId: invoice.id,
        status: statusOf(invoice, own),
        description: invoice.description,
        location: { id: sale.locationId, name: location },
        person: invoice.personId ? { id: invoice.personId, name: `${first} ${last}` } : null,
        soldBy,
        amount: invoice.amount,
        refundedAmount: own.reduce((sum, p) => sum + p.refundedAmount, 0),
        currency: invoice.currency,
        createdAt: sale.createdAt.toISOString(),
      },
    };
  });
}

export async function saleDetail(tx: Tx, saleId: string) {
  const [found] = await listSales(tx, eq(sales.id, saleId), 1, 0);
  if (!found) throw notFound('Sale not found');
  const { invoice, payments: own, view } = found;
  const returned = await returnedByLine(tx, invoice.id);
  const last = own.at(-1);
  return {
    ...view,
    taxAmount: invoice.taxAmount,
    lines: (await linesOf(tx, invoice.id)).map((l) => {
      const before = returned.get(l.id) ?? 0;
      return {
        id: l.id,
        variantId: l.variantId,
        description: l.description,
        quantity: l.quantity,
        returnedQuantity: before,
        unitAmount: l.unitAmount,
        discountAmount: l.discountAmount,
        discountReason: l.discountReason,
        amount: l.amount,
        refundableAmount: partOf(l, 'amount', before, l.quantity - before),
      };
    }),
    paidWith: paidWith(invoice, own),
    problem: last?.status === 'failed' ? DECLINE_MESSAGES[last.failureReason as DeclineReason] : null,
  };
}

/** A calendar day at a place, as the two instants it lies between. */
export const onDay = (column: typeof sales.createdAt | typeof refunds.createdAt, date: string, timezone: string): SQL =>
  and(
    gte(column, sql`(${date}::date)::timestamp at time zone ${timezone}`),
    lt(column, sql`(${date}::date + 1)::timestamp at time zone ${timezone}`),
  )!;

export async function salesSummary(tx: Tx, locationId: string, date: string | undefined, currency: string, now: Date) {
  const { timezone } = await assertLocation(tx, locationId);
  const day = date ?? new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
  const sold = await listSales(tx, and(eq(sales.locationId, locationId), onDay(sales.createdAt, day, timezone), sql`${invoices.status} <> 'void'`), 100_000, 0);
  const [lines] = await tx
    .select({ items: sql<number>`coalesce(sum(${invoiceLines.quantity}), 0)::int`, discount: sql<number>`coalesce(sum(${invoiceLines.discountAmount}), 0)::int` })
    .from(invoiceLines)
    .innerJoin(sales, eq(sales.invoiceId, invoiceLines.invoiceId))
    .innerJoin(invoices, eq(invoices.id, sales.invoiceId))
    .where(and(eq(sales.locationId, locationId), onDay(sales.createdAt, day, timezone), sql`${invoices.status} <> 'void'`));
  const givenBack = await tx
    .select({ provider: payments.provider, tender: payments.tender, amount: sql<number>`sum(${refunds.amount})::int` })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .innerJoin(sales, eq(sales.invoiceId, payments.invoiceId))
    .where(and(eq(sales.locationId, locationId), onDay(refunds.createdAt, day, timezone), sql`${refunds.status} <> 'failed'`))
    .groupBy(payments.provider, payments.tender);

  type Type = z.infer<typeof api.SalesSummary>['byPayment'][number]['type'];
  const byType = new Map<Type, { type: Type; salesCount: number; soldAmount: number; refundedAmount: number }>();
  const entry = (type: Type) => {
    if (!byType.has(type)) byType.set(type, { type, salesCount: 0, soldAmount: 0, refundedAmount: 0 });
    return byType.get(type)!;
  };
  for (const { invoice, payments: own } of sold) {
    const e = entry(paidWith(invoice, own) ?? 'other');
    e.salesCount += 1;
    e.soldAmount += invoice.amount;
  }
  for (const { provider, tender, amount } of givenBack) entry(tender ?? (provider === MANUAL_PROVIDER ? 'other' : 'method')).refundedAmount += amount;

  const sum = (pick: (i: InvoiceRow) => number) => sold.reduce((total, s) => total + pick(s.invoice), 0);
  return {
    date: day,
    currency: sold[0]?.invoice.currency ?? currency,
    salesCount: sold.length,
    itemsSold: lines!.items,
    soldAmount: sum((i) => i.amount),
    discountAmount: lines!.discount,
    taxAmount: sum((i) => i.taxAmount),
    refundedAmount: givenBack.reduce((total, g) => total + g.amount, 0),
    byPayment: api.SalesSummary.shape.byPayment.element.shape.type.options.flatMap((type) => byType.get(type) ?? []),
    outstandingAmount: sum((i) => (i.status === 'paid' ? 0 : i.amount)),
  };
}
