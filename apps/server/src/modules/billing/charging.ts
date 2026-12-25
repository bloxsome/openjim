import type { ChargeInput, ChargeResult, DeclineReason } from '@openjim/provider-kit';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, invoices, paymentMethods, payments, providerCustomers, subscriptions } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { idFrom } from '../../lib/crypto.js';
import { conflict } from '../../lib/errors.js';
import type { InvoiceRow, PaymentRow } from './invoices.js';
import { applySwitch, chargingSwitch, failSwitch, type SwitchRow } from './plan-switches.js';
import { releaseSale } from '../retail/stock.js';
import { account, findProvider, type BillingDeps } from './provider.js';
import { activateSubscription, emitRenewed, endSubscription, hasEnded, isFirstInvoice, lockInvoice, payInvoice, type SubscriptionRow } from './subscriptions.js';

/**
 * The subscription engine. OpenJim decides what is owed and when; a payment
 * provider is only asked to charge or refund a stored method.
 *
 * Charging never happens inside a database transaction. Every charge is three
 * steps:
 *   1. one transaction writes the invoice and a 'pending' payment row holding
 *      the idempotency key, and commits;
 *   2. the provider is called with that key;
 *   3. a second transaction records the outcome.
 * A crash or network error between 1 and 3 therefore cannot lose a successful
 * charge or cause a second one: the payment row is still 'pending' with no
 * provider reference, and `reconcile` replays the same key to learn what
 * happened. Refunds follow the same pattern.
 *
 * A restored backup knows nothing of the charges made after it. What the
 * server bills by itself therefore gets an id made from what is billed, and a
 * payment one made from its key, so that the restored server asks for the same
 * charge again. The provider answers with the first one.
 */

/**
 * Days to wait before charging a failed renewal again: after the first
 * failure, after the second, after the third. When the last retry also fails
 * the invoice is written off and the membership ends.
 */
export const RETRY_SCHEDULE_DAYS = [3, 5, 7] as const;

/** A payment left 'pending' without a provider reference for this long was interrupted and is replayed. */
export const RECONCILE_AFTER_MS = 5 * 60_000;

const DAY_MS = 86_400_000;

/** How old a backup may be for its charges, other than renewals, to be looked for at the provider. */
const BACKUP_DAYS = 30;

/**
 * When a charge may first have been sent, which is before it was written down here if this database was restored since.
 * Staff and members see for themselves what they pay for, so it only concerns charges made while nobody is there.
 */
function firstSentAt(payment: PaymentRow, invoice: InvoiceRow): Date {
  if (!payment.offSession) return payment.createdAt;
  // A renewal is due when its period starts.
  const due = invoice.periodStart ?? new Date(payment.createdAt.getTime() - BACKUP_DAYS * DAY_MS);
  return due < payment.createdAt ? due : payment.createdAt;
}

export const DECLINE_MESSAGES: Record<DeclineReason, string> = {
  insufficient_funds: 'The payment was declined: insufficient funds',
  card_declined: 'The payment was declined',
  expired_method: 'The payment method has expired',
  authentication_required: 'The payment method needs to be confirmed by its owner',
  invalid_method: 'The payment method can no longer be used',
  canceled: 'The payment was canceled',
  amount_refused: 'The payment provider does not accept this amount for this payment method. Nothing was charged. Pay another way',
  unknown: 'The payment failed',
};

const isDeclineReason = (reason: string): reason is DeclineReason => Object.hasOwn(DECLINE_MESSAGES, reason);

/** A charge that has been written down and is ready to be sent to the provider. */
export interface Attempt {
  orgId: string;
  paymentId: string;
  provider: string;
  /** Null when the person has no customer record at the provider, so nothing can be charged. */
  input: ChargeInput | null;
}

