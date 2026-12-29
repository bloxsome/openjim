import type { api } from '@openjim/contracts';
import type { ChargeResult, DeclineReason } from '@openjim/provider-kit';
import { and, asc, count, eq, gt } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { invoices, paymentMethods, payments, people, plans, subscriptions } from '../../db/schema.js';
import { alreadySent, badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { addDays, localDate, zonedTimeToUtc } from '../../lib/time.js';
import { usableMethod } from '../families/relations.js';
import { orgTimezone } from '../timezone.js';
import { collect, DECLINE_MESSAGES, interruptedAttempt, isSettling, methodToCharge, startAttempt, type Attempt } from './charging.js';
import { createInvoice, findTaxRate, priced, type Sale } from './invoices.js';
import { addLocalDays } from './periods.js';
import { MANUAL_PROVIDER, providerUnavailable, type BillingDeps } from './provider.js';
import { getBillingSettings } from './settings.js';
import { lockInvoice, payInvoice, recordManualPayment } from './subscriptions.js';
import { totalOf } from './tax.js';
import { creditsFor, newGrid, periodFrom, periodSale, type Grid } from './terms.js';

export type PlanRow = typeof plans.$inferSelect;

type PaymentChoice = { type: 'manual'; note?: string | undefined } | { type: 'method'; paymentMethodId: string };

export interface PurchaseInput {
  orgId: string;
  personId: string;
  planId: string;
  payment: PaymentChoice;
  /** The member who is buying, for themselves or a child. Only their own methods will do. Left out for staff. */
  chosenBy?: string;
  /** Made by the client. The same id never sells a second time. */
  requestId: string;
  /** The first day of a recurring membership, at the gym. Today when left out. */
  startsOn?: string | undefined;
  now: Date;
}

/** How far ahead a membership can be sold. */
const AHEAD_DAYS = 365;

/** The stored method, if this person can be charged to it. Locks their family, which has to come before locking a membership. */
export async function assertMethod(tx: Tx, personId: string, methodId: string, chosenBy?: string): Promise<string> {
  const method = await usableMethod(tx, personId, methodId, chosenBy);
  if (!method) throw badRequest('Unknown payment method');
  return method;
}

interface FirstPeriod {
  start: Date;
  end: Date | null;
  sale: Sale;
  credits: number | null;
  zone: string;
  /** Recurring plans only. */
  grid?: Grid;
  days?: { days: number; ofDays: number };
}

/** What a plan covers and charges when it is sold. */
async function firstPeriod(tx: Tx, orgId: string, plan: PlanRow, startsOn: string | undefined, now: Date): Promise<FirstPeriod> {
  const zone = await orgTimezone(tx, orgId);
  const taxRate = await findTaxRate(tx, plan.taxRateId);
  const today = localDate(now, zone);
  if (plan.kind !== 'recurring') {
    if (startsOn && startsOn !== today) throw badRequest('Only a recurring membership can start on another day');
    const sale: Sale = { item: { kind: 'plan', planId: plan.id }, description: plan.name, quantity: 1, unitAmount: plan.priceAmount, taxRate };
    return { start: now, end: plan.expiresAfterDays === null ? null : addLocalDays(now, plan.expiresAfterDays, zone), sale, credits: plan.classCredits, zone };
  }
  if (startsOn && startsOn < today) throw badRequest('A membership can start today at the earliest');
  if (startsOn && startsOn > addDays(today, AHEAD_DAYS)) throw badRequest('A membership can start a year from now at the latest');
  const start = startsOn && startsOn > today ? zonedTimeToUtc(startsOn, '00:00', zone) : now;
  const grid = newGrid(plan, start, (await getBillingSettings(tx)).billingDay, zone);
  const period = periodFrom(plan, start, grid);
  return { start, end: period.end, sale: periodSale(plan, plan.name, plan.priceAmount, taxRate, period), credits: creditsFor(plan.classCredits, period), zone, grid, days: period };
}

/** What someone would pay for a plan now, before they do. */
export async function firstCharge(tx: Tx, orgId: string, planId: string, startsOn: string | undefined, now: Date): Promise<z.infer<typeof api.FirstCharge>> {
  const [plan] = await tx.select().from(plans).where(eq(plans.id, planId));
  if (!plan || !plan.active || plan.trial) throw notFound('This plan is not for sale');
  const first = await firstPeriod(tx, orgId, plan, startsOn, now);
  return {
    startsAt: first.start.toISOString(),
    periodEnd: first.end?.toISOString() ?? null,
    ...priced(first.sale),
    currency: plan.currency,
    days: first.days?.days ?? null,
    ofDays: first.days?.ofDays ?? null,
    credits: first.credits,
    renewalAmount: plan.kind === 'recurring' ? totalOf(plan.priceAmount, first.sale.taxRate) : null,
    timezone: first.zone,
  };
}

interface Started {
  subscriptionId: string;
  invoiceId: string;
  /** The charge still to be made, or to be asked about again. */
  attempt?: Attempt | undefined;
  /** Set when this request has been made before and its charge was declined. */
  declined?: DeclineReason;
}

export const declined = (reason: DeclineReason) => new HttpError(402, 'payment_failed', DECLINE_MESSAGES[reason]);

/** Whether a repeated request asks for the sale it made. The payment is that of the first charge, because the membership may be billed to another method by now. */
async function samePurchase(tx: Tx, sub: typeof subscriptions.$inferSelect, invoiceId: string, input: PurchaseInput): Promise<boolean> {
  if (sub.planId !== input.planId) return false;
  const day = (at: Date) => localDate(at, sub.billingTimezone);
  // Without a day it starts at once, so it cannot have been made for a day still to come.
  if (input.startsOn ? day(sub.startedAt) !== input.startsOn : day(sub.startedAt) > day(input.now)) return false;
  return samePayment(tx, invoiceId, input.payment);
}

/** Whether a repeated request pays an invoice as the first one did. Read from its first charge. */
export async function samePayment(tx: Tx, invoiceId: string, payment: PaymentChoice | undefined): Promise<boolean> {
  const [charge] = await tx.select().from(payments).where(eq(payments.invoiceId, invoiceId)).orderBy(asc(payments.createdAt)).limit(1);
  if (!charge) return true;
  if (!payment) return false;
  if (payment.type === 'manual') return charge.provider === MANUAL_PROVIDER && charge.note === (payment.note ?? null);
  const [method] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, payment.paymentMethodId));
  // One removed since cannot be compared any more.
  return !method || (charge.provider === method.provider && charge.providerMethodId === method.providerMethodId);
}

