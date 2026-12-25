import { and, asc, eq, lte } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { invoices, plans, subscriptions } from '../../db/schema.js';
import { collect, startAttempt, type Attempt } from './charging.js';
import { agreedHold, interrupts, returnHeldTime } from './holds.js';
import { createInvoice, findTaxRate } from './invoices.js';
import { chargingSwitch, markApplied, nextPlans } from './plan-switches.js';
import type { BillingDeps } from './provider.js';
import { getBillingSettings } from './settings.js';
import { emitRenewed, endSubscription, payInvoice, type SubscriptionRow } from './subscriptions.js';
import { renewalTerms } from './terms.js';

/**
 * Bill the next period of one membership, on its next plan if it is to change. The period is advanced and the
 * invoice written in one transaction; the charge follows after it commits.
 */
export async function renew(deps: BillingDeps, orgId: string, subscriptionId: string, now: Date): Promise<void> {
  const attempts = await deps.db.withOrg(orgId, async (tx): Promise<Attempt[]> => {
    const [locked] = await tx
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.status, 'active'), lte(subscriptions.currentPeriodEnd, now)))
      .for('update', { skipLocked: true });
    if (!locked) return [];
    const [plan] = await tx.select().from(plans).where(eq(plans.id, locked.planId));
    if (plan?.kind !== 'recurring') return [];

    // On hold nothing renews, and until a switch is paid for nobody knows which plan would.
    const hold = await agreedHold(tx, locked.id);
    if (hold && interrupts(hold, locked)) return [];
    if (await chargingSwitch(tx, locked.id)) return [];
    const sub = await returnHeldTime(tx, locked);
    if (sub.currentPeriodEnd! > now) return [];

    if (sub.cancelAtPeriodEnd) {
      await endSubscription(tx, sub, 'canceled', 'canceled', now);
      return onAccount(tx, sub);
    }

    const next = (await nextPlans(tx, [sub.id])).get(sub.id);
    // The price is the one agreed at the sale; the tax is whatever the law asks for now.
    const terms = renewalTerms(sub, { plan, tax: await findTaxRate(tx, plan.taxRateId) }, next, (await getBillingSettings(tx)).billingDay);
    const { start: periodStart, end: periodEnd } = terms.period;
    const [renewed] = await tx
      .update(subscriptions)
      .set({
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        creditsRemaining: terms.credits,
        ...(next ? { planId: terms.plan.id, priceAmount: terms.price, billingAnchor: terms.grid.anchor, billingDay: terms.grid.billingDay } : {}),
      })
      .where(eq(subscriptions.id, sub.id))
      .returning();
    // One invoice per subscription per period is a database constraint, so a
    // period can never be billed twice whatever races or reruns happen.
    const invoice = await createInvoice(tx, {
      orgId,
      personId: sub.personId,
      subscriptionId: sub.id,
      description: terms.sale.description,
      currency: sub.currency,
      periodStart,
      periodEnd,
      sales: [terms.sale],
      billedFor: `renewal:${sub.id}:${periodStart.toISOString()}`,
    });
    if (!invoice) return []; // Already billed for this period.
    if (next) await markApplied(tx, sub, next.switchId, now);
    // A renewal that comes late may bill a period in which a hold has been and gone.
    await returnHeldTime(tx, renewed!);

    if (invoice.amount === 0) {
      await emitRenewed(tx, renewed!);
      await payInvoice(tx, invoice, renewed, now);
      return onAccount(tx, sub);
    }
    if (!renewed!.paymentMethodId) {
      // Paid outside OpenJim: the invoice waits for staff to mark it paid.
      await emitRenewed(tx, renewed!);
      return [];
    }
    return [await startAttempt(tx, invoice, renewed!.paymentMethodId, true), ...(await onAccount(tx, sub))];
  });
  for (const attempt of attempts) await collect(deps, attempt, now);
}

/**
 * What the member has bought on account since the last renewal, charged to the
 * same method. Each purchase keeps its own invoice: one that fails does not
 * cost anyone their membership, and each can be returned on its own.
 */
async function onAccount(tx: Tx, sub: SubscriptionRow): Promise<Attempt[]> {
  if (!sub.paymentMethodId) return [];
  const waiting = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.personId, sub.personId), eq(invoices.status, 'open'), eq(invoices.collectOnRenewal, true), eq(invoices.attemptCount, 0)))
    .orderBy(asc(invoices.createdAt))
    .for('update', { skipLocked: true });
  const attempts: Attempt[] = [];
  for (const invoice of waiting) attempts.push(await startAttempt(tx, invoice, sub.paymentMethodId, true));
  return attempts;
}
