import type { api } from '@openjim/contracts';
import type { DeclineReason, PaymentProvider } from '@openjim/provider-kit';
import { and, desc, eq, inArray, isNotNull, lte, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { invoices, payments, plans, planSwitches, refunds, subscriptions } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { placeInFamily } from '../families/relations.js';
import { collect, interruptedAttempt, startAttempt, type Attempt } from './charging.js';
import { afterHold, agreedHold } from './holds.js';
import { createInvoice, findTaxRate, linesOf, priced, type InvoiceLineRow, type InvoiceRow, type PaymentRow, type Sale } from './invoices.js';
import { addInterval, localDaysBetween, periodAround } from './periods.js';
import {
  assertMemberMay, assertNotPlannedByStaff, assertNotTooOften, assertOpenToMembers, assertPays, bookingsInTheWay, bookingsNotCovered, creditsToAdd, lockMemberships, type MemberActor,
} from './member-switches.js';
import { applySwitch, chargingSwitch, creditsAfter, dropScheduledSwitch, nextPlans, type SwitchRow } from './plan-switches.js';
import { MANUAL_PROVIDER, providerUnavailable, type BillingDeps } from './provider.js';
import { assertMethod, declined, type PaymentChoice, type PlanRow } from './purchasing.js';
import { refunderOf, requestIdTaken, reserveRefund, sendRefund } from './refunds.js';
import { getBillingSettings } from './settings.js';
import { paidWithMethodOf } from './subscription-views.js';
import { hasEnded, payInvoice, recordManualPayment, type SubscriptionRow } from './subscriptions.js';
import { share, totalOf } from './tax.js';
import { creditsFor, gridOf, newGrid, periodFrom, periodSale, renewalTerms, sameInterval, type Grid } from './terms.js';

/**
 * Moving a membership from one recurring plan to another.
 *
 * At the renewal, the switch waits as a row until the renewal job bills the new
 * plan. Now, the unused days of the old plan are credited and the new plan is
 * charged on one invoice. When both plans have the same billing period the
 * renewal date stays and the new plan is charged for the days left; otherwise a
 * new period begins today.
 *
 * If something is to pay, the switch happens when the payment is accepted, and
 * a declined one leaves everything as it was. If the credit is worth more than
 * the new plan costs, the difference goes back to how it was paid, at once. It
 * is not kept as a balance, which would have to be given back anyway when the
 * membership ends. A refund the provider rejects stays on the switch as owed.
 *
 * Members change their own plan through the same code. `member-switches.ts` has the rules that are only for them.
 */

interface Quote {
  sales: Sale[];
  amount: number;
  taxAmount: number;
  payBack: number;
  /** The payments the unused time was bought with, newest first. */
  paidWith: PaymentRow[];
  period: { start: Date; end: Date };
  grid: Grid;
  /** Those of the new plan, or for a member what `creditsToAdd` says. */
  credits: number | null;
}

const invoiced = (sales: Sale[]) => {
  const parts = sales.map(priced);
  return { amount: parts.reduce((n, p) => n + p.amount, 0), taxAmount: parts.reduce((n, p) => n + p.taxAmount, 0) };
};

/** The rate a line was sold at. What is credited gives back that tax, not today's. */
const rateOf = (line: InvoiceLineRow, orgId: string) =>
  line.taxRateId ? { id: line.taxRateId, orgId, name: line.taxName!, ratePpm: line.taxRatePpm!, inclusive: line.taxInclusive, active: true, createdAt: new Date(0) } : null;

/** The plan on an invoice, not the credit for the one before it. */
const soldIn = (lines: InvoiceLineRow[]) => lines.find((l) => l.kind === 'plan' && l.unitAmount >= 0);

/**
 * The invoice that sold the current period and the payments that made up its
 * value: its own, and if it was itself a switch, also those of the period it credited.
 * `began` is the invoice the period began with, which is another one after a switch that kept the renewal date.
 */
async function currentPeriod(tx: Tx, sub: SubscriptionRow): Promise<{ invoice: InvoiceRow | undefined; began: InvoiceRow | undefined; paidWith: PaymentRow[]; switched: boolean }> {
  const before = alias(plans, 'plan_before');
  const billed = await tx
    .select({
      invoice: invoices,
      switchId: planSwitches.id,
      goesOn: sql<boolean>`coalesce(${before.intervalUnit} = ${plans.intervalUnit} and ${before.intervalCount} = ${plans.intervalCount}, false)`,
    })
    .from(invoices)
    .leftJoin(planSwitches, eq(planSwitches.invoiceId, invoices.id))
    .leftJoin(before, eq(before.id, planSwitches.fromPlanId))
    .leftJoin(plans, eq(plans.id, planSwitches.toPlanId))
    .where(and(eq(invoices.subscriptionId, sub.id), isNotNull(invoices.periodStart), ne(invoices.status, 'void')))
    .orderBy(desc(invoices.periodStart));
  const chain = billed.slice(0, billed.findIndex((b) => !b.switchId) + 1);
  const ids = chain.map((b) => b.invoice.id);
  const made = ids.length ? await tx.select().from(payments).where(and(inArray(payments.invoiceId, ids), eq(payments.status, 'succeeded'))) : [];
  return { invoice: chain[0]?.invoice, began: chain.find((b) => !b.goesOn)?.invoice, switched: chain.length > 1, paidWith: ids.flatMap((id) => made.filter((p) => p.invoiceId === id)) };
}

/** Days in the whole billing period that began with this invoice, or in the one from now to `end` when there is none. */
async function wholePeriodDays(tx: Tx, began: InvoiceRow | undefined, plan: PlanRow, { anchor, zone }: Grid, now: Date, end: Date): Promise<number> {
  const sold = began && soldIn(await linesOf(tx, began.id));
  if (sold && sold.wholeAmount === null) return localDaysBetween(began.periodStart!, began.periodEnd!, zone);
  // Up to the billing day it was only part of one.
  const start = began?.periodStart ?? now;
  // A hold moves the anchor past the start of the period it interrupted, so that one is counted back from its end.
  const whole = start >= anchor ? periodAround(anchor, plan.intervalUnit!, plan.intervalCount!, start, zone) : { start: addInterval(end, plan.intervalUnit!, -plan.intervalCount!, zone), end };
  return localDaysBetween(whole.start, whole.end, zone);
}

/** Work out a switch in the middle of a period. Throws what stands against it. */
async function quoteNow(tx: Tx, sub: SubscriptionRow, from: PlanRow, to: PlanRow, now: Date, byMember: boolean): Promise<Quote> {
  if (sub.status !== 'active') throw conflict('This membership has an unpaid invoice. Settle it first, or switch at the next renewal');
  if (sub.startedAt > now) throw conflict('This membership has not started yet. Its plan can change at the next renewal');
  if (sub.currentPeriodEnd! <= now) throw conflict('This membership is just being renewed. Try again in a few minutes');
  const hold = await agreedHold(tx, sub.id);
  if (hold && hold.startsAt <= now) throw conflict('This membership is on hold. End the hold first, or switch at the next renewal');
  const { invoice, began, paidWith, switched } = await currentPeriod(tx, sub);
  if (byMember && switched) throw conflict('The plan has already changed in the period that is paid for. It can change again at the next renewal, or ask the gym');
  if (invoice && invoice.status !== 'paid') throw conflict('The current period has not been paid for yet. Settle its invoice first, or switch at the next renewal');

  const zone = sub.billingTimezone;
  const keepsDate = sameInterval(from, to);
  const unused = localDaysBetween(now, sub.currentPeriodEnd!, zone);
  if (keepsDate && unused === 0) throw conflict('This membership renews today. Switch at the renewal');

  // The credit: the unused share of what the current period was sold for, never more than is left of the money.
  const sold = invoice && soldIn(await linesOf(tx, invoice.id));
  const soldDays = invoice ? localDaysBetween(invoice.periodStart!, invoice.periodEnd!, zone) : 0;
  const rate = sold ? rateOf(sold, sub.orgId) : null;
  const creditDays = Math.min(unused, soldDays);
  const creditListed = sold && soldDays > 0 ? share(sold.unitAmount, creditDays, soldDays) : 0;
  const held = paidWith.reduce((n, p) => n + p.amount - p.refundedAmount, 0);
  const credit = Math.min(totalOf(creditListed, rate), held);

  let grid: Grid;
  let period: { start: Date; end: Date; days: number; ofDays: number };
  if (keepsDate) {
    grid = gridOf(sub);
    // What was sold may itself have been part of a period. The new price is for a whole one.
    const ofDays = await wholePeriodDays(tx, began, to, grid, now, sub.currentPeriodEnd!);
    period = { start: now, end: sub.currentPeriodEnd!, days: Math.min(unused, ofDays), ofDays };
  } else {
    grid = newGrid(to, now, (await getBillingSettings(tx)).billingDay, zone);
    period = periodFrom(to, now, grid);
  }
  const charge = periodSale(to, to.name, to.priceAmount, await findTaxRate(tx, to.taxRateId), period);
  const { amount: cost } = priced(charge);

  const sales = [charge];
  const payBack = Math.max(credit - cost, 0);
  if (byMember && payBack) throw conflict(`${to.name} costs less than the time that is already paid for. Change at the next renewal instead, or ask the gym`);
  const used = credit - payBack;
  if (used > 0) {
    const whole = used === totalOf(creditListed, rate);
    sales.push({
      item: { kind: 'plan', planId: from.id },
      description: `Unused time on ${from.name}, ${creditDays} of ${soldDays} days${payBack ? ', less what is paid back' : ''}`,
      quantity: 1,
      // A part of the credit is a sum of money, tax included, whatever the rate says: only so does the invoice come out exactly.
      unitAmount: whole ? -creditListed : -used,
      wholeAmount: sold!.wholeAmount ?? sold!.unitAmount,
      taxRate: whole || !rate ? rate : { ...rate, inclusive: true },
    });
  }
  const quote = { sales, ...invoiced(sales), payBack, paidWith, period, grid };
  if (!byMember || to.classCredits === null || sub.creditsRemaining === null) return { ...quote, credits: creditsFor(to.classCredits, period) };
  const unusedPart = { days: creditDays, ofDays: soldDays };
  const wholeDays = sold?.wholeAmount == null ? soldDays : await wholePeriodDays(tx, began, from, gridOf(sub), now, sub.currentPeriodEnd!);
  const granted = creditsFor(from.classCredits, { days: soldDays || 1, ofDays: wholeDays || 1 }) ?? 0;
  const credits = creditsToAdd({
    left: sub.creditsRemaining,
    // The gym may have changed what the plan includes since the period began.
    granted: Math.max(granted, sub.creditsRemaining),
    unused: unusedPart,
    next: to.classCredits,
    part: period,
    sameEnd: keepsDate,
  });
  if (credits === undefined) throw conflict(`More classes have been used in this period than ${to.name} includes. Change at the next renewal instead, or ask the gym`);
  return { ...quote, credits };
}

async function plansOf(tx: Tx, sub: SubscriptionRow, planId: string, byMember: boolean): Promise<{ from: PlanRow; to: PlanRow }> {
  const [from] = await tx.select().from(plans).where(eq(plans.id, sub.planId));
  const [to] = await tx.select().from(plans).where(eq(plans.id, planId));
  if (byMember) assertOpenToMembers(to, sub);
  if (!to || to.trial || !to.active) throw badRequest('This plan is not for sale');
  return { from: from!, to };
}

async function assertSwitchable(tx: Tx, sub: SubscriptionRow, from: PlanRow, to: PlanRow): Promise<void> {
  if (hasEnded(sub)) throw conflict('This membership has ended');
  if (from.kind !== 'recurring' || to.kind !== 'recurring') throw conflict('Only a recurring membership can be switched, and only to another recurring plan');
  if (from.id === to.id) throw conflict('This membership is already on this plan');
  if (to.currency !== sub.currency) throw conflict('Both plans must be priced in the same currency');
  if (sub.cancelAtPeriodEnd) throw conflict('This membership is set to end. Undo the cancellation first');
  if (await chargingSwitch(tx, sub.id)) throw conflict('Another change of plan is still being paid for. Try again in a few minutes');
}

/** When and for how much the renewal bills the new plan. */
async function quoteRenewal(tx: Tx, sub: SubscriptionRow, from: PlanRow, to: PlanRow) {
  const renews = afterHold(sub, await agreedHold(tx, sub.id));
  if (!renews) throw conflict('Nobody knows yet when this membership renews: its hold has no end yet. That has to be set first');
  const { billingDay } = await getBillingSettings(tx);
  const tax = await findTaxRate(tx, to.taxRateId);
  return renewalTerms(renews, { plan: from, tax: null }, { plan: to, tax, price: to.priceAmount }, billingDay);
}

/** A membership whose plan staff, or this member, may ask to change. */
const reachable = (subscriptionId: string, member: MemberActor | undefined) =>
  and(eq(subscriptions.id, subscriptionId), member ? or(eq(subscriptions.personId, member.personId), paidWithMethodOf(member.selfId)) : undefined);

/** What a switch would do, for staff or for the member who is asking. */
export async function previewSwitch(
  tx: Tx,
  subscriptionId: string,
  { planId, timing }: z.infer<typeof api.PlanSwitchQuery>,
  now: Date,
  member?: MemberActor,
): Promise<z.infer<typeof api.MemberPlanSwitchPreview>> {
  const [sub] = await tx.select().from(subscriptions).where(reachable(subscriptionId, member));
  if (!sub) throw notFound('Subscription not found');
  if (member) await assertMemberMay(tx, member, sub, timing);
  const { from, to } = await plansOf(tx, sub, planId, !!member);
  await assertSwitchable(tx, sub, from, to);
  const tax = await findTaxRate(tx, to.taxRateId);
  const common = { timing, currency: sub.currency, timezone: sub.billingTimezone };
  const lines = (sales: Sale[]) => sales.map((sale) => ({ description: sale.description, ...priced(sale) }));
  if (timing === 'now') {
    const quote = await quoteNow(tx, sub, from, to, now, !!member);
    const bookings = member ? await bookingsInTheWay(tx, sub, to, sameInterval(from, to) ? null : quote.period.end, now) : [];
    if (bookings.length && sub.personId !== member!.personId) throw bookingsNotCovered(false, to.name);
    const after = renewalTerms(
      { ...sub, planId: to.id, priceAmount: to.priceAmount, currentPeriodEnd: quote.period.end, billingAnchor: quote.grid.anchor, billingDay: quote.grid.billingDay },
      { plan: to, tax }, undefined, null,
    );
    return {
      ...common,
      lines: lines(quote.sales),
      amount: quote.amount,
      taxAmount: quote.taxAmount,
      payBackAmount: quote.payBack,
      payBackByHand: allocate(quote.paidWith, quote.payBack).some((p) => p.payment.provider === MANUAL_PROVIDER),
      startsAt: quote.period.start.toISOString(),
      periodEnd: quote.period.end.toISOString(),
      renewalAmount: priced(after.sale).amount,
      credits: await creditsAfter(tx, sub, { credits: quote.credits, byMember: !!member }, now),
      bookings,
    };
  }
  const terms = await quoteRenewal(tx, sub, from, to);
  return {
    ...common,
    lines: lines([terms.sale]),
    ...invoiced([terms.sale]),
    payBackAmount: 0,
    payBackByHand: false,
    startsAt: terms.period.start.toISOString(),
    periodEnd: terms.period.end.toISOString(),
    renewalAmount: totalOf(terms.price, tax),
    credits: terms.credits,
    // Nothing can be booked beyond the renewal, so the new plan finds no bookings.
    bookings: [],
  };
}

// Switching --------------------------------------------------------------------------

export interface SwitchInput extends z.infer<typeof api.SwitchPlanBody> {
  orgId: string;
  subscriptionId: string;
  byUserId: string;
  /** The member who is changing the plan. Left out for staff. */
  member?: MemberActor;
  /** The credits a member was shown. */
  expectedCredits?: number | null;
  now: Date;
}

interface Switched {
  /** The charge still to be made, or to be asked about again. */
  attempt?: Attempt | undefined;
  declined?: DeclineReason;
  refundIds?: string[];
}

/** Spread an amount over payments, taking what is left of each in turn. */
function allocate(from: PaymentRow[], amount: number): Array<{ payment: PaymentRow; amount: number }> {
  let left = amount;
  const parts: Array<{ payment: PaymentRow; amount: number }> = [];
  for (const payment of from) {
    const part = Math.min(left, payment.amount - payment.refundedAmount);
    if (part > 0) parts.push({ payment, amount: part });
    left -= part;
  }
  return parts;
}

type Refunder = { provider: PaymentProvider | undefined; partialRefunds: boolean };

/** Reserve a refund on each of these payments, which came from the membership's own invoices. */
async function reservePayBack(tx: Tx, change: SwitchRow, paidWith: PaymentRow[], amount: number, refunders: Map<string, Refunder>, byHand = false): Promise<string[]> {
  const ids = paidWith.map((p) => p.id);
  // Read again under the lock every refund takes, so that money refunded a moment ago is not given back twice.
  const locked = ids.length ? await tx.select().from(payments).where(inArray(payments.id, ids)).orderBy(payments.id).for('update') : [];
  const parts = allocate(ids.map((id) => locked.find((p) => p.id === id)!), amount);
  if (parts.reduce((n, p) => n + p.amount, 0) < amount) throw conflict('Less is left of the payments for this membership than has to be paid back');
  const refundIds: string[] = [];
  for (const part of parts) {
    const refunder = refunders.get(part.payment.provider);
    if (!refunder) throw amountChanged();
    refundIds.push(await reserveRefund(tx, part.payment, refunder, { amount: part.amount, reason: 'Change of plan', planSwitchId: change.id, byHand }));
  }
  return refundIds;
}

const amountChanged = () => new HttpError(409, 'amount_changed', 'The amounts have changed since they were shown. Check them and confirm again');

async function repeatedSwitch(tx: Tx, input: SwitchInput): Promise<Switched | undefined> {
  const [row] = await tx.select().from(planSwitches).where(eq(planSwitches.requestId, input.requestId));
  if (!row) return undefined;
  if (row.subscriptionId !== input.subscriptionId || row.toPlanId !== input.planId) throw conflict('This request id was already used for something else');
  if (row.status === 'charging') {
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, row.invoiceId!));
    return { attempt: await interruptedAttempt(tx, invoice!) };
  }
  if (row.status !== 'failed') return {};
  const [failed] = await tx.select({ reason: payments.failureReason }).from(payments).where(and(eq(payments.invoiceId, row.invoiceId!), eq(payments.status, 'failed')));
  return { declined: failed!.reason as DeclineReason };
}