/** A charge as it was written down. Whatever has happened to the membership or its card since, this asks for the same thing again. */
export const toAttempt = (payment: PaymentRow, invoice: InvoiceRow): Attempt => ({
  orgId: payment.orgId,
  paymentId: payment.id,
  provider: payment.provider,
  input:
    payment.providerCustomerId && payment.providerMethodId
      ? {
          idempotencyKey: payment.idempotencyKey,
          firstSentAt: firstSentAt(payment, invoice),
          customer: { providerCustomerId: payment.providerCustomerId },
          providerMethodId: payment.providerMethodId,
          amount: { amount: payment.amount, currency: payment.currency },
          offSession: payment.offSession,
          description: invoice.description,
          metadata: { orgId: invoice.orgId, invoiceId: invoice.id, paymentId: payment.id },
        }
      : null,
});

/**
 * The stored method an open invoice would be charged to now. One that belongs
 * to no membership goes to the method its appointment was booked with, to whatever the person's membership is billed to, or
 * else to the usual method of whoever the invoice goes to.
 */
export async function methodToCharge(tx: Tx, invoice: InvoiceRow, sub: SubscriptionRow | undefined): Promise<string | null> {
  if (sub) return sub.paymentMethodId;
  if (!invoice.personId) return null;
  const [booking] = await tx
    .select({ paymentMethodId: appointmentBookings.paymentMethodId })
    .from(appointmentBookings)
    .where(or(eq(appointmentBookings.invoiceId, invoice.id), eq(appointmentBookings.feeInvoiceId, invoice.id)));
  if (booking?.paymentMethodId) return booking.paymentMethodId;
  const [billed] = await tx
    .select({ id: subscriptions.paymentMethodId })
    .from(subscriptions)
    .where(and(eq(subscriptions.personId, invoice.personId), inArray(subscriptions.status, ['active', 'past_due']), isNotNull(subscriptions.paymentMethodId)))
    .orderBy(asc(subscriptions.currentPeriodEnd))
    .limit(1);
  if (billed) return billed.id;
  const [usual] = await tx
    .select({ id: paymentMethods.id })
    .from(paymentMethods)
    .where(eq(paymentMethods.personId, invoice.payerId ?? invoice.personId))
    .orderBy(desc(paymentMethods.isDefault), asc(paymentMethods.createdAt))
    .limit(1);
  return usual?.id ?? null;
}

/** A charge of this invoice that was interrupted before its outcome was recorded. */
export async function interruptedAttempt(tx: Tx, invoice: InvoiceRow): Promise<Attempt | undefined> {
  const [payment] = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.invoiceId, invoice.id), eq(payments.status, 'pending'), isNull(payments.providerPaymentId)));
  return payment && toAttempt(payment, invoice);
}

/** Why a charge of this invoice was declined, if one was. */
export async function declineOf(tx: Tx, invoiceId: string): Promise<DeclineReason | undefined> {
  const [failed] = await tx
    .select({ reason: payments.failureReason })
    .from(payments)
    .where(and(eq(payments.invoiceId, invoiceId), eq(payments.status, 'failed')));
  if (!failed?.reason) return undefined;
  // The column is text. What `applyPaymentOutcome` wrote there is a reason; anything else is a failure all the same.
  return isDeclineReason(failed.reason) ? failed.reason : 'unknown';
}

/** Whether a charge of this invoice was accepted and its money is still on its way. */
export async function isSettling(tx: Tx, invoiceId: string): Promise<boolean> {
  const [payment] = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.invoiceId, invoiceId), eq(payments.status, 'pending'), isNotNull(payments.providerPaymentId)))
    .limit(1);
  return payment !== undefined;
}

/**
 * Step 1 of a charge: count the attempt and store its payment row. Call with
 * the invoice locked and open, inside the caller's transaction. If an earlier
 * attempt was interrupted before its outcome was recorded, that attempt is
 * returned again, with the method it was made with, so its idempotency key is
 * replayed instead of charging anew. `methodChangedBy` marks a charge made
 * because the method changed: it leaves the next scheduled one where it is.
 */
