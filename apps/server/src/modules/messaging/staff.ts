import { eq, inArray, or, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { orgMembers, people, roles, users } from '../../db/schema.js';
import type { Messenger } from './messenger.js';
import type { NotificationFacts } from './push.js';
import type { MergeData } from './render.js';

/** Staff whose role lets them do this. */
export async function staffWith(tx: Tx, permission: string): Promise<string[]> {
  const rows = await tx
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .innerJoin(roles, eq(roles.id, orgMembers.roleId))
    .where(or(eq(roles.isOwner, true), sql`${permission} = any(${roles.permissions})`));
  return rows.map((r) => r.userId);
}

/** Write to staff at the address they sign in with, once per colleague and fact. Say which person it is about, if it is. */
export async function writeToStaff(
  messenger: Messenger, tx: Tx, orgId: string, userIds: Iterable<string>, template: string, fact: string, data: MergeData,
  { aboutPersonId, push }: { aboutPersonId?: string; push?: NotificationFacts } = {},
): Promise<void> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  if (aboutPersonId) {
    // Locked until this is written. Whoever deletes their account at the same time either finds it, or is seen here to be gone.
    const [person] = await tx.select({ deletedAt: people.deletedAt }).from(people).where(eq(people.id, aboutPersonId)).for('key share');
    if (!person || person.deletedAt) return;
  }
  const staff = await tx
    .select({ id: users.id, email: users.email, name: users.name })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(inArray(orgMembers.userId, ids));
  for (const s of staff) {
    await messenger.enqueue(tx, orgId, { template: { key: template }, to: { address: s.email, name: s.name, userId: s.id }, key: `${template}:${fact}:${s.id}`, data, ...(aboutPersonId ? { aboutPersonId } : {}), ...(push ? { push } : {}) });
  }
}