/** Switch a membership to another plan, now or when it renews. A repeated request gets the outcome of the first. */
export async function switchPlan(deps: BillingDeps, input: SwitchInput): Promise<void> {
  const { orgId, subscriptionId, now } = input;
  // Asking a provider what it can refund may be a call to it, so that comes before the transaction that writes.
  const refunders = await payBackRefunders(deps, orgId, (tx) => expectedPayments(tx, input));

  const switched = await deps.db.withOrg(orgId, async (tx): Promise<Switched> => {
    const [peek] = await tx.select({ personId: subscriptions.personId }).from(subscriptions).where(eq(subscriptions.id, subscriptionId));
    // Every change to a family locks it before the memberships in it, and who pays decides which methods will do.
    if (peek) await placeInFamily(tx, peek.personId, true);
    if (peek && input.member) await lockMemberships(tx, peek.personId);
    const [sub] = await tx.select().from(subscriptions).where(reachable(subscriptionId, input.member)).for('update');
    if (!sub) throw notFound('Subscription not found');
    const earlier = await repeatedSwitch(tx, input);
    if (earlier) return earlier;
    if (input.member) {
      await assertMemberMay(tx, input.member, sub, input.timing);
      await assertNotTooOften(tx, sub.personId, now);
    }
    const { from, to } = await plansOf(tx, sub, input.planId, !!input.member);
    await assertSwitchable(tx, sub, from, to);
    return input.timing === 'now' ? switchNow(tx, input, sub, from, to, refunders) : schedule(tx, input, sub, from, to);
  }).catch(requestIdTaken);

  if (switched.declined) throw declined(switched.declined);
  if (switched.attempt) {
    const result = await collect(deps, switched.attempt, now);
    if (!result) throw providerUnavailable();
    if (result.status === 'failed') throw declined(result.reason);
  }
  // The switch stands. A refund that does not get through now is sent again by the job, and one that is rejected shows as owed.
  for (const id of switched.refundIds ?? []) await send(deps, orgId, id, refunders).catch(() => undefined);
}