export async function startAttempt(
  tx: Tx,
  invoice: InvoiceRow,
  paymentMethodId: string,
  offSession: boolean,
  methodChangedBy: PaymentRow['methodChangedBy'] = null,
): Promise<Attempt> {
  const interrupted = await interruptedAttempt(tx, invoice);
  if (interrupted) return interrupted;

  const [found] = await tx
    .select({ ownerId: paymentMethods.personId, provider: paymentMethods.provider, providerMethodId: paymentMethods.providerMethodId, providerCustomerId: providerCustomers.providerCustomerId })
    .from(paymentMethods)
    .leftJoin(providerCustomers, and(eq(providerCustomers.personId, paymentMethods.personId), eq(providerCustomers.provider, paymentMethods.provider)))
    .where(eq(paymentMethods.id, paymentMethodId));
  if (!found) throw conflict('This invoice has no payment method to charge');
  const { ownerId, ...method } = found;
  const attempt = invoice.attemptCount + 1;
  // The invoice goes to whoever's method is charged.
  const payerId = ownerId === invoice.personId ? null : ownerId;
  await tx.update(invoices).set({ attemptCount: attempt, payerId, ...(methodChangedBy ? {} : { nextAttemptAt: null }) }).where(eq(invoices.id, invoice.id));
  const idempotencyKey = `inv_${invoice.id}_a${attempt}`;
  const [payment] = await tx
    .insert(payments)
    .values({
      ...method,
      id: idFrom(idempotencyKey),
      orgId: invoice.orgId,
      invoiceId: invoice.id,
      status: 'pending',
      amount: invoice.amount,
      currency: invoice.currency,
      idempotencyKey,
      offSession,
      methodChangedBy,
    })
    .returning();
  return toAttempt(payment!, invoice);
}

/**
 * Steps 2 and 3: call the provider, then record what it said. Returns
 * undefined when the provider could not be reached; the outcome is then
 * unknown and the payment stays pending for `reconcile`.
 */
export async function collect(deps: BillingDeps, attempt: Attempt, now: Date): Promise<ChargeResult | undefined> {
  const provider = findProvider(deps.payments, attempt.provider);
  let result: ChargeResult;
  if (!provider || !attempt.input) {
    result = { status: 'failed', reason: 'invalid_method', retryable: false };
  } else {
    try {
      result = await provider.charge(account(attempt.orgId), attempt.input);
    } catch {
      return undefined;
    }
  }
  await deps.db.withOrg(attempt.orgId, (tx) => applyPaymentOutcome(tx, attempt.paymentId, result, now, 'charge'));
  return result;
}

/** A payment that waits for its outcome, with its invoice and membership locked. */
interface PendingCharge {
  payment: PaymentRow;
  invoice: InvoiceRow;
  sub: SubscriptionRow | undefined;
  /** The provider's first word on this payment; a webhook may bring it before the direct answer is recorded. */
  firstReport: boolean;
  /** The change of plan this invoice pays for, if it is one. */
  switching: SwitchRow | undefined;
}

/**
 * Record the outcome of a charge, from the provider's direct answer ('charge')
 * or from its webhook. Safe to call any number of times with the same outcome:
 * only a payment that is still pending changes anything. The exception is money
 * that arrives from a card reader after its payment was called failed. It was
 * taken, so it is recorded.
 */
