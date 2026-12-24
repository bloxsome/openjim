import type { api } from '@openjim/contracts';
import { and, asc, count, eq, gt } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { paymentMethods, people, planSwitches, subscriptions } from '../../db/schema.js';
import { badRequest, conflict, forbidden, HttpError } from '../../lib/errors.js';
import { planCovers } from '../eligibility.js';
import { nameOf, payerOfChild } from '../families/relations.js';
import { paidBookings } from './holds.service.js';
import { scheduledSwitch } from './plan-switches.js';
import type { PlanRow } from './purchasing.js';
import { getBillingSettings } from './settings.js';
import type { SubscriptionRow } from './subscriptions.js';
import type { Part } from './terms.js';

/**
 * What members may do about their own plan. The amounts, the charge and the change itself are those of `switching.ts`.
 *
 * On top of what holds for staff:
 *   - The gym says whether, when, and to which plans.
 *   - Whoever pays decides, because a change alters what they pay from then on.
 *   - Nothing is paid back. A plan that is worth less than the time already paid for begins at the renewal, as
 *     canceling also takes effect then. Otherwise a month could be bought for one visit and most of it returned.
 *   - Credits that were used stay used, and a paid period allows for one change at once. Both keep anyone from
 *     collecting credits by changing back and forth.
 */

export interface MemberActor {
  /** Whom the request is about: the signed-in person, or a child they are a guardian of. */
  personId: string;
  selfId: string;
}

type Timing = z.infer<typeof api.PlanSwitchTiming>;

/** Whoever is charged for a membership. One without a stored method is owed by the person, or by who pays for a child. */
async function payerOf(tx: Tx, sub: SubscriptionRow): Promise<string> {
  if (!sub.paymentMethodId) return (await payerOfChild(tx, sub.personId)) ?? sub.personId;
  const [method] = await tx.select({ ownerId: paymentMethods.personId }).from(paymentMethods).where(eq(paymentMethods.id, sub.paymentMethodId));
  return method!.ownerId;
}

export async function assertPays(tx: Tx, member: MemberActor, sub: SubscriptionRow): Promise<void> {
  const payerId = await payerOf(tx, sub);
  // Nobody is set up to pay for a child whose membership is paid at the desk: that is for any guardian.
  if (payerId === member.selfId || payerId === member.personId) return;
  const [payer] = await tx.select().from(people).where(eq(people.id, payerId));
  throw forbidden(`${nameOf(payer!)} pays for this membership, so only they or the gym can change its plan`);
}

/** Members leave alone what staff have planned: it may be there for a reason, such as an age limit. */
export async function assertNotPlannedByStaff(tx: Tx, sub: SubscriptionRow): Promise<void> {
  const planned = await scheduledSwitch(tx, sub.id);
  if (planned && !planned.byMember) throw conflict('The gym has planned a change of plan for this membership. Please ask them if it should be another one');
}

export async function assertMemberMay(tx: Tx, member: MemberActor, sub: SubscriptionRow, timing: Timing): Promise<void> {
  const { memberPlanChanges } = await getBillingSettings(tx);
  if (memberPlanChanges === 'off') throw forbidden('Please ask the gym to change the plan');
  if (timing === 'now' && memberPlanChanges !== 'now') throw forbidden('The plan can change at the next renewal. Please ask the gym if it should change sooner');
  await assertPays(tx, member, sub);
  await assertNotPlannedByStaff(tx, sub);
}

/** One answer for every plan that is not open to members, so that it says nothing about plans they do not see. */
export function assertOpenToMembers(to: PlanRow | undefined, sub: SubscriptionRow): asserts to is PlanRow {
  const open = to && to.active && !to.trial && to.membersMayChoose && to.kind === 'recurring' && to.currency === sub.currency;
  if (!open) throw badRequest('Members cannot change to this plan themselves. Please ask the gym');
}

/** How many changes can be made to a person's memberships in a day without staff, counting those that were declined or withdrawn. */
const MEMBER_CHANGES_PER_DAY = 5;

/** Each change writes to staff, and one at once tries a card. */
export async function assertNotTooOften(tx: Tx, personId: string, now: Date): Promise<void> {
  const [recent] = await tx
    .select({ n: count() })
    .from(planSwitches)
    .innerJoin(subscriptions, eq(subscriptions.id, planSwitches.subscriptionId))
    .where(and(eq(subscriptions.personId, personId), eq(planSwitches.byMember, true), gt(planSwitches.createdAt, new Date(now.getTime() - 86_400_000))));
  if (recent!.n >= MEMBER_CHANGES_PER_DAY) throw new HttpError(429, 'rate_limited', 'That was a lot of changes for one day. Try again tomorrow or ask the gym');
}

/** Changes are counted over all memberships of a person, so those are locked together, in one order. */
export const lockMemberships = (tx: Tx, personId: string) =>
  tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.personId, personId)).orderBy(asc(subscriptions.id)).for('update');

interface CreditTerms {
  left: number;
  /** What the period that is running came with, and the unused part of it that is credited in money. */
  granted: number;
  unused: Part;
  /** What the new plan comes with for a whole period, and the part of one it is charged for. */
  next: number;
  part: Part;
  /** Whether the period ends when it did before. */
  sameEnd: boolean;
}

/**
 * The credits a change at once adds to those that are left; fewer than none if some go. Credits follow the money: the
 * old plan's count for the days that have passed, the new plan's for those to come, and what was used is taken off.
 * Undefined if more were used than that comes to.
 */
export function creditsToAdd({ left, granted, unused, next, part, sameEnd }: CreditTerms): number | undefined {
  // In whole numbers over the product of both periods' days, so that no fraction of a credit is lost to rounding.
  const [old, coming] = [unused.ofDays || 1, part.ofDays];
  const saved = (left * old - granted * unused.days) * coming;
  // What was saved up expires with the old period, so it is not carried into a new one.
  const after = Math.floor((next * part.days * old + (sameEnd ? saved : Math.min(saved, 0))) / (old * coming));
  return after < 0 ? undefined : after - left;
}

/** Upcoming bookings a membership pays for and would not after changing to another plan now, whose new period ends at `until`. */
export async function bookingsInTheWay(tx: Tx, sub: SubscriptionRow, to: PlanRow, until: Date | null, now: Date): Promise<z.infer<typeof api.MemberPlanSwitchPreview>['bookings']> {
  const bookings = await paidBookings(tx, sub, { startsAt: now, endsAt: null }, now);
  const covers = await planCovers(tx, to);
  // Bookings on a plan without limits took no credit, and would come on top of those of the new plan.
  const tookNone = sub.creditsRemaining === null && to.classCredits !== null;
  return bookings
    .filter(({ visit, view }) => !view.waitlisted && (tookNone || (until && visit.at >= until) || !covers(visit)))
    .map(({ view }) => view);
}

/** Whoever only pays for a membership does not learn that something is booked with it. */
export const bookingsNotCovered = (theirs: boolean, plan: string) =>
  theirs
    ? new HttpError(409, 'bookings_not_covered', `There are bookings that ${plan} does not pay for. Cancel them first, or change the plan when the membership renews`)
    : conflict(`The plan cannot change to ${plan} at once. Change it when the membership renews, or ask the gym`);