const changeRow = (input: SwitchInput, sub: SubscriptionRow, to: PlanRow) => ({
  orgId: input.orgId,
  subscriptionId: sub.id,
  fromPlanId: sub.planId,
  toPlanId: to.id,
  priceAmount: to.priceAmount,
  requestId: input.requestId,
  createdBy: input.byUserId,
  byMember: !!input.member,
});

/** Tell the member when it is staff who call off what the member had planned. */
async function calledOffByStaff(tx: Tx, sub: Pick<SubscriptionRow, 'id' | 'orgId' | 'personId'>, change: SwitchRow | undefined): Promise<void> {
  if (change?.byMember) await emit(tx, sub.orgId, 'subscription.plan_change_called_off', { subscriptionId: sub.id, personId: sub.personId, planSwitchId: change.id });
}

async function schedule(tx: Tx, input: SwitchInput, sub: SubscriptionRow, from: PlanRow, to: PlanRow): Promise<Switched> {
  const { sale, credits } = await quoteRenewal(tx, sub, from, to);
  if (priced(sale).amount !== input.expectedAmount || (input.member && credits !== input.expectedCredits)) throw amountChanged();
  const replaced = await dropScheduledSwitch(tx, sub.id);
  const [change] = await tx.insert(planSwitches).values({ ...changeRow(input, sub, to), status: 'scheduled' }).returning();
  if (!input.member) await calledOffByStaff(tx, sub, replaced);
  else await emit(tx, sub.orgId, 'subscription.plan_change_planned', { subscriptionId: sub.id, personId: sub.personId, planSwitchId: change!.id });
  return {};
}