export async function applyPaymentOutcome(tx: Tx, paymentId: string, outcome: ChargeResult, now: Date, via: 'charge' | 'webhook'): Promise<void> {
  const [peek] = await tx.select({ invoiceId: payments.invoiceId }).from(payments).where(eq(payments.id, paymentId));
  if (!peek) return;
  const locked = await lockInvoice(tx, peek.invoiceId);
  const [payment] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
  if (!locked || !payment) return;
  const lateFromReader = payment.status === 'failed' && payment.tender === 'reader' && outcome.status === 'succeeded';
  if (payment.status !== 'pending' && !lateFromReader) return;
  const firstReport = payment.providerPaymentId === null;
  if (via === 'charge' && !firstReport) return;
  const { invoice, sub } = locked;
  const change = sub && (await chargingSwitch(tx, sub.id));
  const charge = { payment, invoice, sub, firstReport, switching: change?.invoiceId === invoice.id ? change : undefined };
  if (outcome.status === 'failed') await chargeFailed(tx, charge, outcome, now);
  else await chargeAccepted(tx, charge, outcome, now);
}

async function chargeFailed(tx: Tx, { payment, invoice, sub, firstReport, switching }: PendingCharge, outcome: Extract<ChargeResult, { status: 'failed' }>, now: Date): Promise<void> {
  await tx
    .update(payments)
    .set({ status: 'failed', failureReason: outcome.reason, providerPaymentId: payment.providerPaymentId ?? outcome.providerPaymentId ?? null })
    .where(eq(payments.id, payment.id));
  if (invoice.status !== 'open') return;
  if (switching) {
    // Nothing was switched, so nothing is owed.
    await announceFailure(tx, invoice, outcome.reason, false, now);
    await tx.update(invoices).set({ status: 'void', nextAttemptAt: null }).where(eq(invoices.id, invoice.id));
    await failSwitch(tx, switching.id);
  } else if (payment.methodChangedBy) {
    // Somebody tried another card. The schedule goes on as if they had not.
    await emitFailure(tx, invoice, outcome.reason, invoice.nextAttemptAt !== null);
  } else if (sub) await failInvoice(tx, invoice, sub, outcome.reason, now);
  // At a card reader the buyer waits for the outcome. A bank debit that is accepted lets them walk out with the goods.
  else await failSaleInvoice(tx, invoice, outcome.reason, invoice.attemptCount > 1 || (!firstReport && payment.tender !== 'reader'), now);
}

/** The provider took the money, or a bank debit that is still settling. */
async function chargeAccepted(tx: Tx, { payment, invoice, sub, firstReport, switching }: PendingCharge, outcome: Exclude<ChargeResult, { status: 'failed' }>, now: Date): Promise<void> {
  await tx.update(payments).set({ status: outcome.status, providerPaymentId: outcome.providerPaymentId, failureReason: null }).where(eq(payments.id, payment.id));
  if (invoice.status !== 'open') {
    if (outcome.status === 'succeeded') {
      const { id: invoiceId, orgId, personId } = invoice;
      await emit(tx, orgId, 'payment.unexpected', { paymentId: payment.id, invoiceId, personId, amount: payment.amount, currency: payment.currency });
    }
    return;
  }
  if (switching) {
    const switched = await applySwitch(tx, sub!, switching, { start: invoice.periodStart!, end: invoice.periodEnd! }, now);
    // On a bank debit that is still settling, the invoice stays open. If it bounces, that is a late payment like any other.
    if (outcome.status === 'succeeded') await payInvoice(tx, invoice, switched, now);
    return;
  }
  const renewal = sub !== undefined && !isFirstInvoice(invoice, sub);
  // A renewal counts as renewed once its first charge is accepted; later attempts are recoveries.
  if (renewal && firstReport && invoice.attemptCount === 1 && sub.status === 'active') await emitRenewed(tx, sub);
  if (outcome.status === 'succeeded') {
    await payInvoice(tx, invoice, sub, now);
  } else if (sub?.status === 'past_due' && !renewal) {
    // Bank debit accepted: the membership starts now and the invoice is settled by webhook.
    await activateSubscription(tx, sub);
  }
}

/**
 * A charge for an open invoice failed. A first purchase is simply not sold. A
 * renewal goes past due and is retried on RETRY_SCHEDULE_DAYS whatever the
 * decline reason, because the member may fix their method in the meantime.
 */
