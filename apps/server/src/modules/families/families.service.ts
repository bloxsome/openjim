import { api } from '@openjim/contracts';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { appointmentBookings, checkinCredentials, families, familyMembers, invoices, paymentMethods, people, plans, subscriptions, trainingPreferences } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { conflict, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { leadCreated } from '../leads/pipeline.js';
import { nameOf, placeInFamily, type FamilyRole } from './relations.js';

type NewMember = z.infer<typeof api.AddFamilyMemberBody>;
type PersonRow = typeof people.$inferSelect;
type FamilyRow = typeof families.$inferSelect;

const ROLE_ORDER = sql`array_position(array['guardian', 'adult', 'child'], ${familyMembers.role})`;

const membersOf = (tx: Tx, familyId: string) =>
  tx
    .select({ person: people, role: familyMembers.role })
    .from(familyMembers)
    .innerJoin(people, eq(people.id, familyMembers.personId))
    .where(eq(familyMembers.familyId, familyId))
    .orderBy(ROLE_ORDER, asc(familyMembers.createdAt), asc(people.firstName));

export async function familyView(tx: Tx, familyId: string): Promise<z.infer<typeof api.Family>> {
  const [family] = await tx.select().from(families).where(eq(families.id, familyId));
  const members = await membersOf(tx, familyId);
  return {
    id: familyId,
    payerId: family!.payerId,
    people: members.map(({ person, role }) => ({ personId: person.id, firstName: person.firstName, lastName: person.lastName, role, hasAccount: person.userId !== null })),
  };
}

export async function familyOf(tx: Tx, personId: string) {
  const place = await placeInFamily(tx, personId);
  return place ? familyView(tx, place.familyId) : null;
}

/** What a member is told about their own family: whom they act for, and who pays. */
export async function myFamily(tx: Tx, personId: string): Promise<z.infer<typeof api.MyFamily>> {
  const place = await placeInFamily(tx, personId);
  if (!place) return { children: [], payer: null };
  const members = await membersOf(tx, place.familyId);
  const payer = members.find((m) => m.person.id === place.payerId);
  return {
    children:
      place.role === 'guardian'
        ? members.filter((m) => m.role === 'child').map(({ person }) => ({ personId: person.id, firstName: person.firstName, lastName: person.lastName }))
        : [],
    payer: payer ? { name: nameOf(payer.person), isMe: payer.person.id === personId } : null,
  };
}

/** Every change to a family starts by locking it. That settles who is in it and as what. */
async function lockFamily(tx: Tx, familyId: string): Promise<FamilyRow> {
  const [family] = await tx.select().from(families).where(eq(families.id, familyId)).for('update');
  if (!family) throw notFound('Family not found');
  return family;
}

/**
 * Someone in a locked family. The person is not locked: a renewal locks the membership and then needs the person for
 * its invoice, so whoever goes on to the memberships must not hold the person.
 */
async function memberIn(tx: Tx, familyId: string, personId: string): Promise<{ person: PersonRow; role: FamilyRole }> {
  const [member] = await tx
    .select({ person: people, role: familyMembers.role })
    .from(familyMembers)
    .innerJoin(people, eq(people.id, familyMembers.personId))
    .where(and(eq(familyMembers.familyId, familyId), eq(familyMembers.personId, personId)));
  if (!member) throw notFound('This person is not in the family');
  return member;
}

async function personToAdd(tx: Tx, orgId: string, member: NewMember): Promise<PersonRow> {
  if ('personId' in member) {
    const [person] = await tx.select().from(people).where(eq(people.id, member.personId)).for('update');
    if (!person) throw notFound('Person not found');
    return person;
  }
  const [person] = await tx.insert(people).values({ orgId, ...member.newPerson }).returning();
  await emit(tx, orgId, 'person.created', { personId: person!.id, status: person!.status });
  await leadCreated(tx, person!);
  return person!;
}

/** What has to hold, and what is put away, before someone counts as a child. `person` must be locked. */
async function makeChild(tx: Tx, person: PersonRow): Promise<void> {
  if (person.userId) throw conflict(`${nameOf(person)} has an account of their own, and a child in a family has none. Add them as an adult`);
  // An invite sent earlier would give the child an account after all.
  await tx.update(people).set({ inviteCodeHash: null, inviteExpiresAt: null }).where(eq(people.id, person.id));
  // Others see a child's name and results only if a guardian turns that on.
  await tx
    .insert(trainingPreferences)
    .values({ orgId: person.orgId, personId: person.id, showOnLeaderboards: false })
    .onConflictDoUpdate({ target: [trainingPreferences.orgId, trainingPreferences.personId], set: { showOnLeaderboards: false } });
}

async function insertMember(tx: Tx, family: FamilyRow, person: PersonRow, role: FamilyRole): Promise<void> {
  if (role === 'child') await makeChild(tx, person);
  try {
    // A savepoint, so that a refusal can still be put into words.
    await tx.transaction((inner) => inner.insert(familyMembers).values({ orgId: family.orgId, familyId: family.id, personId: person.id, role }));
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const there = (await placeInFamily(tx, person.id))?.familyId === family.id;
    throw conflict(there ? `${nameOf(person)} is already in this family` : `${nameOf(person)} is in another family. Take them out of it first`);
  }
  await emit(tx, family.orgId, 'family.member_set', { familyId: family.id, personId: person.id, role });
}

/** The children of a family need someone who acts for them. */
async function assertGuardian(tx: Tx, familyId: string): Promise<void> {
  const members = await membersOf(tx, familyId);
  const child = members.find((m) => m.role === 'child');
  if (child && !members.some((m) => m.role === 'guardian')) {
    throw conflict(`${nameOf(child.person)} is a child and would be left without a guardian. Make someone else in the family a guardian first, or take the child out of it`);
  }
}

export async function createFamily(tx: Tx, orgId: string, body: z.infer<typeof api.CreateFamilyBody>): Promise<string> {
  const [family] = await tx.insert(families).values({ orgId }).returning();
  // Both in one order, so that two families made at once of the same two people take turns.
  const known = [body, body.with].flatMap((m) => ('personId' in m ? [m.personId] : []));
  await tx.select({ id: people.id }).from(people).where(inArray(people.id, known)).orderBy(asc(people.id)).for('update');
  const first = await personToAdd(tx, orgId, body);
  await insertMember(tx, family!, first, body.role);
  await insertMember(tx, family!, await personToAdd(tx, orgId, body.with), body.with.role);
  await assertGuardian(tx, family!.id);
  return family!.id;
}

export async function addMember(tx: Tx, familyId: string, member: NewMember): Promise<void> {
  const family = await lockFamily(tx, familyId);
  await insertMember(tx, family, await personToAdd(tx, family.orgId, member), member.role);
  await assertGuardian(tx, familyId);
}

/** The codes guardians showed for their children stop working. Whoever still is a guardian gets a new one by asking. */
async function endGuardiansCodes(tx: Tx, childIds: string[]): Promise<void> {
  if (!childIds.length) return;
  await tx
    .delete(checkinCredentials)
    // One that staff have revoked stays, so that the phone it was on cannot ask for another.
    .where(and(inArray(checkinCredentials.personId, childIds), eq(checkinCredentials.kind, 'qr'), isNull(checkinCredentials.revokedAt)));
}

const childrenIn = async (tx: Tx, familyId: string) => (await membersOf(tx, familyId)).filter((m) => m.role === 'child').map((m) => m.person.id);

/**
 * Change what someone is in the family. A child who becomes an adult is on their own at once: guardians no longer act
 * for them, what guardians signed no longer counts, and they can be invited to an account. Who pays stays as it is.
 */
export async function setRole(tx: Tx, familyId: string, personId: string, role: FamilyRole): Promise<void> {
  const family = await lockFamily(tx, familyId);
  const { person, role: before } = await memberIn(tx, familyId, personId);
  if (before === role) return;
  if (role === 'child') {
    if (family.payerId === personId) throw conflict(`${nameOf(person)} pays for this family. Choose someone else to pay before you make them a child`);
    const [locked] = await tx.select().from(people).where(eq(people.id, personId)).for('update');
    await makeChild(tx, locked!);
  }
  if (before === 'child') await endGuardiansCodes(tx, [personId]);
  if (before === 'guardian') await endGuardiansCodes(tx, await childrenIn(tx, familyId));
  await tx.update(familyMembers).set({ role }).where(and(eq(familyMembers.familyId, familyId), eq(familyMembers.personId, personId)));
  await assertGuardian(tx, familyId);
  await emit(tx, family.orgId, 'family.member_set', { familyId, personId, role });
}

// Who pays -----------------------------------------------------------------------

/** Others' memberships that are billed to the methods of `payerId`, locked. `next` says whether a charge is still to come. */
async function paidByPayer(tx: Tx, payerId: string, onlyFor?: string) {
  const rows = await tx
    .select({ sub: subscriptions, person: people, planName: plans.name, kind: plans.kind })
    .from(subscriptions)
    .innerJoin(paymentMethods, eq(paymentMethods.id, subscriptions.paymentMethodId))
    .innerJoin(people, eq(people.id, subscriptions.personId))
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(and(eq(paymentMethods.personId, payerId), onlyFor ? eq(subscriptions.personId, onlyFor) : ne(subscriptions.personId, payerId)))
    .orderBy(asc(subscriptions.id))
    .for('update', { of: subscriptions });
  return rows.map(({ sub, person, planName, kind }) => ({
    sub,
    person,
    planName,
    next: sub.status === 'past_due' || (sub.status === 'active' && kind === 'recurring' && !sub.cancelAtPeriodEnd),
  }));
}

/**
 * The payer's methods are no longer used for these people, or for `onlyFor` alone. What is still to be charged moves to
 * the usual method of whoever pays from now on. When there is none, that is refused: nobody loses a membership, or gets
 * one for nothing, because a family was edited.
 */
async function moveBills(tx: Tx, from: string, to: PersonRow | null, onlyFor?: string): Promise<void> {
  const billed = await paidByPayer(tx, from, onlyFor);
  const [method] = to
    ? await tx
        .select({ id: paymentMethods.id })
        .from(paymentMethods)
        .where(eq(paymentMethods.personId, to.id))
        .orderBy(desc(paymentMethods.isDefault), asc(paymentMethods.createdAt))
        .limit(1)
        .for('key share')
    : [];
  const charging = billed.filter((b) => b.next);
  if (charging.length && !method) {
    const what = charging.map((b) => `${nameOf(b.person)} (${b.planName})`).join(', ');
    throw conflict(
      to
        ? `${nameOf(to)} has no saved payment method, and these memberships have to be charged to one: ${what}. Save one first`
        : `These memberships are still charged to the payment method of whoever pays for the family: ${what}. Cancel them, or choose another payment method for them first`,
    );
  }
  const paymentMethodId = method?.id ?? null;
  if (billed.length) await tx.update(subscriptions).set({ paymentMethodId }).where(inArray(subscriptions.id, billed.map((b) => b.sub.id)));

  const forWhom = (column: typeof invoices.personId | typeof appointmentBookings.personId) => (onlyFor ? eq(column, onlyFor) : ne(column, from));
  // A fee for not coming would go to the method an appointment was booked with.
  await tx
    .update(appointmentBookings)
    .set({ paymentMethodId })
    .where(
      and(
        forWhom(appointmentBookings.personId),
        eq(appointmentBookings.awaitingPayment, false),
        inArray(appointmentBookings.paymentMethodId, tx.select({ id: paymentMethods.id }).from(paymentMethods).where(eq(paymentMethods.personId, from))),
      ),
    );
  await tx
    .update(invoices)
    .set({ payerId: to ? sql`nullif(${to.id}::uuid, ${invoices.personId})` : null })
    .where(and(eq(invoices.payerId, from), eq(invoices.status, 'open'), forWhom(invoices.personId)));
}

export async function setPayer(tx: Tx, familyId: string, payerId: string | null): Promise<void> {
  const family = await lockFamily(tx, familyId);
  if (family.payerId === payerId) return;
  const payer = payerId ? await memberIn(tx, familyId, payerId) : undefined;
  if (payer?.role === 'child') throw conflict(`${nameOf(payer.person)} is a child, and an adult has to pay`);
  if (family.payerId) await moveBills(tx, family.payerId, payer?.person ?? null);
  await tx.update(families).set({ payerId }).where(eq(families.id, familyId));
  await emit(tx, family.orgId, 'family.payer_changed', { familyId, payerId });
}

/** Take someone out of the family. The last one left is in no family either. */
export async function removeMember(tx: Tx, familyId: string, personId: string): Promise<void> {
  const family = await lockFamily(tx, familyId);
  const { role } = await memberIn(tx, familyId, personId);
  if (family.payerId === personId) await setPayer(tx, familyId, null);
  else if (family.payerId) await moveBills(tx, family.payerId, null, personId);
  if (role === 'child') await endGuardiansCodes(tx, [personId]);
  if (role === 'guardian') await endGuardiansCodes(tx, await childrenIn(tx, familyId));
  await tx.delete(familyMembers).where(and(eq(familyMembers.familyId, familyId), eq(familyMembers.personId, personId)));
  await assertGuardian(tx, familyId);
  await emit(tx, family.orgId, 'family.member_removed', { familyId, personId });

  const left = await membersOf(tx, familyId);
  if (left.length > 1) return;
  if (left[0]) await emit(tx, family.orgId, 'family.member_removed', { familyId, personId: left[0].person.id });
  await tx.delete(families).where(eq(families.id, familyId));
}