async function switchNow(tx: Tx, input: SwitchInput, sub: SubscriptionRow, from: PlanRow, to: PlanRow, refunders: Map<string, Refunder>): Promise<Switched> {
  const { now, payment } = input;
  if ((await nextPlans(tx, [sub.id])).size) throw conflict('This membership already changes its plan at the next renewal. Call that off first');
  const { member } = input;
  const quote = await quoteNow(tx, sub, from, to, now, !!member);
  if (quote.amount !== input.expectedAmount || quote.payBack !== input.expectedPayBackAmount) throw amountChanged();
  if (member) {
    if ((await bookingsInTheWay(tx, sub, to, sameInterval(from, to) ? null : quote.period.end, now)).length) throw bookingsNotCovered(sub.personId === member.personId, to.name);
    if ((await creditsAfter(tx, sub, { credits: quote.credits, byMember: true }, now)) !== input.expectedCredits) throw amountChanged();
  }
  const invoice = (await createInvoice(tx, {
    orgId: input.orgId,
    personId: sub.personId,
    subscriptionId: sub.id,
    description: `Change of plan: ${from.name} to ${to.name}`,
    currency: sub.currency,
    periodStart: quote.period.start,
    periodEnd: quote.period.end,
    sales: quote.sales,
  }))!;
  const [change] = await tx
    .insert(planSwitches)
    .values({
      ...changeRow(input, sub, to),
      status: 'charging',
      invoiceId: invoice.id,
      credits: quote.credits,
      billingAnchor: quote.grid.anchor,
      billingDay: quote.grid.billingDay,
      payBackAmount: quote.payBack,
    })
    .returning();

  if (invoice.amount > 0 && !payment) throw badRequest('Choose how the difference is paid');
  if (invoice.amount > 0 && payment!.type === 'method') {
    const methodId = await assertMethod(tx, sub.personId, payment!.paymentMethodId, member?.selfId);
    return { attempt: await startAttempt(tx, invoice, methodId, true) };
  }
  const switched = await applySwitch(tx, sub, change!, quote.period, now);
  if (invoice.amount > 0) await recordManualPayment(tx, invoice, switched, (payment as Extract<PaymentChoice, { type: 'manual' }>).note, now);
  else await payInvoice(tx, invoice, switched, now);
  return { refundIds: quote.payBack ? await reservePayBack(tx, change!, quote.paidWith, quote.payBack, refunders) : [] };
}

