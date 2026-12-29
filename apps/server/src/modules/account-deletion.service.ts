import type { api } from '@openjim/contracts';
import { and, asc, count, eq, gt, inArray, isNull, ne, notExists, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import type { Db, Tx } from '../db/client.js';
import {
  appointmentBookings, appointments, appointmentTypes, automationRuns, checkinCredentials, checkins, classSessions, clientNotes, coachDateHours, coachNotes,
  coachProfiles, coachQualifications, coachTimeOff, coachWeeklyHours, conversationMessages, conversationNumbers, conversations, coverRequests, families, familyMembers, invoices, kioskVisits, manualLifts,
  membershipHolds, messages, messageSuppressions, orgMembers, orgs, outboxEvents, paymentMethods, payments, people, personActivities, personDivisions, plans,
  providerCustomers, pushPreferences, pushReceipts, reservations, results, roles, sessions, signatures, staffInvites, subscriptions, trainingPreferences, trialLinks, trials, users, userTokens,
} from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { conflict, HttpError } from '../lib/errors.js';
import { hasSystemSender, orgsOf, type AccountDeps } from './accounts.service.js';
import { cancelBooking, cutoffOf } from './appointments/booking.js';
import { moveMoney } from './appointments/payment.js';
import { cancelReservation } from './attendance.service.js';
import { assertProviderAnswers, isAccessRefusal, removeMethod, syncMethods } from './billing/payment-methods.js';
import { findProvider, type BillingDeps } from './billing/provider.js';
import { cancelSubscription } from './billing/subscriptions.js';
import { removeMember } from './families/families.service.js';
import { nameOf, placeInFamily } from './families/relations.js';
import { noticeKey, recount } from './inbox/conversations.js';
import { toE164 } from './messaging/address.js';
import { CALLED_OFF } from './messaging/objections.js';
import { staffWith, writeToStaff } from './messaging/staff.js';
import { assertAnotherOwner, takeOffStaff } from './staff.service.js';

/**
 * People delete their account.
 *
 * The login goes for good. A gym has to keep its books, so in each gym the profile stays as a row that payments, visits
 * and signatures hang on, and loses everything that says who it was. docs/architecture.md, section 9, lists table by
 * table what goes and what stays; account-deletion.test.ts fails when a new table is not decided on.
 *
 * One transaction cannot do it all: canceling a class locks the class before the memberships, and ending a membership
 * locks that first, and the payment provider has to be asked in between. So each gym is taken in steps, every one of them
 * a transaction that can be repeated, and `erase` comes last and does nothing unless it finds everything settled. Whoever
 * is interrupted still has their login, and starts again where it stopped.
 */

export type DeletionDeps = AccountDeps & BillingDeps;
type Blocker = z.infer<typeof api.DeletionBlocker>;
type AtGym = z.infer<typeof api.DeletionAtGym>;
interface Who {
  userId: string;
  orgId: string;
  /** Missing for staff who are not members of the gym. */
  personId: string | undefined;
}

const DELETED = { firstName: 'Deleted', lastName: 'member' };
const FORMER_COACH = 'Former coach';
const LIVE = ['active', 'past_due'] as const;
/** Something new can turn up between the steps. More often than this, somebody is adding things on purpose. */
const ROUNDS = 3;

const list = (names: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format([...new Set(names)]);

async function whoAt(tx: Tx, orgId: string, userId: string): Promise<Who> {
  const [person] = await tx.select({ id: people.id }).from(people).where(and(eq(people.orgId, orgId), eq(people.userId, userId)));
  return { userId, orgId, personId: person?.id };
}

// What is still open ------------------------------------------------------------------

/** Of bookings to come, those that canceling does something about. One checked in to already counts as a visit. */
const classesToCome = (tx: Tx, orgId: string, personId: string, now: Date) =>
  tx
    .select({ id: reservations.id })
    .from(reservations)
    .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
    .where(
      and(
        eq(reservations.orgId, orgId),
        eq(reservations.personId, personId),
        ne(reservations.status, 'canceled'),
        eq(classSessions.status, 'scheduled'),
        gt(classSessions.startsAt, now),
        notExists(tx.select({ one: sql`1` }).from(checkins).where(and(eq(checkins.sessionId, reservations.sessionId), eq(checkins.personId, reservations.personId)))),
      ),
    )
    .orderBy(asc(classSessions.startsAt), asc(reservations.id));

const appointmentsToCome = (tx: Tx, orgId: string, personId: string, now: Date) =>
  tx
    .select({ booking: appointmentBookings, startsAt: appointments.startsAt, type: appointmentTypes })
    .from(appointmentBookings)
    .innerJoin(appointments, eq(appointments.id, appointmentBookings.appointmentId))
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .where(and(eq(appointmentBookings.orgId, orgId), eq(appointmentBookings.personId, personId), eq(appointmentBookings.status, 'booked'), gt(appointments.startsAt, now)))
    .orderBy(asc(appointments.startsAt), asc(appointmentBookings.id));

const liveMemberships = (tx: Tx, orgId: string, personId: string) =>
  tx
    .select({ id: subscriptions.id, planName: plans.name })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(and(eq(subscriptions.orgId, orgId), eq(subscriptions.personId, personId), inArray(subscriptions.status, [...LIVE])))
    .orderBy(asc(subscriptions.id));

const openInvoices = (tx: Tx, orgId: string, personId: string) =>
  tx
    .select({
      description: invoices.description,
      pending: sql<boolean>`exists (select 1 from ${payments} where payments.invoice_id = invoices.id and payments.status = 'pending')`,
    })
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), eq(invoices.status, 'open'), or(eq(invoices.personId, personId), eq(invoices.payerId, personId))));

