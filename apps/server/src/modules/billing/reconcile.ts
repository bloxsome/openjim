import type { PaymentEvent, PaymentProvider } from '@openjim/provider-kit';
import { and, eq, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import { invoices, payments, refunds } from '../../db/schema.js';
import { byGym } from '../../lib/gyms.js';
import { applyPaymentOutcome, collect, RECONCILE_AFTER_MS, toAttempt } from './charging.js';
import { account, findProvider, MANUAL_PROVIDER, type BillingDeps } from './provider.js';
import { followReaderPayment } from './reader-payments.js';
import { applyRefundResult } from './refunds.js';
import { handleProviderEvent } from './webhooks.js';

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
  await byGym(stuckPayments, async (stuck) => {
    try {
      const attempt = await db.withOrg(stuck.orgId, async (tx) => {
        const [payment] = await tx
          .select()
          .from(payments)
          .where(and(eq(payments.id, stuck.id), eq(payments.status, 'pending'), isNull(payments.providerPaymentId)))
          .for('update', { skipLocked: true });
        if (!payment) return;
        if (payment.tender === 'reader') return 'never shown';
        // From before the method was kept with the payment, and its membership has lost the method since.
        if (!payment.providerMethodId) throw new Error('There is no record of what this charge was made to; look it up at the payment provider');
        const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, payment.invoiceId));
        return toAttempt(payment, invoice!);
      });
      if (!attempt) return;
      if (attempt === 'never shown') {
        // Lost before any reader was asked for a card, so nobody can have paid it.
        await db.withOrg(stuck.orgId, (tx) => applyPaymentOutcome(tx, stuck.id, { status: 'failed', reason: 'canceled', retryable: false }, now, 'charge'));
        return;
      }
      const result = await collect(deps, attempt, now);
      if (!result) throw new Error('Payment provider unreachable');
      if (result.status === 'failed') return;
      const [invoice] = await db.withOrg(stuck.orgId, (tx) =>
        tx.select({ status: invoices.status }).from(invoices).innerJoin(payments, eq(payments.invoiceId, invoices.id)).where(eq(payments.id, stuck.id)),
      );
      if (invoice?.status === 'void') throw new Error('A charge went through for an invoice that had been called off; refund it from the invoice');
    } catch (err) {
      onError(err, { paymentId: stuck.id });
    }
  });

  const leftAtReader = await db.system
    .select({ id: payments.id, orgId: payments.orgId })
    .from(payments)
    .where(and(eq(payments.status, 'pending'), eq(payments.tender, 'reader'), isNotNull(payments.providerPaymentId), lte(payments.createdAt, before)));
  await byGym(leftAtReader, async (left) => {
    try {
      await followReaderPayment(deps, left.orgId, left.id, 'cancel', now);
    } catch (err) {
      onError(err, { paymentId: left.id });
    }
  });

  const stuckRefunds = await db.system
    .select()
    .from(refunds)
    .where(
      and(eq(refunds.status, 'pending'), isNull(refunds.providerRefundId), ne(refunds.provider, MANUAL_PROVIDER), lte(refunds.createdAt, before)),
    );
  await byGym(stuckRefunds, async (stuck) => {
    try {
      const provider = findProvider(deps.payments, stuck.provider);
      const [payment] = await db.withOrg(stuck.orgId, (tx) =>
        tx.select({ providerPaymentId: payments.providerPaymentId }).from(payments).where(eq(payments.id, stuck.paymentId)),
      );
      if (!provider || !payment?.providerPaymentId) return;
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
  });
}

/** By when a webhook should have told how a payment or a refund ended, if it ended soon. Bank debits take days. */
const SETTLE_AFTER_MS = 86_400_000;

/**
 * Ask the provider about payments and refunds that it accepted and that have been pending since. Its webhook normally
 * says how they end, but providers stop sending one that does not get through. The answer is treated like that webhook,
 * so it does not matter if both arrive. Payments at a card reader are followed by `reconcile`.
 */
export async function askAboutPending(deps: BillingDeps, now: Date, onError: (err: unknown, what: object) => void): Promise<void> {
  const { db } = deps;
  const before = new Date(now.getTime() - SETTLE_AFTER_MS);
  const ask = async (row: { orgId: string; provider: string }, what: object, look: (provider: PaymentProvider) => Promise<PaymentEvent | undefined>) => {
    try {
      const provider = findProvider(deps.payments, row.provider);
      if (!provider) throw new Error(`Payment provider "${row.provider}" is not installed on this server`);
      const event = await look(provider);
      if (event) await handleProviderEvent(deps, row.provider, event, now, row.orgId);
    } catch (err) {
      onError(err, what);
    }
  };

  const pendingPayments = await db.system
    .select({ id: payments.id, orgId: payments.orgId, provider: payments.provider, providerPaymentId: payments.providerPaymentId })
    .from(payments)
    .where(and(eq(payments.status, 'pending'), isNotNull(payments.providerPaymentId), isNull(payments.tender), lte(payments.createdAt, before)));
  await byGym(pendingPayments, async (row) => {
    await ask(row, { paymentId: row.id }, async (provider) => {
      const providerPaymentId = row.providerPaymentId!;
      const state = await provider.chargeState(account(row.orgId), providerPaymentId);
      if (state.status === 'pending') return undefined;
      if (state.status === 'failed') return { type: 'payment.failed', providerPaymentId, reason: state.reason, retryable: state.retryable, metadata: {} };
      return { type: 'payment.succeeded', providerPaymentId, amount: state.amount, metadata: {} };
    });
  });

  const pendingRefunds = await db.system
    .select({ orgId: refunds.orgId, refund: refunds, providerPaymentId: payments.providerPaymentId })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(and(eq(refunds.status, 'pending'), isNotNull(refunds.providerRefundId), lte(refunds.createdAt, before)));
  await byGym(pendingRefunds, async ({ refund, providerPaymentId }) => {
    await ask(refund, { refundId: refund.id }, async (provider) => {
      const providerRefundId = refund.providerRefundId!;
      const { status } = await provider.refundState(account(refund.orgId), providerRefundId);
      if (status === 'pending') return undefined;
      return { type: 'refund.updated', providerRefundId, providerPaymentId: providerPaymentId!, status, amount: { amount: refund.amount, currency: refund.currency } };
    });
  });
}
