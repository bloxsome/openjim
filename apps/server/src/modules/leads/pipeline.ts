import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { people, personActivities } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';

/** Where a lead stands. Every change of it goes through here, so that each leaves an event and a line on the timeline. */

export type PersonRow = typeof people.$inferSelect;
type Stage = PersonRow['leadStage'];

/** Someone has been added as a lead. */
export const leadCreated = async (tx: Tx, person: PersonRow): Promise<void> => {
  if (person.status === 'lead') await emit(tx, person.orgId, 'lead.created', { personId: person.id, source: person.leadSource });
};

/** A lead has become a member. The caller has changed the status. */
export async function leadConverted(tx: Tx, orgId: string, personId: string, byUserId: string | null = null): Promise<void> {
  await tx.update(people).set({ leadConvertedAt: sql`now()`, leadLostReason: null, followUpOn: null }).where(eq(people.id, personId));
  await tx.insert(personActivities).values({ orgId, personId, kind: 'converted', byUserId });
  await emit(tx, orgId, 'lead.converted', { personId });
}

/** Staff may have changed a person's status. */
export async function statusChanged(tx: Tx, before: PersonRow, after: PersonRow, byUserId: string): Promise<void> {
  if (before.status === after.status) return;
  if (before.status === 'lead' && after.status === 'active') await leadConverted(tx, after.orgId, after.id, byUserId);
  if (after.status === 'lead') {
    await tx.update(people).set({ leadStage: 'new', leadLostReason: null }).where(eq(people.id, after.id));
    await leadCreated(tx, after);
  }
}

/** Move a lead along. `person` must be locked. Someone who is not a lead stays as they are. */
export async function setStage(tx: Tx, person: PersonRow, to: Stage, opts: { byUserId?: string | null; reason?: string | null } = {}): Promise<void> {
  const { byUserId = null, reason = null } = opts;
  if (person.status !== 'lead' || (person.leadStage === to && person.leadLostReason === reason)) return;
  await tx
    .update(people)
    // Nobody follows up on a lost lead.
    .set({ leadStage: to, leadLostReason: reason, ...(to === 'lost' ? { followUpOn: null } : {}) })
    .where(eq(people.id, person.id));
  const { orgId, id: personId, leadStage: from } = person;
  await tx.insert(personActivities).values({ orgId, personId, kind: 'stage', data: { from, to, reason }, byUserId });
  if (from !== to) await emit(tx, orgId, 'lead.stage_changed', { personId, from, to });
}

/** Staff have called or written to someone; a new lead is not new any more. */
export async function leadContacted(tx: Tx, personId: string, byUserId: string): Promise<void> {
  // The weaker lock, as callers hold the person against being deleted: two at once would otherwise wait for each other.
  const [person] = await tx
    .select()
    .from(people)
    .where(and(eq(people.id, personId), eq(people.status, 'lead'), eq(people.leadStage, 'new')))
    .for('no key update');
  if (person) await setStage(tx, person, 'contacted', { byUserId });
}