/** The memberships of others that are charged to this person's payment methods from now on. */
const paidForOthers = (tx: Tx, personId: string) =>
  tx
    .select({ person: people, planName: plans.name })
    .from(subscriptions)
    .innerJoin(paymentMethods, eq(paymentMethods.id, subscriptions.paymentMethodId))
    .innerJoin(people, eq(people.id, subscriptions.personId))
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(
      and(
        eq(paymentMethods.personId, personId),
        ne(subscriptions.personId, personId),
        or(eq(subscriptions.status, 'past_due'), and(eq(subscriptions.status, 'active'), eq(plans.kind, 'recurring'), eq(subscriptions.cancelAtPeriodEnd, false))),
      ),
    );

async function leftWithoutGuardian(tx: Tx, personId: string): Promise<string[]> {
  const place = await placeInFamily(tx, personId);
  if (place?.role !== 'guardian') return [];
  const members = await tx
    .select({ person: people, role: familyMembers.role })
    .from(familyMembers)
    .innerJoin(people, eq(people.id, familyMembers.personId))
    .where(eq(familyMembers.familyId, place.familyId));
  if (members.some((m) => m.role === 'guardian' && m.person.id !== personId)) return [];
  return members.filter((m) => m.role === 'child').map((m) => nameOf(m.person));
}

const roleOf = async (tx: Tx, userId: string) =>
  (await tx.select({ isOwner: roles.isOwner }).from(orgMembers).innerJoin(roles, eq(roles.id, orgMembers.roleId)).where(eq(orgMembers.userId, userId)))[0];

/** What would break, or be lost, if this person went now. */
async function blockersAt(tx: Tx, { userId, orgId, personId }: Who, now: Date): Promise<Blocker[]> {
  const found: Blocker[] = [];
  const add = (code: Blocker['code'], message: string) => found.push({ code, message });

  if ((await roleOf(tx, userId))?.isOwner) {
    const owners = await tx.select({ userId: orgMembers.userId }).from(orgMembers).innerJoin(roles, and(eq(roles.id, orgMembers.roleId), eq(roles.isOwner, true)));
    if (owners.length <= 1) add('sole_owner', 'You are the only owner of this gym, and nobody could run it without one. Make someone else an owner first.');
  }
  if (!personId) return found;

  const bills = await openInvoices(tx, orgId, personId);
  const toCome = await appointmentsToCome(tx, orgId, personId, now);
  const [confirming] = await tx
    .select({ id: appointmentBookings.id })
    .from(appointmentBookings)
    .leftJoin(paymentMethods, eq(paymentMethods.id, appointmentBookings.paymentMethodId))
    .where(and(eq(appointmentBookings.awaitingPayment, true), or(eq(appointmentBookings.personId, personId), eq(paymentMethods.personId, personId))))
    .limit(1);
  if (confirming || bills.some((b) => b.pending)) {
    add('payment_pending', 'A payment is still being processed. Try again once it has gone through or failed. A bank payment can take a few days.');
  }
  const owed = bills.filter((b) => !b.pending).map((b) => b.description);
  if (owed.length) add('invoice_open', `This has not been paid yet: ${list(owed)}. Pay it, or ask the gym to cancel it, first.`);

  const children = await leftWithoutGuardian(tx, personId);
  if (children.length) {
    add('sole_guardian', `You are the only guardian of ${list(children)}. Ask the gym to make someone else in the family a guardian, or to take the children out of the family, first.`);
  }
  const others = await paidForOthers(tx, personId);
  if (others.length) {
    const whose = list(others.map((o) => `${nameOf(o.person)} (${o.planName})`));
    add('pays_for_others', `These memberships are charged to your payment method: ${whose}. Ask the gym to have someone else pay for them, or to cancel them, first.`);
  }
  const late = toCome.filter(({ booking, type, startsAt }) => {
    const losesPayment = type.lateCancelForfeits && (booking.subscriptionId || booking.invoiceId || booking.payWith);
    return now > cutoffOf(type, startsAt) && (losesPayment || type.lateCancelFeeAmount > 0);
  });
  if (late.length) {
    add('late_appointment', `It is too late to cancel this appointment for free: ${list(late.map((l) => l.type.name))}. Cancel it yourself first, or wait until it has taken place.`);
  }
  return found;
}

