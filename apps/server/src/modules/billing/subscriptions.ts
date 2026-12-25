import type { api } from '@openjim/contracts';
import { and, asc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { invoices, payments, people, plans, subscriptions } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { conflict, notFound } from '../../lib/errors.js';
import { leadConverted } from '../leads/pipeline.js';
import { afterHold, agreedHold, dropHold, endHold } from './holds.js';
import type { InvoiceRow } from './invoices.js';
import { dropScheduledSwitch } from './plan-switches.js';
import { MANUAL_PROVIDER } from './provider.js';

export type SubscriptionRow = typeof subscriptions.$inferSelect;

/**
 * The invoice that sold the subscription, as opposed to a renewal. While it is
 * unpaid the subscription is held as 'past_due' (which admits nobody) and only
 * becomes 'active' when the money arrives or is on its way.
 */
export const isFirstInvoice = (invoice: InvoiceRow, sub: SubscriptionRow): boolean => invoice.periodStart?.getTime() === sub.startedAt.getTime();

export const hasEnded = (sub: SubscriptionRow): boolean => sub.status === 'canceled' || sub.status === 'expired';

/**
 * Lock an invoice and its subscription. The subscription is always locked
 * first, here and in cancellation, so two transactions cannot deadlock.
 * With `skipLocked`, there is nothing to find while somebody else holds either of them.
 */
export async function lockInvoice(tx: Tx, invoiceId: string, how?: { skipLocked: true }): Promise<{ invoice: InvoiceRow; sub: SubscriptionRow | undefined } | undefined> {
  const [peek] = await tx.select({ subscriptionId: invoices.subscriptionId }).from(invoices).where(eq(invoices.id, invoiceId));
  if (!peek) return undefined;
  let sub: SubscriptionRow | undefined;
  if (peek.subscriptionId) {
    [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, peek.subscriptionId)).for('update', how);
    if (!sub) return undefined;
  }
  const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for('update', how);
  return invoice && { invoice, sub };
}

export async function endSubscription(tx: Tx, sub: SubscriptionRow, status: 'canceled' | 'expired', reason: string, now: Date): Promise<void> {
  await tx.update(subscriptions).set({ status, endedAt: now }).where(eq(subscriptions.id, sub.id));
  await dropHold(tx, sub.id, now);
  await dropScheduledSwitch(tx, sub.id);
  await emit(tx, sub.orgId, 'subscription.ended', { subscriptionId: sub.id, personId: sub.personId, reason });
}

export async function emitRenewed(tx: Tx, sub: SubscriptionRow): Promise<void> {
  await emit(tx, sub.orgId, 'subscription.renewed', {
    subscriptionId: sub.id,
    personId: sub.personId,
    periodEnd: sub.currentPeriodEnd!.toISOString(),
  });
}

/** A first purchase has been paid for (or its bank debit accepted): the membership begins. */
export async function activateSubscription(tx: Tx, sub: SubscriptionRow): Promise<void> {
  await tx.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.id, sub.id));
  await emit(tx, sub.orgId, 'subscription.started', { subscriptionId: sub.id, personId: sub.personId, planId: sub.planId });
  const [person] = await tx
    .update(people)
    .set({ status: 'active' })
    .where(and(eq(people.id, sub.personId), eq(people.status, 'lead')))
    .returning({ id: people.id });
  if (!person) return;
  await emit(tx, sub.orgId, 'person.updated', { personId: person.id, status: 'active' });
  await leadConverted(tx, sub.orgId, person.id);
}

/**
 * The single place an invoice becomes paid, whoever collected the money: a
 * provider charge, a webhook, staff marking it paid, or a zero-price plan.
 */
export async function payInvoice(tx: Tx, invoice: InvoiceRow, sub: SubscriptionRow | undefined, now: Date): Promise<void> {
  await tx.update(invoices).set({ status: 'paid', paidAt: now, nextAttemptAt: null }).where(eq(invoices.id, invoice.id));
  await emit(tx, invoice.orgId, 'invoice.paid', {
    invoiceId: invoice.id,
    personId: invoice.personId,
    amount: invoice.amount,
    taxAmount: invoice.taxAmount,
    currency: invoice.currency,
  });
  if (sub?.status !== 'past_due') return;
  if (isFirstInvoice(invoice, sub)) {
    await activateSubscription(tx, sub);
  } else {
    await tx.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.id, sub.id));
    await emit(tx, sub.orgId, 'subscription.recovered', { subscriptionId: sub.id, personId: sub.personId });
  }
}