/** Call off a change planned for the renewal. Members can withdraw their own, also when the gym has stopped letting them make new ones. */
export async function cancelScheduledSwitch(tx: Tx, subscriptionId: string, member?: MemberActor): Promise<void> {
  const [sub] = await tx.select().from(subscriptions).where(reachable(subscriptionId, member)).for('update');
  if (!sub) throw notFound('Subscription not found');
  if (member) {
    await assertPays(tx, member, sub);
    await assertNotPlannedByStaff(tx, sub);
  }
  const dropped = await dropScheduledSwitch(tx, sub.id);
  if (!member) await calledOffByStaff(tx, sub, dropped);
}

// Paying back --------------------------------------------------------------------------

/** The payments a switch is expected to pay back to. */
async function expectedPayments(tx: Tx, input: SwitchInput): Promise<PaymentRow[]> {
  if (!input.expectedPayBackAmount) return [];
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, input.subscriptionId));
  return sub ? (await currentPeriod(tx, sub)).paidWith : [];
}

/** What each provider that took these payments can do about giving them back. */
async function payBackRefunders(deps: BillingDeps, orgId: string, paid: (tx: Tx) => Promise<PaymentRow[]>): Promise<Map<string, Refunder>> {
  const providers = new Set((await deps.db.withOrg(orgId, paid)).map((p) => p.provider));
  const refunders = new Map<string, Refunder>();
  for (const id of providers) refunders.set(id, await refunderOf(deps, orgId, id));
  return refunders;
}

