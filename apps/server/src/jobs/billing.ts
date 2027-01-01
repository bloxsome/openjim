import { and, eq, inArray, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import { invoices, membershipHolds, plans, subscriptions } from '../db/schema.js';
import { byGym } from '../lib/gyms.js';
import { collect, isSettling, methodToCharge, startAttempt, type Attempt } from '../modules/billing/charging.js';
import { cancelHeldBookings, holdsDue, passHold } from '../modules/billing/holds.service.js';
import type { BillingDeps } from '../modules/billing/provider.js';
import { askAboutPending, reconcile } from '../modules/billing/reconcile.js';
import { renew } from '../modules/billing/renewals.js';
import { endSubscription, lockInvoice } from '../modules/billing/subscriptions.js';
import type { JobDeps, ScheduledJob } from './index.js';

/**
 * Every job here has the same shape: find what is due across all organizations
 * with system access, then handle each item in its own organization-scoped
 * transaction. The item is claimed there with FOR UPDATE SKIP LOCKED and its
 * due condition is checked again, so a second worker (or a second run for the
 * same instant) finds nothing left to do, and one failing item does not stop
 * the others.
 */
const forEachDue = <T extends { id: string; orgId: string }>(deps: JobDeps, job: string, due: T[], handle: (item: T) => Promise<void>): Promise<void> =>
  byGym(due, async (item) => {
    try {
      await handle(item);
    } catch (err) {
      deps.log.error({ err, job, id: item.id }, 'billing job item failed');
    }
  });

async function retry(deps: BillingDeps, orgId: string, invoiceId: string, now: Date): Promise<void> {
  const attempt = await deps.db.withOrg(orgId, async (tx): Promise<Attempt | undefined> => {
    // The membership too: whoever cancels it holds that while making sure that no payment is on its way.
    const locked = await lockInvoice(tx, invoiceId, { skipLocked: true });
    if (!locked) return undefined;
    const { invoice, sub } = locked;
    if (invoice.status !== 'open' || !invoice.nextAttemptAt || invoice.nextAttemptAt > now) return undefined;
    const methodId = await methodToCharge(tx, invoice, sub);
    if (!methodId) {
      // Nothing to charge; leave the invoice open for staff instead of retrying forever.
      await tx.update(invoices).set({ nextAttemptAt: null }).where(eq(invoices.id, invoice.id));
      return undefined;
    }
    // A payment method that was changed meanwhile was charged at once, and that money may be on its way.
    if (await isSettling(tx, invoice.id)) return undefined;
    return startAttempt(tx, invoice, methodId, true);
  });
  if (attempt) await collect(deps, attempt, now);
}

async function expire(deps: BillingDeps, orgId: string, subscriptionId: string, now: Date): Promise<void> {
  await deps.db.withOrg(orgId, async (tx) => {
    const [sub] = await tx
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.status, 'active'), lte(subscriptions.currentPeriodEnd, now)))
      .for('update', { skipLocked: true });
    if (!sub) return;
    const [plan] = await tx.select({ kind: plans.kind }).from(plans).where(eq(plans.id, sub.planId));
    if (!plan || plan.kind === 'recurring') return;
    await endSubscription(tx, sub, 'expired', 'expired', now);
  });
}

const dueSubscriptions = (deps: JobDeps, now: Date, recurring: boolean) =>
  deps.db.system
    .select({ id: subscriptions.id, orgId: subscriptions.orgId })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(
      and(
        eq(subscriptions.status, 'active'),
        lte(subscriptions.currentPeriodEnd, now),
        recurring ? eq(plans.kind, 'recurring') : ne(plans.kind, 'recurring'),
      ),
    );

export const billingJobs: ScheduledJob[] = [
  {
    name: 'billing.renewals',
    cron: '*/15 * * * *',
    async run(deps, now) {
      const due = await dueSubscriptions(deps, now, true);
      await forEachDue(deps, 'billing.renewals', due, (s) => renew(deps, s.orgId, s.id, now));
    },
  },
  {
    name: 'billing.holds',
    cron: '*/15 * * * *',
    async run(deps, now) {
      const due = await deps.db.system.select({ id: membershipHolds.id, orgId: membershipHolds.orgId }).from(membershipHolds).where(holdsDue(now));
      await forEachDue(deps, 'billing.holds', due, (h) => passHold(deps, h.orgId, h.id, now));
      // Bookings that were still to be canceled when the server stopped.
      const left = await deps.db.system
        .select({ id: membershipHolds.id, orgId: membershipHolds.orgId })
        .from(membershipHolds)
        .where(and(eq(membershipHolds.bookings, 'cancel'), isNull(membershipHolds.bookingsCanceledAt), inArray(membershipHolds.status, ['scheduled', 'active'])));
      await forEachDue(deps, 'billing.holds', left, (h) => cancelHeldBookings(deps, h.orgId, h.id, now));
    },
  },
  {
    name: 'billing.retries',
    cron: '*/15 * * * *',
    async run(deps, now) {
      await reconcile(deps, now, (err, what) => deps.log.error({ err, job: 'billing.retries', ...what }, 'could not reconcile with the payment provider'));
      const due = await deps.db.system
        .select({ id: invoices.id, orgId: invoices.orgId })
        .from(invoices)
        .where(and(eq(invoices.status, 'open'), isNotNull(invoices.nextAttemptAt), lte(invoices.nextAttemptAt, now)));
      await forEachDue(deps, 'billing.retries', due, (i) => retry(deps, i.orgId, i.id, now));
    },
  },
  {
    name: 'billing.pending',
    cron: '40 */6 * * *',
    async run(deps, now) {
      await askAboutPending(deps, now, (err, what) => deps.log.error({ err, job: 'billing.pending', ...what }, 'could not ask the payment provider how this ended'));
    },
  },
  {
    name: 'billing.expirations',
    cron: '0 * * * *',
    async run(deps, now) {
      const due = await dueSubscriptions(deps, now, false);
      await forEachDue(deps, 'billing.expirations', due, (s) => expire(deps, s.orgId, s.id, now));
    },
  },
];