// What will happen --------------------------------------------------------------------

async function teaches(tx: Tx, orgId: string, userId: string, now: Date): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(sql`
    select ((select count(*) from class_sessions s where s.org_id = ${orgId} and s.status = 'scheduled' and s.starts_at > ${now.toISOString()}::timestamptz
        and (s.coach_user_id = ${userId} or exists (select 1 from class_session_assistants a where a.session_id = s.id and a.user_id = ${userId})))
      + (select count(*) from appointments a where a.org_id = ${orgId} and a.status = 'scheduled' and a.starts_at > ${now.toISOString()}::timestamptz and a.coach_user_id = ${userId}))::int as n`);
  return rows[0]!.n;
}

async function previewAt(tx: Tx, who: Who, now: Date): Promise<AtGym> {
  const { orgId, userId, personId } = who;
  const [org] = await tx.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, orgId));
  const isStaff = (await roleOf(tx, userId)) !== undefined;
  const number = async (rows: Promise<Array<{ n: number }>>) => (await rows)[0]!.n;
  return {
    orgId,
    orgName: org!.name,
    isMember: personId !== undefined,
    isStaff,
    blockers: await blockersAt(tx, who, now),
    ends: {
      memberships: personId ? (await liveMemberships(tx, orgId, personId)).map((m) => m.planName) : [],
      classes: personId ? (await classesToCome(tx, orgId, personId, now)).length : 0,
      appointments: personId ? (await appointmentsToCome(tx, orgId, personId, now)).length : 0,
      paymentMethods: personId ? await number(tx.select({ n: count() }).from(paymentMethods).where(eq(paymentMethods.personId, personId))) : 0,
      toTeach: isStaff ? await teaches(tx, orgId, userId, now) : 0,
    },
    keeps: {
      invoices: personId ? await number(tx.select({ n: count() }).from(invoices).where(or(eq(invoices.personId, personId), eq(invoices.payerId, personId)))) : 0,
      visits: personId ? await number(tx.select({ n: count() }).from(checkins).where(eq(checkins.personId, personId))) : 0,
      signatures: personId ? await number(tx.select({ n: count() }).from(signatures).where(or(eq(signatures.personId, personId), eq(signatures.guardianId, personId)))) : 0,
    },
  };
}

/** What deleting an account would do and what stands in the way, gym by gym. Changes nothing. */
export async function previewDeletion({ db, config }: Pick<DeletionDeps, 'db' | 'config'>, userId: string, now: Date): Promise<z.infer<typeof api.AccountDeletion>> {
  const gyms: AtGym[] = [];
  for (const orgId of await orgsOf(db.system, userId)) gyms.push(await db.withOrg(orgId, async (tx) => previewAt(tx, await whoAt(tx, orgId, userId), now)));
  gyms.sort((a, b) => a.orgName.localeCompare(b.orgName) || a.orgId.localeCompare(b.orgId));
  return { canDelete: gyms.every((g) => !g.blockers.length), confirmationEmail: hasSystemSender(config), gyms };
}

