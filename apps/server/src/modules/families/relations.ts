import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.js';
import { families, familyMembers, paymentMethods, people } from '../../db/schema.js';
import { forbidden, HttpError } from '../../lib/errors.js';

/** Who may do what for whom. Everything that lets one person act or pay for another asks here. */

export type FamilyRole = (typeof familyMembers.$inferSelect)['role'];

export const nameOf = (p: { firstName: string; lastName: string }): string => `${p.firstName} ${p.lastName}`.trim();

/** Whether a person is a guardian of a child: both in one family, with those roles in it. */
export async function isGuardianOf(tx: Tx | Db, orgId: string, guardianId: string, childId: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    select 1 from family_members g join family_members c on c.org_id = g.org_id and c.family_id = g.family_id
    where g.org_id = ${orgId} and g.person_id = ${guardianId} and g.role = 'guardian' and c.person_id = ${childId} and c.role = 'child'`);
  return rows.length > 0;
}

/**
 * The guardians of someone who is a child in a family, the one who pays first; empty for everybody else. They act
 * for the child, and what the gym has to say to it goes to them.
 */
export async function guardiansOf(tx: Tx | Db, orgId: string, personId: string): Promise<Array<typeof people.$inferSelect>> {
  const rows = await tx
    .select({ person: people })
    .from(familyMembers)
    .innerJoin(families, eq(families.id, familyMembers.familyId))
    .innerJoin(people, eq(people.id, familyMembers.personId))
    .where(
      and(
        eq(familyMembers.orgId, orgId),
        eq(familyMembers.role, 'guardian'),
        sql`${familyMembers.familyId} = (select c.family_id from family_members c where c.org_id = ${orgId} and c.person_id = ${personId} and c.role = 'child')`,
      ),
    )
    .orderBy(sql`(${families.payerId} is not distinct from ${people.id}) desc`, asc(familyMembers.createdAt), asc(people.id));
  return rows.map((r) => r.person);
}

/** Someone's place in their family, if they are in one. With `lock`, neither it nor the payer can change until the transaction ends. */
export async function placeInFamily(tx: Tx, personId: string, lock = false) {
  const read = async () =>
    (
      await tx
        .select({ familyId: families.id, role: familyMembers.role, payerId: families.payerId })
        .from(familyMembers)
        .innerJoin(families, eq(families.id, familyMembers.familyId))
        .where(eq(familyMembers.personId, personId))
    )[0];
  let place = await read();
  if (!lock) return place;
  // Only the family is locked, as every change locks it before anything else. Their place is read again under the
  // lock, since waiting for it can mean that they were taken out, or have gone to another family.
  for (;;) {
    if (!place) return undefined;
    const { familyId } = place;
    await tx.select({ id: families.id }).from(families).where(eq(families.id, familyId)).for('share');
    place = await read();
    if (place?.familyId === familyId) return place;
  }
}

/** Whoever pays for the families of these people, by the person paid for. Those who pay for themselves are not in it. */
export async function payersOf(tx: Tx, personIds: string[]): Promise<Map<string, typeof people.$inferSelect>> {
  if (!personIds.length) return new Map();
  const rows = await tx
    .select({ personId: familyMembers.personId, payer: people })
    .from(familyMembers)
    .innerJoin(families, eq(families.id, familyMembers.familyId))
    .innerJoin(people, eq(people.id, families.payerId))
    .where(and(inArray(familyMembers.personId, personIds), ne(familyMembers.personId, people.id)));
  return new Map(rows.map((r) => [r.personId, r.payer]));
}

/** Who is asked for what a child owes. Everyone else owes for themselves, whoever's method they use. */
export async function payerOfChild(tx: Tx, personId: string): Promise<string | null> {
  const place = await placeInFamily(tx, personId);
  return place?.role === 'child' ? place.payerId : null;
}

/**
 * The stored method, if this person can be charged to it: one of their own, or of whoever pays for their family.
 * A member can only choose among their own, so `chosenBy` is who they are; staff can choose any of these.
 */
export async function usableMethod(tx: Tx, personId: string, paymentMethodId: string, chosenBy?: string): Promise<string | undefined> {
  const payerId = (await placeInFamily(tx, personId, true))?.payerId;
  // Locked, so that one being removed at this moment counts as gone.
  const [method] = await tx
    .select({ id: paymentMethods.id, ownerId: paymentMethods.personId })
    .from(paymentMethods)
    .where(eq(paymentMethods.id, paymentMethodId))
    .for('key share');
  if (!method || (chosenBy && method.ownerId !== chosenBy)) return undefined;
  if (method.ownerId === personId || method.ownerId === payerId) return method.id;
  if (chosenBy) throw forbidden('You are not the one who pays for your family here. Ask the gym to change who does');
  return undefined;
}

/** Refuses whoever is no longer this child's guardian, and keeps them from losing that before the transaction ends. */
export async function assertStillGuardian(tx: Tx, orgId: string, guardianId: string, childId: string): Promise<void> {
  await placeInFamily(tx, childId, true);
  if (!(await isGuardianOf(tx, orgId, guardianId, childId))) throw new HttpError(404, 'not_found', 'Person not found');
}

/** A condition on `signatures`: what a guardian signed for a child stops counting once the person is no longer a child in a family. */
export const stillCounts = sql`(not signatures.by_guardian or exists (
  select 1 from family_members m where m.org_id = signatures.org_id and m.person_id = signatures.person_id and m.role = 'child'))`;

/** A condition on `people`: they are a child in a family. */
export const isChild = sql<boolean>`exists (select 1 from family_members c where c.org_id = people.org_id and c.person_id = people.id and c.role = 'child')`;