async function failInvoice(tx: Tx, invoice: InvoiceRow, sub: SubscriptionRow, reason: string, now: Date): Promise<void> {
  const willRetry = await announceFailure(tx, invoice, reason, !isFirstInvoice(invoice, sub) && !hasEnded(sub), now);
  if (willRetry) {
    if (sub.status === 'active') {
      await tx.update(subscriptions).set({ status: 'past_due' }).where(eq(subscriptions.id, sub.id));
      await emit(tx, sub.orgId, 'subscription.past_due', { subscriptionId: sub.id, personId: sub.personId, invoiceId: invoice.id });
    }
    return;
  }

  if (isFirstInvoice(invoice, sub)) {
    await tx.update(invoices).set({ status: 'void', nextAttemptAt: null }).where(eq(invoices.id, invoice.id));
    if (sub.status === 'active') {
      // Started on a pending bank debit that has now bounced.
      await endSubscription(tx, sub, 'canceled', 'payment_failed', now);
    } else if (!hasEnded(sub)) {
      // Never started, so there is no subscription.ended to announce.
      await tx.update(subscriptions).set({ status: 'canceled', endedAt: now }).where(eq(subscriptions.id, sub.id));
    }
    return;
  }

  await writeOff(tx, invoice);
  if (!hasEnded(sub)) await endSubscription(tx, sub, 'canceled', 'payment_failed', now);
}

const emitFailure = (tx: Tx, invoice: InvoiceRow, reason: string, willRetry: boolean) =>
  emit(tx, invoice.orgId, 'invoice.payment_failed', { invoiceId: invoice.id, personId: invoice.personId, reason, attempt: invoice.attemptCount, willRetry });

/** The charges of an invoice that count on the retry schedule: all but those made because the method changed. */
async function scheduledAttempts(tx: Tx, invoice: InvoiceRow): Promise<number> {
  const [others] = await tx
    .select({ n: count() })
    .from(payments)
    .where(and(eq(payments.invoiceId, invoice.id), isNotNull(payments.methodChangedBy)));
  return invoice.attemptCount - others!.n;
}

/** Say that a charge failed and, when it is one to try again, put the next attempt on the schedule. */
async function announceFailure(tx: Tx, invoice: InvoiceRow, reason: string, canRetry: boolean, now: Date): Promise<boolean> {
  const delayDays = canRetry ? RETRY_SCHEDULE_DAYS[(await scheduledAttempts(tx, invoice)) - 1] : undefined;
  const willRetry = delayDays !== undefined;
  await emitFailure(tx, invoice, reason, willRetry);
  if (willRetry) {
    await tx
      .update(invoices)
      .set({ nextAttemptAt: new Date(now.getTime() + delayDays * DAY_MS) })
      .where(eq(invoices.id, invoice.id));
  }
  return willRetry;
}

async function writeOff(tx: Tx, invoice: InvoiceRow): Promise<void> {
  await tx.update(invoices).set({ status: 'uncollectible', nextAttemptAt: null }).where(eq(invoices.id, invoice.id));
  await emit(tx, invoice.orgId, 'invoice.uncollectible', { invoiceId: invoice.id, personId: invoice.personId! });
}

/**
 * A charge for something sold over the counter failed. While the buyer is still
 * at the till nothing was sold, and the stock goes back. Once they have left
 * with it the money stays owed: a purchase on account follows the retry
 * schedule of renewals, and any other waits for staff.
 */
async function failSaleInvoice(tx: Tx, invoice: InvoiceRow, reason: string, handedOver: boolean, now: Date): Promise<void> {
  const willRetry = await announceFailure(tx, invoice, reason, invoice.collectOnRenewal, now);
  if (willRetry) return;
  if (invoice.collectOnRenewal) await writeOff(tx, invoice);
  else if (!handedOver) await releaseSale(tx, invoice);
}
