import type { api } from '@openjim/contracts';
import { desc, eq, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { plans, subscriptions, taxRates } from '../../db/schema.js';
import { orgTimezone } from '../timezone.js';
import { afterHold, liveHolds, type HoldRow } from './holds.js';
import { priced } from './invoices.js';
import { lastChanges, nextPlans, payBackDue, type ChangedBy } from './plan-switches.js';
import { getBillingSettings } from './settings.js';
import { hasEnded } from './subscriptions.js';
import { renewalTerms } from './terms.js';

export const toHold = (h: HoldRow): z.infer<typeof api.Hold> => ({
  id: h.id,
  subscriptionId: h.subscriptionId,
  status: h.status,
  startsAt: h.startsAt.toISOString(),
  endsAt: h.endsAt?.toISOString() ?? null,
  reason: h.reason,
  note: h.note,
  byMember: h.byMember,
  feeAmount: h.feeAmount,
  createdAt: h.createdAt.toISOString(),
});

/** On `subscriptions`: charged to a method of this person. */
export const paidWithMethodOf = (personId: string) => sql`${subscriptions.paymentMethodId} in (select m.id from payment_methods m where m.person_id = ${personId})`;

type SubscriptionView = z.infer<typeof api.Subscription>;

/** What a member sees: not what staff noted for each other, and of one they only pay for, not why it is on hold. */
export function forMember(view: SubscriptionView, viewerId: string): SubscriptionView {
  const unnamed = <C extends ChangedBy>(change: C | null) => change && { ...change, byName: change.byMember ? change.byName : null };
  const hold = view.hold && { ...view.hold };
  if (hold && view.personId !== viewerId) hold.reason = null;
  if (hold && (view.personId !== viewerId || !hold.byMember)) hold.note = null;
  return { ...view, hold, nextPlan: unnamed(view.nextPlan), planChange: unnamed(view.planChange) };
}

export interface UpcomingRenewal {
  /** Null while a hold without an end keeps anyone from saying. */
  at: Date | null;
  planName: string;
  amount: number;
}

/** Memberships as people see them, newest first, and what the renewal of each will be if it has one. */
export async function loadSubscriptions(tx: Tx, orgId: string, where: SQL | undefined) {
  const rows = await tx
    .select({
      sub: subscriptions,
      plan: plans,
      tax: taxRates,
      personName: sql<string>`(select p.first_name || ' ' || p.last_name from people p where p.id = subscriptions.person_id)`,
      payer: sql<{ personId: string; name: string } | null>`(select json_build_object('personId', p.id, 'name', p.first_name || ' ' || p.last_name)
        from payment_methods m join people p on p.id = m.person_id where m.id = subscriptions.payment_method_id)`,
    })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .leftJoin(taxRates, eq(taxRates.id, plans.taxRateId))
    .where(where)
    .orderBy(desc(subscriptions.createdAt));
  const ids = rows.map((r) => r.sub.id);
  const holds = await liveHolds(tx, ids);
  const next = await nextPlans(tx, ids);
  const owed = await payBackDue(tx, ids);
  const changes = await lastChanges(tx, ids);
  const timezone = await orgTimezone(tx, orgId);
  const { billingDay } = await getBillingSettings(tx);

  return rows.map(({ sub, plan, tax, personName, payer }) => {
    const hold = holds.get(sub.id);
    // A request holds nothing until it is approved.
    const running = afterHold(sub, hold?.status === 'requested' ? undefined : hold);
    const to = next.get(sub.id);
    const changed = changes.get(sub.id);
    let renewal: UpcomingRenewal | null = null;
    if (plan.kind === 'recurring' && !sub.cancelAtPeriodEnd && !hasEnded(sub)) {
      const terms = renewalTerms(running ?? sub, { plan, tax }, to, billingDay);
      renewal = { at: running?.currentPeriodEnd ?? null, planName: terms.plan.name, amount: priced(terms.sale).amount };
    }
    const view: SubscriptionView = {
      id: sub.id,
      orgId: sub.orgId,
      personId: sub.personId,
      planId: sub.planId,
      planName: plan.name,
      kind: plan.kind,
      status: sub.status,
      priceAmount: sub.priceAmount,
      renewalAmount: renewal?.at ? renewal.amount : null,
      currency: sub.currency,
      startedAt: sub.startedAt.toISOString(),
      currentPeriodEnd: (running ?? sub).currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      creditsRemaining: sub.creditsRemaining,
      paymentMethodId: sub.paymentMethodId,
      personName,
      paidBy: payer && payer.personId !== sub.personId ? payer : null,
      endedAt: sub.endedAt?.toISOString() ?? null,
      hold: hold ? toHold(hold) : null,
      nextPlan: to ? { id: to.plan.id, name: to.plan.name, priceAmount: to.price, byMember: to.byMember, byName: to.byName } : null,
      planChange: changed ? { ...changed, at: changed.at.toISOString() } : null,
      payBackDue: owed.get(sub.id) ?? 0,
      timezone,
    };
    return { sub, view, renewal };
  });
}
