import { randomUUID } from 'node:crypto';
import type { PaymentEvent } from '@openjim/provider-kit';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { payments, refunds } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { HttpError } from '../../lib/errors.js';
import { applyPaymentOutcome } from './charging.js';
import type { BillingDeps } from './provider.js';
import { followReaderPayment } from './reader-payments.js';
import { refundTax, releaseRefund } from './refunds.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Apply one event from a provider's webhook. Events that concern payments
 * OpenJim does not know, and event types it keeps no record of (disputes,
 * method updates, payouts), are ignored. Replaying an event changes nothing.
 */
export async function handleProviderEvent(
  deps: BillingDeps,
  provider: string,
  event: PaymentEvent,
  now: Date,
  /** Set when the webhook address names an organization: events can then only touch that organization's records. */
  scopeOrgId?: string,
): Promise<void> {
  const { db } = deps;
  const inScope = <T extends { orgId: string }>(row: T | undefined): T | undefined =>
    row && (!scopeOrgId || row.orgId === scopeOrgId) ? row : undefined;
  // A webhook carries no organization, so the payment is found with system
  // access first; everything after that runs confined to its organization.
  const findPayment = async (providerPaymentId: string) =>
    inScope(
      (
        await db.system
          .select({ id: payments.id, orgId: payments.orgId, tender: payments.tender })
          .from(payments)
          .where(
            and(
              eq(payments.provider, provider),
              eq(payments.providerPaymentId, providerPaymentId),
              scopeOrgId ? eq(payments.orgId, scopeOrgId) : undefined,
            ),
          )
      )[0],
    );

  if (event.type === 'payment.succeeded' || event.type === 'payment.failed') {
    let payment = await findPayment(event.providerPaymentId);
    const ownId = event.metadata?.paymentId;
    if (!payment && ownId && UUID.test(ownId)) {
      // The webhook can overtake the provider's direct answer, before the
      // provider's id is stored. The metadata sent with the charge identifies the payment.
      [payment] = await db.system
        .select({ id: payments.id, orgId: payments.orgId, tender: payments.tender })
        .from(payments)
        .where(and(eq(payments.id, ownId), eq(payments.provider, provider), isNull(payments.providerPaymentId)));
      payment = inScope(payment);
    }
    if (!payment) return;
    const paymentId = payment.id;
    if (event.type === 'payment.failed' && payment.tender === 'reader') {
      // One card was declined. The reader may still take another for the same payment, so this is only a reason to ask.
      await followReaderPayment(deps, payment.orgId, paymentId, 'look', now);
      return;
    }
    await db.withOrg(payment.orgId, async (tx) => {
      if (event.type === 'payment.failed') {
        const outcome = { status: 'failed', providerPaymentId: event.providerPaymentId, reason: event.reason, retryable: event.retryable } as const;
        return applyPaymentOutcome(tx, paymentId, outcome, now, 'webhook');
      }
      const [row] = await tx.select({ amount: payments.amount, currency: payments.currency }).from(payments).where(eq(payments.id, paymentId));
      // An amount other than the one invoiced does not settle the invoice.
      if (!row || row.amount !== event.amount.amount || row.currency !== event.amount.currency) return;
      const outcome = { status: 'succeeded', providerPaymentId: event.providerPaymentId, amount: event.amount } as const;
      return applyPaymentOutcome(tx, paymentId, outcome, now, 'webhook');
    });
    return;
  }

  if (event.type === 'refund.updated') {
    const found = await findPayment(event.providerPaymentId);
    if (found) await db.withOrg(found.orgId, (tx) => applyRefundEvent(tx, provider, found.id, event));
  }
}

async function applyRefundEvent(tx: Tx, provider: string, paymentId: string, event: Extract<PaymentEvent, { type: 'refund.updated' }>): Promise<void> {
  // Everything that changes a refund locks its payment first, so what is read below stays true.
  const [payment] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
  if (!payment) return;
  const { providerRefundId, status } = event;
  const made = await tx.select().from(refunds).where(eq(refunds.paymentId, payment.id));
  const known = made.find((r) => r.providerRefundId === providerRefundId);
  if (known) {
    if (known.status === 'failed') return;
    if (status === 'failed') await releaseRefund(tx, known);
    else if (known.status === 'pending') await tx.update(refunds).set({ status: 'succeeded' }).where(eq(refunds.id, known.id));
    return;
  }

  // Either a request of ours whose answer is not recorded yet, or a refund made in the provider's dashboard.
  if (payment.currency !== event.amount.currency || event.amount.amount <= 0) return;
  const unanswered = made.filter((r) => r.status === 'pending' && !r.providerRefundId);
  const own = unanswered.find((r) => r.amount === event.amount.amount);
  if (unanswered.length && (status === 'failed' || !own)) {
    // Which of the two it is, and what is left of the payment, is known once our request is answered. Providers send again what was not accepted.
    throw new HttpError(503, 'try_again_later', 'A refund of this payment is still being processed');
  }
  if (status === 'failed') return;
  let amount: number;
  let taxAmount: number;
  if (own) {
    ({ amount, taxAmount } = own);
    await tx.update(refunds).set({ status: 'succeeded', providerRefundId }).where(eq(refunds.id, own.id));
  } else {
    amount = Math.min(event.amount.amount, payment.amount - payment.refundedAmount);
    if (amount <= 0) return;
    taxAmount = await refundTax(tx, payment.invoiceId, amount);
    const id = randomUUID();
    await tx.insert(refunds).values({
      id,
      orgId: payment.orgId,
      paymentId: payment.id,
      provider,
      providerRefundId,
      status: 'succeeded',
      amount,
      taxAmount,
      currency: payment.currency,
      reason: 'Refunded at the payment provider',
      idempotencyKey: `refund_${id}`,
    });
    await tx
      .update(payments)
      .set({ refundedAmount: payment.refundedAmount + amount })
      .where(eq(payments.id, payment.id));
  }
  await emit(tx, payment.orgId, 'payment.refunded', { paymentId: payment.id, invoiceId: payment.invoiceId, amount, taxAmount, currency: payment.currency });
}
