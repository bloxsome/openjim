import { randomUUID } from 'node:crypto';
import type { PaymentProvider, RefundResult } from '@openjim/provider-kit';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { invoices, payments, refunds } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { alreadySent, badRequest, conflict, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { undoReturn } from '../retail/stock.js';
import { refundedSoFar, type PaymentRow } from './invoices.js';
import { account, findProvider, MANUAL_PROVIDER, providerUnavailable, type BillingDeps } from './provider.js';
import { taxInRefund } from './tax.js';

export interface RefundInput {
  orgId: string;
  paymentId: string;
  /** Made by the client. The same id never pays back a second time. */
  requestId: string;
  /** Omit to refund everything not yet refunded. */
  amount?: number | undefined;
  reason?: string | undefined;
}

/** The tax in a refund about to be recorded. The payment must be locked, which keeps an invoice's refunds in line one after another. */
export async function refundTax(tx: Tx, invoiceId: string, amount: number, ofGoods?: number): Promise<number> {
  const [invoice] = await tx.select({ amount: invoices.amount, taxAmount: invoices.taxAmount }).from(invoices).where(eq(invoices.id, invoiceId));
  return taxInRefund(invoice!, await refundedSoFar(tx, invoiceId), amount, ofGoods);
}

/** Who can give a payment back. Asked before the transaction that reserves the refund, because it may be a call to the provider. */
export async function refunderOf(deps: BillingDeps, orgId: string, providerId: string): Promise<{ provider: PaymentProvider | undefined; partialRefunds: boolean }> {
  if (providerId === MANUAL_PROVIDER) return { provider: undefined, partialRefunds: true };
  const provider = findProvider(deps.payments, providerId);
  if (!provider) throw conflict(`Payment provider "${providerId}" is not installed on this server`);
  return { provider, partialRefunds: (await provider.capabilities(account(orgId))).partialRefunds };
}

/**
 * Write a refund down and reserve its amount on the payment, which must be
 * locked. This comes before the provider is called, for the same reason as a
 * charge: see charging.ts. A payment taken by hand is refunded by this alone.
 */
export async function reserveRefund(
  tx: Tx,
  payment: PaymentRow,
  { partialRefunds }: { partialRefunds: boolean },
  /** `taxOfGoods`: the tax in the amount, when it is known what the refund is for. `byHand`: staff hand the money over, however it was paid. */
  input: { amount?: number | undefined; taxOfGoods?: number; reason?: string | undefined; requestId?: string; planSwitchId?: string; byHand?: boolean },
): Promise<string> {
  const { orgId } = payment;
  const provider = input.byHand ? MANUAL_PROVIDER : payment.provider;
  const manual = provider === MANUAL_PROVIDER;
  if (payment.status !== 'succeeded') throw conflict('Only a completed payment can be refunded');
  const refundable = payment.amount - payment.refundedAmount;
  const amount = input.amount ?? refundable;
  if (amount <= 0) throw badRequest(refundable === 0 ? 'This payment has already been refunded in full' : 'A refund must be more than zero');
  if (amount > refundable) throw badRequest('A refund cannot exceed what is left of the payment');
  if (amount < payment.amount && !partialRefunds) throw conflict('This payment provider cannot refund part of a payment');

  const id = randomUUID();
  const taxAmount = await refundTax(tx, payment.invoiceId, amount, input.taxOfGoods);
  await tx.insert(refunds).values({
    id,
    orgId,
    paymentId: payment.id,
    provider,
    status: manual ? 'succeeded' : 'pending',
    amount,
    taxAmount,
    currency: payment.currency,
    reason: input.reason ?? null,
    idempotencyKey: `refund_${id}`,
    requestId: input.requestId ?? null,
    planSwitchId: input.planSwitchId ?? null,
  });
  await tx
    .update(payments)
    .set({ refundedAmount: payment.refundedAmount + amount })
    .where(eq(payments.id, payment.id));
  if (manual) {
    await emit(tx, orgId, 'payment.refunded', { paymentId: payment.id, invoiceId: payment.invoiceId, amount, taxAmount, currency: payment.currency });
  }
  return id;
}

/** Two requests with one id for different things, at the same time: the database lets only the first of them be written. */
export function requestIdTaken(err: unknown): never {
  throw isUniqueViolation(err) ? conflict('This request id was already used for something else') : err;
}

/** Ask the provider for a refund that has been written down, and record the answer. */
export async function sendRefund(deps: BillingDeps, orgId: string, refundId: string, provider: PaymentProvider): Promise<void> {
  const [row] = await deps.db.withOrg(orgId, (tx) =>
    tx
      .select({ refund: refunds, providerPaymentId: payments.providerPaymentId })
      .from(refunds)
      .innerJoin(payments, eq(payments.id, refunds.paymentId))
      .where(eq(refunds.id, refundId)),
  );
  const { refund, providerPaymentId } = row!;
  let result: RefundResult;
  try {
    result = await provider.refund(account(orgId), {
      idempotencyKey: refund.idempotencyKey,
      providerPaymentId: providerPaymentId!,
      amount: { amount: refund.amount, currency: refund.currency },
      ...(refund.reason ? { reason: refund.reason } : {}),
    });
  } catch (err) {
    throw providerUnavailable(undefined, err);
  }
  await deps.db.withOrg(orgId, (tx) => applyRefundResult(tx, refundId, result));
  if (result.status === 'failed') throw conflict(`The payment provider rejected the refund: ${result.message}`);
}

/**
 * Refund a payment in full or in part. Provider payments are refunded at the
 * provider; manual ones are only recorded. A repeated request gets the outcome
 * of the first.
 */
export async function refundPayment(deps: BillingDeps, input: RefundInput): Promise<PaymentRow> {
  const { orgId } = input;
  const [peek] = await deps.db.withOrg(orgId, (tx) => tx.select({ provider: payments.provider }).from(payments).where(eq(payments.id, input.paymentId)));
  if (!peek) throw notFound('Payment not found');
  const refunder = await refunderOf(deps, orgId, peek.provider);
  const refundId = await deps.db.withOrg(orgId, async (tx): Promise<string | undefined> => {
    const [payment] = await tx.select().from(payments).where(eq(payments.id, input.paymentId)).for('update');
    const [earlier] = await tx.select().from(refunds).where(eq(refunds.requestId, input.requestId));
    if (earlier) {
      if (earlier.paymentId !== input.paymentId) throw conflict('This request id was already used for something else');
      if (earlier.status === 'failed') throw conflict('The payment provider rejected the refund');
      if ((input.amount !== undefined && earlier.amount !== input.amount) || earlier.reason !== (input.reason ?? null)) throw alreadySent();
      return earlier.status === 'pending' && !earlier.providerRefundId ? earlier.id : undefined;
    }
    return reserveRefund(tx, payment!, refunder, input);
  }).catch(requestIdTaken);
  if (refundId && refunder.provider) await sendRefund(deps, orgId, refundId, refunder.provider);

  const [payment] = await deps.db.withOrg(orgId, (tx) => tx.select().from(payments).where(eq(payments.id, input.paymentId)));
  return payment!;
}

/** Give back the amount a refund had reserved on its payment. */
export async function releaseRefund(tx: Tx, refund: typeof refunds.$inferSelect): Promise<void> {
  await tx.update(refunds).set({ status: 'failed' }).where(eq(refunds.id, refund.id));
  await tx
    .update(payments)
    .set({ refundedAmount: sql`greatest(${payments.refundedAmount} - ${refund.amount}, 0)` })
    .where(eq(payments.id, refund.paymentId));
  await undoReturn(tx, refund);
}

/** Record the provider's direct answer to a refund request. Only the first answer counts. */
export async function applyRefundResult(tx: Tx, refundId: string, result: RefundResult): Promise<void> {
  const [peek] = await tx.select({ paymentId: refunds.paymentId }).from(refunds).where(eq(refunds.id, refundId));
  if (!peek) return;
  const [payment] = await tx.select().from(payments).where(eq(payments.id, peek.paymentId)).for('update');
  const [refund] = await tx.select().from(refunds).where(eq(refunds.id, refundId)).for('update');
  if (!payment || !refund || refund.status !== 'pending' || refund.providerRefundId) return;
  if (result.status === 'failed') {
    await releaseRefund(tx, refund);
    return;
  }
  await tx.update(refunds).set({ status: result.status, providerRefundId: result.providerRefundId }).where(eq(refunds.id, refund.id));
  await emit(tx, refund.orgId, 'payment.refunded', {
    paymentId: payment.id,
    invoiceId: payment.invoiceId,
    amount: refund.amount,
    taxAmount: refund.taxAmount,
    currency: refund.currency,
  });
}
