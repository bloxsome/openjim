import { and, eq, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import { invoices, payments, refunds } from '../../db/schema.js';
import { applyPaymentOutcome, collect, RECONCILE_AFTER_MS, toAttempt } from './charging.js';
import { account, findProvider, MANUAL_PROVIDER, type BillingDeps } from './provider.js';
import { followReaderPayment } from './reader-payments.js';
import { applyRefundResult } from './refunds.js';

/**
 * Finish charges and refunds that were sent to (or were about to be sent to)
 * a provider but whose outcome was never recorded, by replaying each one's
 * idempotency key. A payment left waiting at a card reader is canceled. One that still cannot be resolved is tried again next time.
 */
export async function reconcile(deps: BillingDeps, now: Date, onError: (err: unknown, what: object) => void): Promise<void> {
  const { db } = deps;
  const before = new Date(now.getTime() - RECONCILE_AFTER_MS);

  const stuckPayments = await db.system
    .select({ id: payments.id, orgId: payments.orgId })
    .from(payments)
    .where(
      and(eq(payments.status, 'pending'), isNull(payments.providerPaymentId), ne(payments.provider, MANUAL_PROVIDER), lte(payments.createdAt, before)),
    );
  for (const stuck of stuckPayments) {
    try {
      const attempt = await db.withOrg(stuck.orgId, async (tx) => {
        const [payment] = await tx
          .select()
          .from(payments)
          .where(and(eq(payments.id, stuck.id), eq(payments.status, 'pending'), isNull(payments.providerPaymentId)))
          .for('update', { skipLocked: true });
        if (!payment) return undefined;
        if (payment.tender === 'reader') return 'never shown';
        // From before the method was kept with the payment, and its membership has lost the method since.
        if (!payment.providerMethodId) throw new Error('There is no record of what this charge was made to; look it up at the payment provider');
        const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, payment.invoiceId));
        return toAttempt(payment, invoice!);
      });
      if (!attempt) continue;
      if (attempt === 'never shown') {
        // Lost before any reader was asked for a card, so nobody can have paid it.
        await db.withOrg(stuck.orgId, (tx) => applyPaymentOutcome(tx, stuck.id, { status: 'failed', reason: 'canceled', retryable: false }, now, 'charge'));
        continue;
      }
      const result = await collect(deps, attempt, now);
      if (!result) throw new Error('Payment provider unreachable');
      if (result.status === 'failed') continue;
      const [invoice] = await db.withOrg(stuck.orgId, (tx) =>
        tx.select({ status: invoices.status }).from(invoices).innerJoin(payments, eq(payments.invoiceId, invoices.id)).where(eq(payments.id, stuck.id)),
      );
      if (invoice?.status === 'void') throw new Error('A charge went through for an invoice that had been called off; refund it from the invoice');
    } catch (err) {
      onError(err, { paymentId: stuck.id });
    }
  }

  const leftAtReader = await db.system
    .select({ id: payments.id, orgId: payments.orgId })
    .from(payments)
    .where(and(eq(payments.status, 'pending'), eq(payments.tender, 'reader'), isNotNull(payments.providerPaymentId), lte(payments.createdAt, before)));
  for (const left of leftAtReader) {
    try {
      await followReaderPayment(deps, left.orgId, left.id, 'cancel', now);
    } catch (err) {
      onError(err, { paymentId: left.id });
    }
  }

  const stuckRefunds = await db.system
    .select()
    .from(refunds)
    .where(
      and(eq(refunds.status, 'pending'), isNull(refunds.providerRefundId), ne(refunds.provider, MANUAL_PROVIDER), lte(refunds.createdAt, before)),
    );
  for (const stuck of stuckRefunds) {
    try {
      const provider = findProvider(deps.payments, stuck.provider);
      const [payment] = await db.withOrg(stuck.orgId, (tx) =>
        tx.select({ providerPaymentId: payments.providerPaymentId }).from(payments).where(eq(payments.id, stuck.paymentId)),
      );
      if (!provider || !payment?.providerPaymentId) continue;
      const result = await provider.refund(account(stuck.orgId), {
        idempotencyKey: stuck.idempotencyKey,
        firstSentAt: stuck.createdAt,
        providerPaymentId: payment.providerPaymentId,
        amount: { amount: stuck.amount, currency: stuck.currency },
        ...(stuck.reason ? { reason: stuck.reason } : {}),
      });
      await db.withOrg(stuck.orgId, (tx) => applyRefundResult(tx, stuck.id, result));
    } catch (err) {
      onError(err, { refundId: stuck.id });
    }
  }
}