/** The sale an earlier request with this id made, or tried to make. */
async function repeatedPurchase(tx: Tx, input: PurchaseInput): Promise<Started | undefined> {
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.requestId, input.requestId));
  if (!sub) return undefined;
  if (sub.personId !== input.personId) throw conflict('This request id was already used for something else');
  const [invoice] = await tx.select().from(invoices).where(eq(invoices.subscriptionId, sub.id)).orderBy(asc(invoices.periodStart)).limit(1);
  const sale = { subscriptionId: sub.id, invoiceId: invoice!.id };
  if (invoice!.status === 'void') {
    const [failed] = await tx
      .select({ reason: payments.failureReason })
      .from(payments)
      .where(and(eq(payments.invoiceId, invoice!.id), eq(payments.status, 'failed')));
    // Nothing was sold, whatever is asked for now.
    if (failed) return { ...sale, declined: failed.reason as DeclineReason };
  }
  if (!(await samePurchase(tx, sub, invoice!.id, input))) throw alreadySent();
  return { ...sale, attempt: await interruptedAttempt(tx, invoice!) };
}

/**
 * Sell a plan: create the subscription and its first invoice, then collect.
 * A declined first payment sells nothing: the caller gets 402, the invoice is
 * void and the subscription is left canceled as a record of the attempt. A
 * repeated request gets the outcome of the first, however that went.
 */
export async function purchase(deps: BillingDeps, input: PurchaseInput): Promise<{ subscriptionId: string; invoiceId: string }> {
  const { now } = input;
  const started = await deps.db.withOrg(input.orgId, async (tx): Promise<Started> => {
    const earlier = await repeatedPurchase(tx, input);
    if (earlier) return earlier;
    const [person] = await tx.select({ id: people.id }).from(people).where(eq(people.id, input.personId));
    if (!person) throw notFound('Person not found');
    const [plan] = await tx.select().from(plans).where(eq(plans.id, input.planId));
    if (!plan || !plan.active || plan.trial) throw badRequest('This plan is not for sale');

    const paymentMethodId = input.payment.type === 'method' ? await assertMethod(tx, person.id, input.payment.paymentMethodId, input.chosenBy) : null;
    const first = await firstPeriod(tx, input.orgId, plan, input.startsOn, now);

    const [sub] = await tx
      .insert(subscriptions)
      .values({
        orgId: input.orgId,
        personId: person.id,
        planId: plan.id,
        status: 'past_due',
        priceAmount: plan.priceAmount,
        currency: plan.currency,
        paymentMethodId,
        startedAt: first.start,
        currentPeriodStart: first.start,
        currentPeriodEnd: first.end,
        creditsRemaining: first.credits,
        billingTimezone: first.zone,
        billingAnchor: first.grid?.billingDay ? first.grid.anchor : null,
        billingDay: first.grid?.billingDay ?? null,
        requestId: input.requestId,
      })
      .onConflictDoNothing({ target: [subscriptions.orgId, subscriptions.requestId] })
      .returning();
    // The same request, sent twice at once: the other one has just finished writing.
    if (!sub) return (await repeatedPurchase(tx, input))!;
    const invoice = await createInvoice(tx, {
      orgId: input.orgId,
      personId: person.id,
      subscriptionId: sub.id,
      description: plan.name,
      currency: plan.currency,
      periodStart: first.start,
      periodEnd: first.end,
      sales: [first.sale],
    });

    let attempt: Attempt | undefined;
    if (invoice!.amount === 0) await payInvoice(tx, invoice!, sub, now);
    else if (input.payment.type === 'manual') await recordManualPayment(tx, invoice!, sub, input.payment.note, now);
    else attempt = await startAttempt(tx, invoice!, paymentMethodId!, false);
    return { subscriptionId: sub.id, invoiceId: invoice!.id, attempt };
  });

  if (started.declined) throw declined(started.declined);
  if (started.attempt) {
    const result = await collect(deps, started.attempt, now);
    if (!result) throw providerUnavailable();
    if (result.status === 'failed') throw declined(result.reason);
  }
  return { subscriptionId: started.subscriptionId, invoiceId: started.invoiceId };
}