const refuse = (gyms: Array<Pick<AtGym, 'orgName' | 'blockers'>>): void => {
  const reasons = gyms.flatMap((g) => g.blockers.map((b) => `${g.orgName}: ${b.message}`));
  if (reasons.length) throw new HttpError(409, 'deletion_blocked', reasons.join(' '));
};

// Settling what is open ---------------------------------------------------------------

/** Each booking by itself, as when the person cancels it, so that credits, refunds and the waitlist follow. */
async function cancelBookings(deps: DeletionDeps, { orgId, userId }: Who, personId: string, now: Date): Promise<void> {
  const { classes, visits } = await deps.db.withOrg(orgId, async (tx) => ({
    classes: await classesToCome(tx, orgId, personId, now),
    visits: await appointmentsToCome(tx, orgId, personId, now),
  }));
  for (const { id } of classes) await deps.db.withOrg(orgId, (tx) => cancelReservation(tx, id, { asPersonId: personId, now }));
  for (const { booking } of visits) {
    // No fee applies: that would have been a blocker.
    const after = await deps.db.withOrg(orgId, (tx) => cancelBooking(tx, booking.id, { kind: 'client', personId, userId }, { applyPolicy: false }, now));
    await moveMoney(deps, orgId, after, now);
  }
}

/** End the memberships and leave the family, together, unless something stands in the way by now. */
async function endMemberships(tx: Tx, who: Who, personId: string, now: Date): Promise<void> {
  const place = await placeInFamily(tx, personId);
  if (place) await tx.select({ id: families.id }).from(families).where(eq(families.id, place.familyId)).for('update');
  // Those of others that this person paid for change too when they leave the family. All are locked in one go, in the usual order.
  const mine = tx.select({ id: paymentMethods.id }).from(paymentMethods).where(eq(paymentMethods.personId, personId));
  await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(or(eq(subscriptions.personId, personId), inArray(subscriptions.paymentMethodId, mine)))
    .orderBy(asc(subscriptions.id))
    .for('update');
  // A renewal may have begun to charge since this was asked first.
  const [org] = await tx.select({ orgName: orgs.name }).from(orgs);
  refuse([{ orgName: org!.orgName, blockers: await blockersAt(tx, who, now) }]);
  for (const { id } of await liveMemberships(tx, who.orgId, personId)) await cancelSubscription(tx, id, personId, { atPeriodEnd: false }, now);
  const still = await placeInFamily(tx, personId);
  if (still) await removeMember(tx, still.familyId, personId);
}

/**
 * Have the provider forget every payment method, also one from a form that was never finished here. A provider that does
 * not answer is asked again later. One that refuses the gym's keys would keep the account here for good, so the methods
 * are then removed here only, and the gym is told to remove them there.
 */
async function removeMethods(deps: DeletionDeps, orgId: string, personId: string): Promise<void> {
  const { connected, customers } = await deps.db.withOrg(orgId, async (tx) => ({
    connected: (await tx.select({ provider: orgs.paymentProvider }).from(orgs))[0]!.provider,
    customers: await tx.select().from(providerCustomers).where(eq(providerCustomers.personId, personId)),
  }));
  /** Without a name, which has to go. What the provider calls them is all the gym needs to find them there. */
  const tellGym = async (tx: Tx, id: string, record: string | undefined) =>
    writeToStaff(deps.messenger, tx, orgId, await staffWith(tx, 'billing.manage'), 'billing.card_left_at_provider', `${personId}:${id}`, {
      provider: { name: findProvider(deps.payments, id)?.displayName ?? id, record: customers.find((c) => c.provider === id)?.providerCustomerId ?? record ?? '' },
    });

  if (connected && findProvider(deps.payments, connected) && customers.some((c) => c.provider === connected)) {
    try {
      await syncMethods(deps, orgId, personId);
    } catch (err) {
      if (!isAccessRefusal(err)) throw err;
      await deps.db.withOrg(orgId, (tx) => tellGym(tx, connected, undefined));
    }
  }
  const methods = await deps.db.withOrg(orgId, (tx) => tx.select({ id: paymentMethods.id }).from(paymentMethods).where(eq(paymentMethods.personId, personId)));
  for (const { id } of methods) {
    await removeMethod(deps, orgId, personId, id, (tx, method) => tellGym(tx, method.provider, method.providerMethodId)).catch((err: unknown) => {
      // The same request sent twice at once.
      if (!(err instanceof HttpError && err.statusCode === 404)) throw err;
    });
  }
}