export async function recordManualPayment(
  tx: Tx,
  invoice: InvoiceRow,
  sub: SubscriptionRow | undefined,
  note: string | undefined,
  now: Date,
  tender: 'cash' | 'terminal' | null = null,
): Promise<void> {
  await tx.insert(payments).values({
    orgId: invoice.orgId,
    invoiceId: invoice.id,
    provider: MANUAL_PROVIDER,
    status: 'succeeded',
    amount: invoice.amount,
    currency: invoice.currency,
    note: note ?? null,
    tender,
    // An invoice is paid by hand at most once, so this also stops a double submit.
    idempotencyKey: `inv_${invoice.id}_manual`,
  });
  await payInvoice(tx, invoice, sub, now);
}

/** What a member may change is counted over all of their memberships, so those are locked together, in one order. */
export const lockMemberships = (tx: Tx, personId: string) =>
  tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.personId, personId)).orderBy(asc(subscriptions.id)).for('update');

/** Lock a subscription, which has to be this person's when one is given. */
export async function lockSubscription(tx: Tx, subscriptionId: string, personId?: string): Promise<SubscriptionRow> {
  const [sub] = await tx
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.id, subscriptionId), personId ? eq(subscriptions.personId, personId) : undefined))
    .for('update');
  if (!sub) throw notFound('Subscription not found');
  return sub;
}

export async function cancelSubscription(tx: Tx, subscriptionId: string, personId: string | undefined, { atPeriodEnd, reason }: z.infer<typeof api.CancelSubscriptionBody>, now: Date): Promise<void> {
  const sub = await lockSubscription(tx, subscriptionId, personId);
  if (hasEnded(sub)) throw conflict('This subscription has already ended');

  if (reason) await tx.update(subscriptions).set({ cancelReason: reason }).where(eq(subscriptions.id, sub.id));

  if (!atPeriodEnd) {
    // Money that is on its way would arrive for an invoice that is no longer owed.
    const [inFlight] = await tx
      .select({ id: payments.id })
      .from(payments)
      .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
      .where(and(eq(invoices.subscriptionId, sub.id), eq(invoices.status, 'open'), eq(payments.status, 'pending')))
      .limit(1);
    if (inFlight) throw conflict('A payment for this is still being processed. Try again once it has gone through or failed');
    await endSubscription(tx, sub, 'canceled', 'canceled', now);
    // Nothing more is owed, and the retry job must not charge for a membership that is gone.
    await tx
      .update(invoices)
      .set({ status: 'void', nextAttemptAt: null })
      .where(and(eq(invoices.subscriptionId, sub.id), eq(invoices.status, 'open')));
    return;
  }

  const [plan] = await tx.select({ kind: plans.kind }).from(plans).where(eq(plans.id, sub.planId));
  if (plan?.kind !== 'recurring' || !sub.currentPeriodEnd) throw conflict('Only a recurring membership can be canceled at the end of its period');
  if (sub.cancelAtPeriodEnd) return;
  await dropScheduledSwitch(tx, sub.id);
  const hold = await agreedHold(tx, sub.id);
  // On hold without an end the paid time would never run out. It runs from now on instead.
  const { currentPeriodEnd } = hold && !hold.endsAt ? await endHold(tx, sub, hold, now) : (afterHold(sub, hold) ?? sub);
  await tx.update(subscriptions).set({ cancelAtPeriodEnd: true }).where(eq(subscriptions.id, sub.id));
  await emit(tx, sub.orgId, 'subscription.cancel_scheduled', {
    subscriptionId: sub.id,
    personId: sub.personId,
    endsAt: currentPeriodEnd!.toISOString(),
  });
}

/** Undo a cancellation that has not taken effect yet. */
export async function resumeSubscription(tx: Tx, subscriptionId: string, personId?: string): Promise<void> {
  const sub = await lockSubscription(tx, subscriptionId, personId);
  if (hasEnded(sub)) throw conflict('This subscription has already ended');
  if (!sub.cancelAtPeriodEnd) return;
  await tx.update(subscriptions).set({ cancelAtPeriodEnd: false, cancelReason: null }).where(eq(subscriptions.id, sub.id));
  await emit(tx, sub.orgId, 'subscription.cancel_reverted', { subscriptionId: sub.id, personId: sub.personId });
}
