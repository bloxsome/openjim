import type { api } from '@openjim/contracts';
import { and, asc, eq, gt, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../db/client.js';
import { appointmentTypes, classTypes, documents, locations, planClassTypes, plans, reservations, signatures, subscriptions } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { formatDay } from '../lib/format.js';
import { afterHold, agreedHolds, holdsAt, type HoldRow } from './billing/holds.js';
import { stillCounts } from './families/relations.js';

/**
 * The rules that decide whether a person may book or attend. Scheduling and
 * check-in call these; billing and documents own the data they read.
 */

/** Required, active documents whose current version this person has not signed. */
export async function missingRequiredDocuments(tx: Tx, personId: string): Promise<Array<{ id: string; name: string; version: number }>> {
  return tx
    .select({ id: documents.id, name: documents.name, version: documents.version })
    .from(documents)
    .where(
      and(
        eq(documents.required, true),
        eq(documents.active, true),
        sql`not exists (
          select 1 from ${signatures}
          where ${signatures.documentId} = ${documents.id}
            and ${signatures.version} = ${documents.version}
            and ${signatures.personId} = ${personId}
            and ${stillCounts}
        )`,
      ),
    )
    .orderBy(asc(documents.name));
}

export interface Entitlement {
  subscriptionId: string;
  planName: string;
  /** False for unlimited memberships: nothing to deduct. */
  usesCredit: boolean;
}

/** Something a membership may admit to, and when it takes place. */
export type Visit = { at: Date; locationId: string } & (
  | { kind: 'class'; classTypeId: string | null }
  | { kind: 'appointment'; appointmentTypeId: string }
  | { kind: 'open_gym' }
);

export const classVisit = (session: { startsAt: Date; locationId: string; classTypeId: string | null }): Visit => ({
  kind: 'class',
  classTypeId: session.classTypeId,
  at: session.startsAt,
  locationId: session.locationId,
});

interface PlanRules {
  allClasses: boolean;
  openGym: boolean;
  classTypeIds: ReadonlySet<string>;
  appointmentTypeIds: readonly string[];
}

/** Whether a plan covers this kind of visit at all, leaving aside whose it is, its dates and its credits. */
function covers(plan: PlanRules, visit: Visit): boolean {
  if (visit.kind === 'open_gym') return plan.openGym;
  if (visit.kind === 'appointment') return plan.appointmentTypeIds.includes(visit.appointmentTypeId);
  return plan.allClasses || (visit.classTypeId !== null && plan.classTypeIds.has(visit.classTypeId));
}

interface HeldPlan extends PlanRules {
  subscriptionId: string;
  planName: string;
  pastDue: boolean;
  creditsRemaining: number | null;
  /** End of the paid period, or when a pack's credits expire. Null = never. For days after a hold, the end it will have by then. */
  periodEnd: Date | null;
  renews: boolean;
  startedAt: Date;
  /** Sold ahead of a first day that is still to come. */
  startsLater: boolean;
  hold: HoldRow | undefined;
}

export type VisitRefusal = NonNullable<z.infer<typeof api.ClassAccess>['refusal']>;
/** `held` is the membership that comes closest to admitting. */
type Refusal = { reason: 'no_membership' } | { reason: Exclude<VisitRefusal['reason'], 'no_membership'>; held: HeldPlan };
type Decision = { entitlement: Entitlement } | { refusal: Refusal };

/**
 * Which of a person's memberships and packs pays for a visit. A past-due one
 * does not admit, nor one that is on hold at that time or has not begun by then. Among those that do:
 *   1. unlimited before counted, so nobody spends a credit they did not need to;
 *   2. then the credits that expire soonest, because the others can wait;
 *   3. then the plan limited to chosen types, which has fewer other uses;
 *   4. then the oldest.
 */
function decide(held: HeldPlan[], visit: Visit): Decision {
  const inTime = (h: HeldPlan) => h.periodEnd === null || h.periodEnd > visit.at;
  const covering = held.filter((h) => covers(h, visit));
  const live = covering.filter((h) => !h.pastDue);
  const onHold = (h: HeldPlan) => h.hold !== undefined && holdsAt(h.hold, visit.at);
  const tooEarly = (h: HeldPlan) => h.startsLater && visit.at < h.startedAt;
  const [best] = live
    .filter((h) => inTime(h) && !onHold(h) && !tooEarly(h) && h.creditsRemaining !== 0)
    .sort(
      (a, b) =>
        Number(a.creditsRemaining !== null) - Number(b.creditsRemaining !== null) ||
        (a.periodEnd?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.periodEnd?.getTime() ?? Number.MAX_SAFE_INTEGER) ||
        Number(a.allClasses) - Number(b.allClasses) ||
        a.startedAt.getTime() - b.startedAt.getTime(),
    );
  if (best) return { entitlement: { subscriptionId: best.subscriptionId, planName: best.planName, usesCredit: best.creditsRemaining !== null } };

  const paused = live.find(onHold);
  if (paused) return { refusal: { reason: 'on_hold', held: paused } };
  const early = live.find(tooEarly);
  if (early) return { refusal: { reason: 'not_started', held: early } };
  const ending = live.find((h) => !inTime(h));
  if (ending) return { refusal: { reason: 'period_ends', held: ending } };
  const owing = covering.find((h) => h.pastDue);
  if (owing) return { refusal: { reason: 'past_due', held: owing } };
  if (live[0]) return { refusal: { reason: 'no_credits', held: live[0] } };
  if (held[0]) return { refusal: { reason: 'not_covered', held: held[0] } };
  return { refusal: { reason: 'no_membership' } };
}

async function classTypesOf(tx: Tx, planIds: string[]): Promise<Map<string, Set<string>>> {
  const byPlan = new Map(planIds.map((id) => [id, new Set<string>()]));
  if (!planIds.length) return byPlan;
  const rows = await tx.select().from(planClassTypes).where(inArray(planClassTypes.planId, [...byPlan.keys()]));
  for (const row of rows) byPlan.get(row.planId)!.add(row.classTypeId);
  return byPlan;
}

async function heldPlansOf(tx: Tx, personIds: string[], lock: boolean): Promise<Map<string, HeldPlan[]>> {
  const query = tx
    .select({ sub: subscriptions, plan: plans })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(and(inArray(subscriptions.personId, personIds), inArray(subscriptions.status, ['active', 'past_due'])))
    .orderBy(asc(subscriptions.id));
  const rows = await (lock ? query.for('update', { of: subscriptions }) : query);
  const types = await classTypesOf(tx, rows.map((r) => r.plan.id));
  // Read once the memberships are locked: a hold is agreed under the same lock.
  const holds = await agreedHolds(tx, rows.map((r) => r.sub.id));
  const now = new Date();
  const toHeld = ({ sub, plan }: (typeof rows)[number]): HeldPlan => ({
    subscriptionId: sub.id,
    planName: plan.name,
    pastDue: sub.status === 'past_due',
    creditsRemaining: sub.creditsRemaining,
    periodEnd: (afterHold(sub, holds.get(sub.id)) ?? sub).currentPeriodEnd,
    renews: plan.kind === 'recurring' && !sub.cancelAtPeriodEnd,
    startedAt: sub.startedAt,
    startsLater: sub.startedAt > now,
    hold: holds.get(sub.id),
    allClasses: plan.allClasses,
    openGym: plan.openGym,
    classTypeIds: types.get(plan.id)!,
    appointmentTypeIds: plan.appointmentTypeIds,
  });
  const byPerson = Map.groupBy(rows, (r) => r.sub.personId);
  return new Map(personIds.map((id) => [id, (byPerson.get(id) ?? []).map(toHeld)]));
}

const heldPlans = async (tx: Tx, personId: string, lock: boolean): Promise<HeldPlan[]> => (await heldPlansOf(tx, [personId], lock)).get(personId)!;

/** What it takes to put a refusal into words. */
interface Wording {
  forSale: Array<PlanRules & { id: string; name: string }>;
  /** Of class types and appointment types. */
  typeNames: Map<string, string>;
  timezones: Map<string, string>;
}

async function loadWording(tx: Tx): Promise<Wording> {
  const rows = await tx.select().from(plans).where(and(eq(plans.active, true), eq(plans.trial, false))).orderBy(asc(plans.name), asc(plans.createdAt));
  const types = await classTypesOf(tx, rows.map((p) => p.id));
  const names = await tx.select({ id: classTypes.id, name: classTypes.name }).from(classTypes);
  const appointmentNames = await tx.select({ id: appointmentTypes.id, name: appointmentTypes.name }).from(appointmentTypes);
  const zones = await tx.select({ id: locations.id, timezone: locations.timezone }).from(locations);
  return {
    forSale: rows.map((p) => ({
      id: p.id,
      name: p.name,
      allClasses: p.allClasses,
      openGym: p.openGym,
      classTypeIds: types.get(p.id)!,
      appointmentTypeIds: p.appointmentTypeIds,
    })),
    typeNames: new Map([...names, ...appointmentNames].map((t) => [t.id, t.name])),
    timezones: new Map(zones.map((l) => [l.id, l.timezone])),
  };
}

/** The most plans one message names. */
const PLANS_NAMED = 4;

function explain(refusal: Refusal, visit: Visit, { forSale, typeNames, timezones }: Wording): VisitRefusal {
  const typeId = visit.kind === 'open_gym' ? null : visit.kind === 'class' ? visit.classTypeId : visit.appointmentTypeId;
  const what = visit.kind === 'open_gym' ? 'open gym' : typeId ? typeNames.get(typeId)! : 'this class';
  const thing = visit.kind === 'appointment' ? 'appointment' : 'class';
  const day = (instant: Date) => formatDay(instant, timezones.get(visit.locationId)!);
  const sentence = (): string => {
    if (refusal.reason === 'no_membership') return `No active membership or class credits cover ${what}.`;
    const { planName, periodEnd, renews, hold, startedAt } = refusal.held;
    if (refusal.reason === 'not_covered') return `${planName} does not cover ${what}.`;
    if (refusal.reason === 'no_credits') return `${planName} has no credits left.`;
    if (refusal.reason === 'on_hold') return `${planName} is on hold${hold!.endsAt ? ` until ${day(hold!.endsAt)}` : ''}.`;
    if (refusal.reason === 'not_started') return `${planName} starts on ${day(startedAt)}.`;
    if (refusal.reason === 'past_due') return `The payment for ${planName} is overdue. Booking opens again once it is paid.`;
    if (renews) return `${planName} is paid until ${day(periodEnd!)}. ${thing === 'class' ? 'Later classes' : 'Later appointments'} can be booked once it has renewed.`;
    return `${planName} ends on ${day(periodEnd!)}, before this ${thing}.`;
  };
  // Buying another plan is no answer to a payment that is due, a hold, or a start or renewal that is coming.
  const waiting = ['past_due', 'on_hold', 'not_started'].includes(refusal.reason) || (refusal.reason === 'period_ends' && refusal.held.renews);
  const fitting = waiting ? [] : forSale.filter((p) => covers(p, visit)).map(({ id, name }) => ({ id, name }));
  const names = fitting.slice(0, PLANS_NAMED).map((p) => p.name);
  if (fitting.length > names.length) names.push(`${fitting.length - names.length} more`);
  return { reason: refusal.reason, message: sentence() + (names.length ? ` Plans that cover it: ${names.join(', ')}.` : ''), plans: fitting };
}

/** Why a visit was refused, in words, and which plans on sale would admit. */
export const explainRefusal = async (tx: Tx, refusal: Refusal, visit: Visit): Promise<VisitRefusal> => explain(refusal, visit, await loadWording(tx));

/**
 * Find what pays for a visit. The person's memberships stay locked, so a
 * credit found here cannot be spent by another booking before holdCredit.
 */
export const findEntitlement = async (tx: Tx, personId: string, visit: Visit): Promise<Decision> => decide(await heldPlans(tx, personId, true), visit);

/** Whether a plan covers visits, whoever has it. */
export async function planCovers(tx: Tx, plan: typeof plans.$inferSelect): Promise<(visit: Visit) => boolean> {
  const rules = { ...plan, classTypeIds: (await classTypesOf(tx, [plan.id])).get(plan.id)! };
  return (visit) => covers(rules, visit);
}

/** Which classes a plan would admit to if someone took it now. */
export async function coveredBy<S extends Parameters<typeof classVisit>[0]>(tx: Tx, plan: typeof plans.$inferSelect, sessions: S[]): Promise<S[]> {
  const admits = await planCovers(tx, plan);
  return sessions.filter((s) => admits(classVisit(s)));
}

/** For each class on a schedule, whether this person could book it with what they hold now. Locks nothing. */
export const classAccess = (tx: Tx, personId: string, sessions: Array<Parameters<typeof classVisit>[0]>) => visitAccess(tx, personId, sessions.map(classVisit));

export async function visitAccess(tx: Tx, personId: string, visits: Visit[]): Promise<Array<z.infer<typeof api.ClassAccess>>> {
  const held = await heldPlans(tx, personId, false);
  const decisions = visits.map((visit) => ({ visit, decision: decide(held, visit) }));
  // Most members can book everything they are shown, and then there is nothing to put into words.
  const wording = decisions.some((d) => 'refusal' in d.decision) ? await loadWording(tx) : undefined;
  return decisions.map(({ visit, decision }) =>
    'entitlement' in decision
      ? { covered: true, coveredBy: decision.entitlement, refusal: null }
      : { covered: false, coveredBy: null, refusal: explain(decision.refusal, visit, wording!) },
  );
}

/** What would pay for a visit: a plan now, a membership once it has renewed, or nothing, with the reason as a sentence. */
export type Outlook = { entitlement: Entitlement } | { renewing: string } | { problem: string };

/**
 * What would pay for each of one person's visits if they were booked in this order, each taking its credit from what the
 * others leave. How many credits a renewal will bring is not worked out. With `lock`, the memberships stay locked.
 */
export const outlook = async (tx: Tx, personId: string, visits: Visit[], lock = false): Promise<Outlook[]> => (await outlooks(tx, new Map([[personId, visits]]), lock)).get(personId)!;

/** The same for several people at once. */
export async function outlooks(tx: Tx, visitsOf: Map<string, Visit[]>, lock = false): Promise<Map<string, Outlook[]>> {
  const held = await heldPlansOf(tx, [...visitsOf.keys()], lock);
  const wording = await loadWording(tx);
  return new Map([...visitsOf].map(([personId, visits]) => [personId, ahead(held.get(personId)!, visits, wording)]));
}

function ahead(held: HeldPlan[], visits: Visit[], wording: Wording): Outlook[] {
  return visits.map((visit) => {
    const decision = decide(held, visit);
    if ('entitlement' in decision) {
      const plan = held.find((h) => h.subscriptionId === decision.entitlement.subscriptionId)!;
      if (plan.creditsRemaining !== null) plan.creditsRemaining -= 1;
      return decision;
    }
    const renewing = held.find(
      (h) => covers(h, visit) && !h.pastDue && h.renews && h.periodEnd !== null && h.periodEnd <= visit.at && !(h.hold && holdsAt(h.hold, visit.at)),
    );
    return renewing ? { renewing: renewing.planName } : { problem: explain(decision.refusal, visit, wording).message };
  });
}

/**
 * Whether what paid for a booking may go on paying when the booking moves to
 * another time. A credit it holds counts as still there. Locks the person's memberships.
 */
export async function stillPays(tx: Tx, personId: string, paidBy: { subscriptionId: string; creditHeld: boolean }, visit: Visit): Promise<boolean> {
  const held = (await heldPlans(tx, personId, true)).filter((h) => h.subscriptionId === paidBy.subscriptionId);
  if (paidBy.creditHeld) for (const h of held) h.creditsRemaining = 1;
  return 'entitlement' in decide(held, visit);
}

/**
 * Lock the memberships that canceling these classes or filling their free spots can change: those that pay for a booking
 * and those of people waiting. They are locked in one go, because taken one by one, in the order people booked, two
 * classes with the same people would each wait for the other. The sessions must be locked.
 */
export async function lockMembershipsOf(tx: Tx, sessionIds: string[]): Promise<void> {
  if (!sessionIds.length) return;
  const reserved = (what: SQL | undefined) => and(inArray(reservations.sessionId, sessionIds), what);
  const paying = tx.select({ id: reservations.subscriptionId }).from(reservations).where(reserved(eq(reservations.creditHeld, true)));
  const waiting = tx.select({ id: reservations.personId }).from(reservations).where(reserved(eq(reservations.status, 'waitlisted')));
  await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(or(inArray(subscriptions.id, paying), and(inArray(subscriptions.personId, waiting), inArray(subscriptions.status, ['active', 'past_due']))))
    .orderBy(asc(subscriptions.id))
    .for('update');
}

/** Take one credit from an entitlement findEntitlement has just returned in this transaction. */
export async function holdCredit(tx: Tx, subscriptionId: string): Promise<void> {
  const [sub] = await tx
    .update(subscriptions)
    .set({ creditsRemaining: sql`${subscriptions.creditsRemaining} - 1` })
    .where(and(eq(subscriptions.id, subscriptionId), gt(subscriptions.creditsRemaining, 0)))
    .returning({ orgId: subscriptions.orgId, personId: subscriptions.personId, creditsRemaining: subscriptions.creditsRemaining });
  if (!sub) throw new Error(`No credit left on subscription ${subscriptionId}`);
  await emit(tx, sub.orgId, 'subscription.credit_used', { subscriptionId, personId: sub.personId, creditsRemaining: sub.creditsRemaining! });
}

/** Give held credits back, e.g. when a class is canceled: one for each time a membership is named. Several memberships must be locked. */
export async function releaseCredits(tx: Tx, subscriptionIds: string[]): Promise<void> {
  if (!subscriptionIds.length) return;
  const ids = sql`${sql.param(subscriptionIds)}::uuid[]`;
  await tx
    .update(subscriptions)
    .set({ creditsRemaining: sql`${subscriptions.creditsRemaining} + cardinality(array_positions(${ids}, ${subscriptions.id}))` })
    .where(and(sql`${subscriptions.id} = any(${ids})`, isNotNull(subscriptions.creditsRemaining)));
}

export const releaseCredit = (tx: Tx, subscriptionId: string): Promise<void> => releaseCredits(tx, [subscriptionId]);
