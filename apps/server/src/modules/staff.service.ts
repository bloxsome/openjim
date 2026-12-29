import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { coachProfiles, leadSettings, orgMembers, people, roles, staffInvites } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { conflict } from '../lib/errors.js';

/** Leaving the staff, whether a colleague takes someone off it or they delete their account. */

/**
 * Withdraw the open invites of these people that they could not send any more. Whoever sends an invite is shown its
 * link, so it would let them back in with another address.
 */
export async function withdrawInvites(tx: Tx, senders: SQL): Promise<void> {
  await tx.delete(staffInvites).where(
    and(
      isNull(staffInvites.acceptedAt),
      sql`${staffInvites.invitedBy} in (${senders})`,
      sql`not exists (
        select 1 from org_members m join roles sender on sender.id = m.role_id join roles given on given.id = ${staffInvites.roleId}
        where m.user_id = ${staffInvites.invitedBy}
          and (sender.is_owner or ('member.manage' = any (sender.permissions) and not given.is_owner and given.permissions <@ sender.permissions)))`,
    ),
  );
}

/** Refuses when the gym has one owner. All their rows are locked so that two who leave at once cannot both pass the check. */
export async function assertAnotherOwner(tx: Tx): Promise<void> {
  const owners = await tx
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .innerJoin(roles, and(eq(roles.id, orgMembers.roleId), eq(roles.isOwner, true)))
    .orderBy(orgMembers.userId)
    .for('update', { of: orgMembers });
  if (owners.length <= 1) throw conflict('An organization must keep at least one owner');
}

/** End someone's access. What they did stays. The caller has made sure that an owner is left. */
export async function takeOffStaff(tx: Tx, orgId: string, userId: string): Promise<void> {
  await tx.delete(orgMembers).where(eq(orgMembers.userId, userId));
  await withdrawInvites(tx, sql`${userId}::uuid`);
  const [coach] = await tx.update(coachProfiles).set({ active: false }).where(and(eq(coachProfiles.userId, userId), eq(coachProfiles.active, true))).returning();
  if (coach) await emit(tx, orgId, 'coach.updated', { userId, active: false });
  await tx.update(people).set({ leadOwnerUserId: null }).where(eq(people.leadOwnerUserId, userId));
  await tx.update(leadSettings).set({ notifyUserIds: sql`array_remove(${leadSettings.notifyUserIds}, ${userId}::uuid)` });
  await emit(tx, orgId, 'member.removed', { userId });
}