async function leaveStaff(tx: Tx, orgId: string, userId: string): Promise<void> {
  const role = await roleOf(tx, userId);
  if (!role) return;
  if (role.isOwner) await assertAnotherOwner(tx);
  await takeOffStaff(tx, orgId, userId);
}

// Erasing -----------------------------------------------------------------------------
// With system access: request code may not delete from or change some of these tables, and should not be able to. So every
// query names the gym.

/** Whether anything about the person is left that has to be settled first. They must be locked. */
async function settled(tx: Tx, orgId: string, personId: string, now: Date): Promise<boolean> {
  const left = [
    await liveMemberships(tx, orgId, personId),
    await openInvoices(tx, orgId, personId),
    await classesToCome(tx, orgId, personId, now),
    await appointmentsToCome(tx, orgId, personId, now),
    await tx.select({ id: paymentMethods.id }).from(paymentMethods).where(and(eq(paymentMethods.orgId, orgId), eq(paymentMethods.personId, personId))),
    await tx.select({ id: familyMembers.familyId }).from(familyMembers).where(and(eq(familyMembers.orgId, orgId), eq(familyMembers.personId, personId))),
  ];
  return left.every((rows) => rows.length === 0);
}

/**
 * Everything the gym sent them, and what it wrote to others about them: notices to staff, and what was sent to whoever paid
 * for them. Never found by their name, which can be that of somebody else, or of the gym. So a message from before
 * `about_person_id` was recorded, and one about several people, stays as it is.
 */
async function eraseMessages(tx: Tx, orgId: string, personId: string | undefined, login: string, conversationIds: string[], now: Date): Promise<void> {
  await tx
    .update(messages)
    .set({
      recipient: '',
      recipientName: null,
      subject: null,
      bodyText: '',
      bodyHtml: null,
      providerMessageId: null,
      requestHash: null,
      // It names the account a notification was for, and the child.
      pushLink: sql`case when ${messages.channel} = 'push' then '{}'::jsonb end`,
      status: sql`case when ${messages.status} = 'queued' then 'canceled' else ${messages.status} end`,
      detail: sql`case when ${messages.status} = 'queued' then ${CALLED_OFF.account} end`,
      finishedAt: sql`case when ${messages.status} = 'queued' then ${now.toISOString()}::timestamptz else ${messages.finishedAt} end`,
    })
    .where(
      and(
        eq(messages.orgId, orgId),
        or(
          ...(personId ? [eq(messages.personId, personId), eq(messages.aboutPersonId, personId)] : []),
          and(isNull(messages.personId), eq(messages.recipient, login)),
          // What staff wrote to a number that was with nobody yet, and the notices to staff that name the number.
          ...(conversationIds.length
            ? [
                inArray(messages.id, tx.select({ id: conversationMessages.messageId }).from(conversationMessages).where(inArray(conversationMessages.conversationId, conversationIds))),
                ...conversationIds.map((id) => sql`starts_with(${messages.idempotencyKey}, ${`${noticeKey(id)}:`})`),
              ]
            : []),
        ),
      ),
    );
}

const lower = (column: PgColumn) => sql`lower(${column})`;

interface Addresses {
  emails: string[];
  phones: string[];
}

/** Of someone's addresses, those that nobody else at the gym has, such as their family. For once their own profile is empty. */
async function onlyTheirs(tx: Tx, orgId: string, personId: string | undefined, { emails, phones }: Addresses): Promise<Addresses> {
  const nobody = async (has: SQL) => (await tx.$count(people, and(eq(people.orgId, orgId), has))) === 0;
  const left: Addresses = { emails: [], phones: [] };
  for (const address of emails) if (await nobody(eq(lower(people.email), address))) left.emails.push(address);
  for (const address of phones) {
    const linked = await tx.$count(conversationNumbers, and(eq(conversationNumbers.orgId, orgId), eq(conversationNumbers.phone, address), personId ? ne(conversationNumbers.personId, personId) : undefined));
    if (!linked && (await nobody(sql`right(regexp_replace(${people.phone}, '\\D', '', 'g'), 9) = right(${address}, 9)`))) left.phones.push(address);
  }
  return left;
}

/** Their conversation, and those with numbers that are only theirs, from before anybody said so. */
async function conversationsOf(tx: Tx, orgId: string, personId: string, phones: string[]): Promise<string[]> {
  const rows = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.orgId, orgId), or(eq(conversations.personId, personId), inArray(conversations.phone, phones))))
    .orderBy(asc(conversations.id));
  return rows.map((r) => r.id);
}

