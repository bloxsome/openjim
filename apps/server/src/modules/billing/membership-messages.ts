import type { DomainEvent, EventPayload, EventType } from '@openjim/contracts';
import { desc, eq } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { invoices, membershipHolds, people, plans, planSwitches, subscriptions, users } from '../../db/schema.js';
import type { EventSubscriber, SubscriberDeps } from '../../events/subscribers.js';
import { formatAmount, formatDay } from '../../lib/format.js';
import { nameOf, placeInFamily } from '../families/relations.js';
import { staffWith, writeToStaff } from '../messaging/staff.js';
import { findTaxRate } from './invoices.js';
import { loadSubscriptions } from './subscription-views.js';
import { totalOf } from './tax.js';

type Handlers = { [T in EventType]?: (event: DomainEvent, payload: EventPayload<T>) => Promise<void> };

async function loadHold(tx: Tx, holdId: string) {
  const [row] = await tx
    .select({ hold: membershipHolds, sub: subscriptions, plan: plans, person: people })
    .from(membershipHolds)
    .innerJoin(subscriptions, eq(subscriptions.id, membershipHolds.subscriptionId))
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .innerJoin(people, eq(people.id, subscriptions.personId))
    .where(eq(membershipHolds.id, holdId));
  const { hold, sub, plan, person } = row!;
  const from = formatDay(hold.startsAt, hold.timezone);
  const fee = hold.feeAmount ? formatAmount(totalOf(hold.feeAmount, await findTaxRate(tx, plan.taxRateId)), sub.currency) : '';
  const every = plan.intervalCount === 1 ? plan.intervalUnit : `${plan.intervalCount} ${plan.intervalUnit}s`;
  return {
    hold,
    sub,
    person,
    data: {
      plan: { name: plan.name },
      hold: {
        dates: hold.endsAt ? `from ${from} until ${formatDay(hold.endsAt, hold.timezone)}` : `from ${from}`,
        terms: fee ? `The fee is ${fee} when the hold begins, and again for every further ${every} it lasts.` : 'Nothing is charged while it lasts.',
      },
    },
  };
}

async function loadChange(tx: Tx, event: DomainEvent, { subscriptionId, planSwitchId }: { subscriptionId: string; planSwitchId: string }) {
  const [change] = await tx.select().from(planSwitches).where(eq(planSwitches.id, planSwitchId));
  const names = new Map((await tx.select({ id: plans.id, name: plans.name }).from(plans)).map((p) => [p.id, p.name]));
  const [row] = await loadSubscriptions(tx, event.orgId, eq(subscriptions.id, subscriptionId));
  return { change: change!, view: row!.view, renewal: row!.renewal, plan: { name: names.get(change!.toPlanId)!, from: names.get(change!.fromPlanId)! } };
}
type Change = Awaited<ReturnType<typeof loadChange>>;