const hasProviderPaymentInFlight = async (tx: Tx, invoiceId: string): Promise<boolean> => {
  const rows = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.invoiceId, invoiceId), eq(payments.status, 'pending')));
  return rows.length > 0;
};

/** Staff took the money outside OpenJim. Brings a past-due membership back. */
export async function markInvoicePaid(deps: BillingDeps, orgId: string, invoiceId: string, note: string | undefined, now: Date): Promise<void> {
  await deps.db.withOrg(orgId, async (tx) => {
    const locked = await lockInvoice(tx, invoiceId);
    if (!locked) throw notFound('Invoice not found');
    if (locked.invoice.status !== 'open') throw conflict(`This invoice is ${locked.invoice.status}`);
    if (await hasProviderPaymentInFlight(tx, invoiceId)) throw conflict('A payment for this invoice is still being processed');
    await recordManualPayment(tx, locked.invoice, locked.sub, note, now);
  });
}

/** How many cards a member can try on an overdue membership in a day without staff. */
const MEMBER_CARDS_PER_DAY = 5;

/** Every change of the method of an overdue membership charges it at once. The membership must be locked. */
export async function assertFewCardsTried(tx: Tx, subscriptionId: string, now: Date): Promise<void> {
  const [recent] = await tx
    .select({ n: count() })
    .from(payments)
    .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
    .where(and(eq(invoices.subscriptionId, subscriptionId), eq(payments.methodChangedBy, 'member'), gt(payments.createdAt, new Date(now.getTime() - 86_400_000))));
  if (recent!.n >= MEMBER_CARDS_PER_DAY) throw new HttpError(429, 'rate_limited', 'That was a lot of payment methods for one day. Try again tomorrow or ask the gym');
}

/**
 * Charge an open invoice now with the payment method of its subscription or appointment. Counts as
 * an attempt, so a failure moves the invoice along the retry schedule.
 *
 * When an earlier charge was interrupted, its outcome is learned first, from
 * the method it was made with. Only once that is known to have failed is the
 * method the subscription has now charged; before that, both might go through.
 *
 * With `methodChangedBy` the method has just been changed, and a failure of it
 * leaves the retry schedule alone.
 */
export async function retryInvoice(deps: BillingDeps, orgId: string, invoiceId: string, now: Date, methodChangedBy?: 'member' | 'staff'): Promise<ChargeResult> {
  const { attempt, replay } = await deps.db.withOrg(orgId, async (tx) => {
    const locked = await lockInvoice(tx, invoiceId);
    if (!locked) throw notFound('Invoice not found');
    const { invoice, sub } = locked;
    if (invoice.status !== 'open') throw conflict(`This invoice is ${invoice.status}`);
    const methodId = await methodToCharge(tx, invoice, sub);
    if (!methodId) throw conflict('This invoice has no payment method to charge; mark it paid instead');
    if (await isSettling(tx, invoice.id)) throw conflict('A payment for this invoice is still being processed');
    const interrupted = await interruptedAttempt(tx, invoice);
    if (interrupted) return { attempt: interrupted, replay: true };
    // Checked again here: requests sent at once have all passed the check before the method was changed.
    if (sub && methodChangedBy === 'member') await assertFewCardsTried(tx, sub.id, now);
    return { attempt: await startAttempt(tx, invoice, methodId, true, methodChangedBy), replay: false };
  });
  const result = await collect(deps, attempt, now);
  if (!result) throw providerUnavailable();
  if (!replay || result.status !== 'failed') return result;
  const [after] = await deps.db.withOrg(orgId, (tx) => tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, invoiceId)));
  return after?.status === 'open' ? retryInvoice(deps, orgId, invoiceId, now, methodChangedBy) : result;
}