/**
 * What was written with them goes, also where they are a guardian in the conversation about a child: what they wrote
 * there and what was sent to them. The rest of it stays for the other guardians and the gym.
 */
async function eraseConversations(tx: Tx, orgId: string, personId: string, ids: string[], { emails, phones }: Addresses): Promise<void> {
  await tx.delete(conversationNumbers).where(and(eq(conversationNumbers.orgId, orgId), eq(conversationNumbers.personId, personId)));
  // Locked before what is in it, as by everyone who writes.
  await tx.select({ id: conversations.id }).from(conversations).where(inArray(conversations.id, ids)).orderBy(asc(conversations.id)).for('update');
  await tx.delete(conversations).where(and(eq(conversations.orgId, orgId), inArray(conversations.id, ids)));

  const sent = tx.select({ id: messages.id }).from(messages).where(and(eq(messages.orgId, orgId), eq(messages.personId, personId)));
  const theirs = and(
    eq(conversationMessages.orgId, orgId),
    or(eq(conversationMessages.authorPersonId, personId), inArray(conversationMessages.messageId, sent), inArray(lower(conversationMessages.address), [...emails, ...phones])),
  );
  const others = (await tx.selectDistinct({ id: conversationMessages.conversationId }).from(conversationMessages).where(theirs)).map((r) => r.id);
  if (!others.length) return;
  await tx.select({ id: conversations.id }).from(conversations).where(inArray(conversations.id, others)).orderBy(asc(conversations.id)).for('update');
  await tx.delete(conversationMessages).where(theirs);
  for (const id of others) await recount(tx, id);
}

/** A block on writing to an address goes with the address. */
async function eraseSuppressions(tx: Tx, orgId: string, { emails, phones }: Addresses): Promise<void> {
  const blocked = (channel: 'email' | 'sms', addresses: string[]) => and(eq(messageSuppressions.channel, channel), inArray(messageSuppressions.address, addresses));
  await tx.delete(messageSuppressions).where(and(eq(messageSuppressions.orgId, orgId), or(blocked('email', emails), blocked('sms', phones))));
}

/** Events hold ids, apart from texts people wrote, what providers said about an address, and where a lead came from. */
async function eraseEvents(tx: Tx, orgId: string, personId: string, { emails, phones }: Addresses): Promise<void> {
  const clear = async (type: 'message.received' | 'message.failed' | 'lead.created', empty: object, whose: SQL | undefined) => {
    await tx
      .update(outboxEvents)
      .set({ payload: sql`${outboxEvents.payload} || ${JSON.stringify(empty)}::jsonb` })
      .where(and(eq(outboxEvents.orgId, orgId), eq(outboxEvents.type, type), whose));
  };
  const theirs = sql`${outboxEvents.payload} ->> 'personId' = ${personId}`;
  // What they wrote in the app as a child's guardian says that it is from them.
  const fromThem = inArray(sql`lower(${outboxEvents.payload} ->> 'from')`, [...emails, ...phones, personId]);
  await clear('message.received', { from: '', body: '' }, or(theirs, fromThem));
  await clear('message.failed', { detail: null }, theirs);
  await clear('lead.created', { source: null }, theirs);
}

async function erasePerson(tx: Tx, orgId: string, personId: string, now: Date): Promise<void> {
  const its = (table: { orgId: PgColumn; personId: PgColumn }) => and(eq(table.orgId, orgId), eq(table.personId, personId));
  for (const table of [clientNotes, personActivities, trialLinks, checkinCredentials, kioskVisits, results, manualLifts, trainingPreferences, personDivisions, providerCustomers]) {
    await tx.delete(table).where(its(table));
  }
  await tx.update(trials).set({ emailKey: null }).where(its(trials));
  await tx.update(automationRuns).set({ status: 'stopped', detail: CALLED_OFF.account, nextStepAt: null, endedAt: now }).where(and(its(automationRuns), eq(automationRuns.status, 'active')));
  // Of a booking from the public page, the hash is of a name and an address too, and who guesses them right can tell.
  await tx.update(appointmentBookings).set({ guestToken: null, requestHash: null }).where(its(appointmentBookings));
  await tx.update(checkins).set({ overrideReason: null }).where(its(checkins));
  await tx.update(subscriptions).set({ cancelReason: null }).where(its(subscriptions));
  // One of the reasons is an injury.
  const held = tx.select({ id: subscriptions.id }).from(subscriptions).where(its(subscriptions));
  await tx.update(membershipHolds).set({ reason: 'other', note: null }).where(and(eq(membershipHolds.orgId, orgId), inArray(membershipHolds.subscriptionId, held)));
  await tx
    .update(people)
    .set({
      ...DELETED,
      email: null,
      phone: null,
      status: 'inactive',
      notes: null,
      inviteCodeHash: null,
      inviteExpiresAt: null,
      leadSource: null,
      leadCampaign: null,
      leadOwnerUserId: null,
      leadLostReason: null,
      followUpOn: null,
      userId: null,
      deletedAt: now,
    })
    .where(and(eq(people.orgId, orgId), eq(people.id, personId)));
}