/** Messages about holds and plan switches. Like all others, each is sent once and only while its news is still true. */
export function membershipMessages({ db, config, messenger }: SubscriberDeps): EventSubscriber {
  const memberLink = { url: `${config.publicWebUrl}/member/membership` };

  /** Whoever pays hears of a change too, and for a child in the child's place. */
  async function tellMember(tx: Tx, event: DomainEvent, { change, view }: Pick<Change, 'change' | 'view'>, template: string, plan: Record<string, string>) {
    const child = (await placeInFamily(tx, view.personId))?.role === 'child';
    const payerId = view.paidBy?.personId;
    for (const personId of payerId ? (child ? [payerId] : [view.personId, payerId]) : [view.personId]) {
      await messenger.enqueue(tx, event.orgId, {
        template: { key: template },
        personId,
        aboutPersonId: view.personId,
        data: { plan, link: memberLink },
        key: `${template}:${change.id}${personId === view.personId ? '' : ':payer'}`,
      });
    }
  }

  /** A change at once is news when it has happened, one for the renewal when it is planned. */
  async function tellStaff(tx: Tx, event: DomainEvent, { change, view, renewal, plan }: Change) {
    const [person] = await tx.select().from(people).where(eq(people.id, view.personId));
    const [by] = change.createdBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, change.createdBy)) : [];
    const on = renewal?.at ? ` on ${formatDay(renewal.at, view.timezone)}` : '';
    await writeToStaff(messenger, tx, event.orgId, await staffWith(tx, 'billing.manage'), 'billing.plan_changed_by_member', change.id, {
      member: { name: nameOf(person!) },
      plan,
      change: { when: change.invoiceId ? 'at once' : `when the membership renews${on}`, by: by && person!.userId !== change.createdBy ? `${by.name} made this change.` : '' },
      link: { url: `${config.publicWebUrl}/people/${view.personId}?tab=memberships` },
    }, { aboutPersonId: view.personId });
  }

  const handlers: Handlers = {
    'subscription.plan_change_planned': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const planned = await loadChange(tx, event, p);
        if (planned.change.status !== 'scheduled') return;
        const { view, renewal } = planned;
        const renews = renewal?.at ? `That is when it renews, on ${formatDay(renewal.at, view.timezone)}, for ${formatAmount(renewal.amount, view.currency)}.` : 'That is when it renews.';
        await tellMember(tx, event, planned, 'billing.plan_change_planned', { ...planned.plan, renewal: renews });
        await tellStaff(tx, event, planned);
      }),

    'subscription.plan_change_called_off': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const dropped = await loadChange(tx, event, p);
        const { view, renewal, plan } = dropped;
        const renews = renewal?.at ? `It renews on ${formatDay(renewal.at, view.timezone)} as ${renewal.planName} for ${formatAmount(renewal.amount, view.currency)}.` : '';
        await tellMember(tx, event, dropped, 'billing.plan_change_called_off', { name: plan.name, renewal: renews });
      }),

    'subscription.ended': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        if (p.reason !== 'payment_failed') return;
        const [last] = await tx
          .select({ payerId: invoices.payerId, plan: { name: plans.name } })
          .from(invoices)
          .innerJoin(subscriptions, eq(subscriptions.id, invoices.subscriptionId))
          .innerJoin(plans, eq(plans.id, subscriptions.planId))
          .where(eq(invoices.subscriptionId, p.subscriptionId))
          .orderBy(desc(invoices.periodStart))
          .limit(1);
        // Whoever pays has been told with the last failed payment, and hears about a child in the child's place.
        if (!last?.payerId || (await placeInFamily(tx, p.personId))?.role === 'child') return;
        const key = 'billing.membership_ended';
        await messenger.enqueue(tx, event.orgId, { template: { key }, personId: p.personId, data: { plan: last.plan, link: memberLink }, key: `${key}:${p.subscriptionId}` });
      }),

    'subscription.hold_requested': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const { hold, person, data } = await loadHold(tx, p.holdId);
        if (hold.status !== 'requested') return;
        await writeToStaff(messenger, tx, event.orgId, await staffWith(tx, 'billing.manage'), 'hold.requested', hold.id, {
          ...data,
          member: { name: nameOf(person) },
          link: { url: `${config.publicWebUrl}/people/${person.id}?tab=memberships` },
        }, { aboutPersonId: person.id });
      }),

    'subscription.hold_set': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const { hold, sub, data } = await loadHold(tx, p.holdId);
        if (hold.status !== 'scheduled' && hold.status !== 'active') return;
        // The end can be moved more than once, and only the event tells the changes apart.
        await messenger.enqueue(tx, event.orgId, { template: { key: 'hold.confirmed' }, personId: sub.personId, data: { ...data, link: memberLink }, key: `hold.confirmed:${event.id}` });
      }),

    'subscription.hold_declined': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const { hold, sub, data } = await loadHold(tx, p.holdId);
        await messenger.enqueue(tx, event.orgId, { template: { key: 'hold.declined' }, personId: sub.personId, data, key: `hold.declined:${hold.id}` });
      }),

    'subscription.plan_changed': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const changed = await loadChange(tx, event, p);
        const { change, view, renewal, plan } = changed;
        if (change.byMember && change.invoiceId) await tellStaff(tx, event, changed);
        if (view.planId !== p.planId) return;
        const renews = renewal?.at ? `It renews on ${formatDay(renewal.at, view.timezone)} for ${formatAmount(renewal.amount, view.currency)}.` : '';
        const refund = change.payBackAmount ? ` We are returning ${formatAmount(change.payBackAmount, view.currency)} for time you had already paid for.` : '';
        await tellMember(tx, event, changed, 'billing.plan_changed', { name: plan.name, renewal: `${renews}${refund}`.trim() });
      }),
  };

  return {
    name: 'membership-messages',
    events: Object.keys(handlers) as EventType[],
    async handle(event) {
      const handler = handlers[event.type] as ((event: DomainEvent, payload: DomainEvent['payload']) => Promise<void>) | undefined;
      await handler?.(event, event.payload);
    },
  };
}
