import { and, desc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, appointments, classSessions, plans, planSwitches, refunds, reservations, subscriptions, taxRates, users } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import type { TaxRateRow } from './invoices.js';
import type { SubscriptionRow } from './subscriptions.js';

export type SwitchRow = typeof planSwitches.$inferSelect;
type PlanRow = typeof plans.$inferSelect;

/** A switch whose payment is being made. Nothing else may bill or change the membership until its outcome is known. */
export async function chargingSwitch(tx: Tx, subscriptionId: string): Promise<SwitchRow | undefined> {
  const [row] = await tx.select().from(planSwitches).where(and(eq(planSwitches.subscriptionId, subscriptionId), eq(planSwitches.status, 'charging')));
  return row;
}

export async function scheduledSwitch(tx: Tx, subscriptionId: string): Promise<SwitchRow | undefined> {
  const [row] = await tx.select().from(planSwitches).where(and(eq(planSwitches.subscriptionId, subscriptionId), eq(planSwitches.status, 'scheduled')));
  return row;
}

export interface ChangedBy {
  byMember: boolean;
  byName: string | null;
}

export interface NextPlan extends ChangedBy {
  switchId: string;
  plan: PlanRow;
  tax: TaxRateRow | null;
  price: number;
}

/** The plans memberships are to change to when they renew. */
export async function nextPlans(tx: Tx, subscriptionIds: string[]): Promise<Map<string, NextPlan>> {
  if (!subscriptionIds.length) return new Map();
  const to = alias(plans, 'next_plan');
  const rows = await tx
    .select({ change: planSwitches, plan: to, tax: taxRates, byName: users.name })
    .from(planSwitches)
    .innerJoin(to, eq(to.id, planSwitches.toPlanId))
    .leftJoin(taxRates, eq(taxRates.id, to.taxRateId))
    .leftJoin(users, eq(users.id, planSwitches.createdBy))
    .where(and(inArray(planSwitches.subscriptionId, subscriptionIds), eq(planSwitches.status, 'scheduled')));
  return new Map(rows.map(({ change, plan, tax, byName }) => [change.subscriptionId, { switchId: change.id, plan, tax, price: change.priceAmount, byMember: change.byMember, byName }]));
}

/** The last change of plan of each of these memberships that has happened. */
export async function lastChanges(tx: Tx, subscriptionIds: string[]): Promise<Map<string, ChangedBy & { fromPlanName: string; at: Date }>> {
  if (!subscriptionIds.length) return new Map();
  const rows = await tx
    .selectDistinctOn([planSwitches.subscriptionId], { change: planSwitches, fromPlanName: plans.name, byName: users.name })
    .from(planSwitches)
    .innerJoin(plans, eq(plans.id, planSwitches.fromPlanId))
    .leftJoin(users, eq(users.id, planSwitches.createdBy))
    .where(and(inArray(planSwitches.subscriptionId, subscriptionIds), eq(planSwitches.status, 'applied')))
    .orderBy(planSwitches.subscriptionId, desc(planSwitches.appliedAt));
  return new Map(rows.map(({ change, ...row }) => [change.subscriptionId, { ...row, byMember: change.byMember, at: change.appliedAt! }]));
}

/** Call off a switch that waits for the renewal, if there is one. */
export async function dropScheduledSwitch(tx: Tx, subscriptionId: string): Promise<SwitchRow | undefined> {
  const [row] = await tx
    .update(planSwitches)
    .set({ status: 'canceled' })
    .where(and(eq(planSwitches.subscriptionId, subscriptionId), eq(planSwitches.status, 'scheduled')))
    .returning();
  return row;
}

export const failSwitch = (tx: Tx, switchId: string) => tx.update(planSwitches).set({ status: 'failed' }).where(eq(planSwitches.id, switchId));

/** Record that a switch has happened. The caller changes the membership, in the same transaction. */
export async function markApplied(tx: Tx, sub: SubscriptionRow, switchId: string, now: Date): Promise<void> {
  const [row] = await tx.update(planSwitches).set({ status: 'applied', appliedAt: now }).where(eq(planSwitches.id, switchId)).returning();
  const { fromPlanId, toPlanId: planId } = row!;
  await emit(tx, sub.orgId, 'subscription.plan_changed', { subscriptionId: sub.id, personId: sub.personId, fromPlanId, planId, planSwitchId: switchId });
}

/** Credits that bookings still to come have taken. */
async function creditsBooked(tx: Tx, subscriptionId: string, now: Date): Promise<number> {
  const [classes] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(reservations)
    .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
    .where(and(eq(reservations.subscriptionId, subscriptionId), eq(reservations.creditHeld, true), eq(reservations.status, 'booked'), gt(classSessions.startsAt, now)));
  const [others] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(appointmentBookings)
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .where(
      and(eq(appointmentBookings.subscriptionId, subscriptionId), eq(appointmentBookings.creditHeld, true), eq(appointmentBookings.status, 'booked'), gt(appointments.startsAt, now)),
    );
  return classes!.n + others!.n;
}

/** The credits a membership has once a switch in the middle of its period is made. */
export async function creditsAfter(tx: Tx, sub: SubscriptionRow, { credits, byMember }: Pick<SwitchRow, 'credits' | 'byMember'>, now: Date): Promise<number | null> {
  if (credits === null) return null;
  // Bookings to come were taken off what is left when they were made.
  if (byMember && sub.creditsRemaining !== null) return Math.max(sub.creditsRemaining + credits, 0);
  return Math.max(credits - (await creditsBooked(tx, sub.id, now)), 0);
}

/** Move a membership to its new plan in the middle of a period, once the difference has been settled. */
export async function applySwitch(tx: Tx, sub: SubscriptionRow, change: SwitchRow, period: { start: Date; end: Date }, now: Date): Promise<SubscriptionRow> {
  const [switched] = await tx
    .update(subscriptions)
    .set({
      planId: change.toPlanId,
      priceAmount: change.priceAmount,
      currentPeriodStart: period.start,
      currentPeriodEnd: period.end,
      billingAnchor: change.billingAnchor,
      billingDay: change.billingDay,
      // Counted now rather than when the switch was asked for: a bank's answer can take minutes, and people book meanwhile.
      creditsRemaining: await creditsAfter(tx, sub, change, now),
    })
    .where(eq(subscriptions.id, sub.id))
    .returning();
  await markApplied(tx, sub, change.id, now);
  return switched!;
}

/** What switches of these memberships still owe the member: their refunds were rejected. */
export async function payBackDue(tx: Tx, subscriptionIds: string[]): Promise<Map<string, number>> {
  if (!subscriptionIds.length) return new Map();
  const rows = await tx
    .select({
      subscriptionId: planSwitches.subscriptionId,
      owed: sql<number>`(sum(${planSwitches.payBackAmount} - coalesce((
        select sum(r.amount) from ${refunds} r where r.plan_switch_id = plan_switches.id and r.status <> 'failed'), 0)))::int`,
    })
    .from(planSwitches)
    .where(and(inArray(planSwitches.subscriptionId, subscriptionIds), eq(planSwitches.status, 'applied'), ne(planSwitches.payBackAmount, 0)))
    .groupBy(planSwitches.subscriptionId);
  return new Map(rows.map((r) => [r.subscriptionId, r.owed]));
}