/** A coach's profile stays for the classes they gave and the pay they are owed, without saying who they are. */
async function eraseCoach(tx: Tx, orgId: string, userId: string): Promise<void> {
  const [profile] = await tx
    .update(coachProfiles)
    .set({ name: FORMER_COACH, photoUrl: null, bio: null, active: false })
    .where(and(eq(coachProfiles.orgId, orgId), eq(coachProfiles.userId, userId)))
    .returning();
  await tx.delete(clientNotes).where(and(eq(clientNotes.orgId, orgId), eq(clientNotes.authorUserId, userId)));
  if (!profile) return;
  for (const table of [coachQualifications, coachNotes, coachWeeklyHours, coachDateHours, coachTimeOff]) {
    await tx.delete(table).where(and(eq(table.orgId, orgId), eq(table.userId, userId)));
  }
  await tx.update(coverRequests).set({ note: null, requestHash: null }).where(and(eq(coverRequests.orgId, orgId), eq(coverRequests.userId, userId)));
}

/** Erase someone at one gym. False when something has been added since it was settled. */
async function erase({ db, messenger }: DeletionDeps, { orgId, userId, personId }: Who, now: Date): Promise<boolean> {
  return db.system.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    // The same request sent twice at once.
    if (!user) return true;
    const login = user.email.trim().toLowerCase();
    const addresses: Addresses = { emails: [login], phones: [] };
    if ((await tx.$count(orgMembers, and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))) > 0) return false;

    if (personId) {
      // As everywhere: memberships, then their payment methods, then the person. From then on nothing can be added (see
      // 0047_deleted_people.sql), and whatever was being added is there to be found.
      await tx.select({ id: subscriptions.id }).from(subscriptions).where(and(eq(subscriptions.orgId, orgId), eq(subscriptions.personId, personId))).orderBy(asc(subscriptions.id)).for('update');
      await tx.select({ id: paymentMethods.id }).from(paymentMethods).where(and(eq(paymentMethods.orgId, orgId), eq(paymentMethods.personId, personId))).orderBy(asc(paymentMethods.id)).for('update');
      const [person] = await tx.select().from(people).where(and(eq(people.orgId, orgId), eq(people.id, personId))).for('update');
      if (!person || person.deletedAt) return true;
      if (!(await settled(tx, orgId, personId, now))) return false;

      const { settings } = await messenger.orgContext(tx, orgId);
      const phone = person.phone ? toE164(person.phone, settings.countryCode) : undefined;
      if (person.email) addresses.emails.push(person.email.trim().toLowerCase());
      const linked = await tx.select({ phone: conversationNumbers.phone }).from(conversationNumbers).where(and(eq(conversationNumbers.orgId, orgId), eq(conversationNumbers.personId, personId)));
      addresses.phones.push(...new Set([...(phone ? [phone] : []), ...linked.map((l) => l.phone)]));
      const no = { category: 'marketing', granted: false } as const;
      await messenger.setConsent(tx, orgId, personId, [{ channel: 'email', ...no }, { channel: 'sms', ...no }], 'member');
      await erasePerson(tx, orgId, personId, now);
      await emit(tx, orgId, 'person.deleted', { personId });
    }
    await eraseCoach(tx, orgId, userId);
    await tx.delete(pushPreferences).where(and(eq(pushPreferences.orgId, orgId), eq(pushPreferences.userId, userId)));
    const theirs = await onlyTheirs(tx, orgId, personId, addresses);
    const talks = personId ? await conversationsOf(tx, orgId, personId, theirs.phones) : [];
    await eraseMessages(tx, orgId, personId, login, talks, now);
    if (personId) {
      await eraseConversations(tx, orgId, personId, talks, theirs);
      await eraseEvents(tx, orgId, personId, theirs);
    }
    await eraseSuppressions(tx, orgId, theirs);
    await tx.delete(staffInvites).where(and(eq(staffInvites.orgId, orgId), eq(staffInvites.email, login)));
    return true;
  });
}