async function send(deps: BillingDeps, orgId: string, refundId: string, refunders: Map<string, Refunder>): Promise<void> {
  const [row] = await deps.db.withOrg(orgId, (tx) => tx.select({ provider: refunds.provider }).from(refunds).where(eq(refunds.id, refundId)));
  const provider = refunders.get(row!.provider)?.provider;
  if (provider) await sendRefund(deps, orgId, refundId, provider);
}

/** The latest switch of a membership that still owes the member something, and the payments it can come out of. */
async function owedPayBack(tx: Tx, subscriptionId: string): Promise<{ change: SwitchRow; owed: number; paidWith: PaymentRow[] } | undefined> {
  const changes = await tx
    .select()
    .from(planSwitches)
    .where(and(eq(planSwitches.subscriptionId, subscriptionId), eq(planSwitches.status, 'applied'), ne(planSwitches.payBackAmount, 0)))
    .orderBy(desc(planSwitches.appliedAt));
  for (const change of changes) {
    const made = await tx.select({ amount: refunds.amount }).from(refunds).where(and(eq(refunds.planSwitchId, change.id), ne(refunds.status, 'failed')));
    const owed = change.payBackAmount - made.reduce((n, r) => n + r.amount, 0);
    if (owed <= 0) continue;
    const rows = await tx
      .select({ payment: payments })
      .from(payments)
      .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
      .where(and(eq(invoices.subscriptionId, subscriptionId), eq(payments.status, 'succeeded'), lte(invoices.periodStart, change.appliedAt!)))
      .orderBy(desc(invoices.periodStart));
    return { change, owed, paidWith: rows.map((r) => r.payment) };
  }
  return undefined;
}

/** Give a member what a switch still owes them because its refund was rejected: try the refund again, or record that they were handed the money. */
export async function payBackAgain(deps: BillingDeps, orgId: string, subscriptionId: string, method: z.infer<typeof api.PayBackBody>['method']): Promise<void> {
  const byHand = method === 'by_hand';
  const refunders = byHand ? new Map<string, Refunder>() : await payBackRefunders(deps, orgId, async (tx) => (await owedPayBack(tx, subscriptionId))?.paidWith ?? []);
  const refundIds = await deps.db.withOrg(orgId, async (tx) => {
    const [sub] = await tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.id, subscriptionId)).for('update');
    if (!sub) throw notFound('Subscription not found');
    const due = await owedPayBack(tx, sub.id);
    if (!due) throw conflict('Nothing is owed for a change of plan');
    if (byHand) for (const p of due.paidWith) refunders.set(p.provider, { provider: undefined, partialRefunds: true });
    return reservePayBack(tx, due.change, due.paidWith, due.owed, refunders, byHand);
  });
  for (const id of refundIds) await send(deps, orgId, id, refunders);
}