/** Every gym that knows the account: those it belongs to, those where it once worked, those where it chose its notifications, those that invited its address to the staff, and those that wrote to it outside a profile. */
async function gymsWithTraces(tx: Tx | Db, userId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ org_id: string }>(sql`
    select org_id from coach_profiles where user_id = ${userId}
    union select org_id from push_preferences where user_id = ${userId}
    union select i.org_id from staff_invites i join users u on lower(u.email) = lower(i.email) where u.id = ${userId}
    union select m.org_id from messages m join users u on lower(u.email) = m.recipient where u.id = ${userId} and m.person_id is null and m.org_id is not null`);
  return [...new Set([...(await orgsOf(tx, userId)), ...rows.map((r) => r.org_id)])];
}

/** Whether the login is gone. It stays while the account still reaches a gym, which can be one it joined a moment ago. */
async function eraseLogin({ db, config, messenger }: DeletionDeps, userId: string): Promise<boolean> {
  return db.system.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!user || user.passwordHash === null) return true;
    if ((await orgsOf(tx, userId)).length) return false;

    const email = user.email.trim().toLowerCase();
    // With their phones, and what is still to be heard of notifications, before the messages: sending one locks them in this order.
    await tx.delete(sessions).where(eq(sessions.userId, userId));
    await tx.delete(pushReceipts).where(inArray(pushReceipts.messageId, tx.select({ id: messages.id }).from(messages).where(eq(messages.userId, userId))));
    await tx.delete(messages).where(eq(messages.userId, userId));
    if ((await tx.$count(people, eq(lower(people.email), email))) === 0) {
      await tx.delete(messageSuppressions).where(and(sql`${messageSuppressions.orgId} is null`, eq(messageSuppressions.channel, 'email'), eq(messageSuppressions.address, email)));
    }
    if (hasSystemSender(config)) {
      await messenger.enqueueAccount(tx, { key: 'account.deleted', userId: null, to: { address: user.email, name: user.name }, data: {}, idempotencyKey: `account.deleted:${userId}` });
    }
    await tx.delete(userTokens).where(eq(userTokens.userId, userId));
    // The classes and the pay of someone who has coached hang on this row, at every gym where they did.
    const [coached] = await tx.select({ orgId: coachProfiles.orgId }).from(coachProfiles).where(eq(coachProfiles.userId, userId)).limit(1);
    if (coached) {
      await tx.update(users).set({ email: `${userId}@deleted.invalid`, name: FORMER_COACH, passwordHash: null, emailVerifiedAt: null }).where(eq(users.id, userId));
    } else await tx.delete(users).where(eq(users.id, userId));
    return true;
  });
}

/** Delete an account. The caller has checked the password. Repeating it, also after an interruption, is safe. */
export async function deleteAccount(deps: DeletionDeps, userId: string, now: Date): Promise<void> {
  const { db } = deps;
  for (let round = 0; round < ROUNDS; round++) {
    // All gyms are asked before anything is changed at one of them.
    refuse((await previewDeletion(deps, userId, now)).gyms);
    const gyms = await gymsWithTraces(db.system, userId);
    for (const orgId of gyms) {
      const { personId } = await db.withOrg(orgId, (tx) => whoAt(tx, orgId, userId));
      if (personId) await assertProviderAnswers(deps, orgId, personId);
    }
    for (const orgId of gyms) {
      const who = await db.withOrg(orgId, (tx) => whoAt(tx, orgId, userId));
      const { personId } = who;
      if (personId) {
        await cancelBookings(deps, who, personId, now);
        await db.withOrg(orgId, (tx) => endMemberships(tx, who, personId, now));
        await removeMethods(deps, orgId, personId);
      }
      await db.withOrg(orgId, (tx) => leaveStaff(tx, orgId, userId));
      await erase(deps, who, now);
    }
    if (await eraseLogin(deps, userId)) return;
  }
  throw conflict('Something was added to your account while it was being deleted. Look at what is left, and try again');
}
