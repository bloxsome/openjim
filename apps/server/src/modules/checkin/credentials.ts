import { isGenuine, MAX_AGE_STEPS, MAX_AHEAD_STEPS, readMemberCode, stepAt } from '@openjim/checkin-code';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { and, asc, eq, gt, isNotNull, isNull, lt, ne, or } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { checkinCredentials } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, HttpError, notFound } from '../../lib/errors.js';

export type CredentialRow = typeof checkinCredentials.$inferSelect;

/** Shorter ones are too easy to type by guesswork at an unattended kiosk. */
const MIN_VALUE_LENGTH = 6;

const refusals = {
  unknown: () => new HttpError(403, 'code_unknown', 'This code does not belong to anyone at this gym'),
  revoked: () => new HttpError(403, 'code_revoked', 'This code no longer works. In the app, sign out and in again for a new one'),
  expired: () =>
    new HttpError(403, 'code_expired', 'This code has expired. Show the one on the screen now; if that fails too, connect the phone to the internet once'),
  used: () => new HttpError(403, 'code_used', 'This code has been used already. A new one appears within 30 seconds'),
};

export const toCredential = (c: CredentialRow) => ({
  id: c.id,
  kind: c.kind,
  label: c.label,
  createdAt: c.createdAt.toISOString(),
  lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
  status: c.revokedAt ? ('revoked' as const) : ('active' as const),
});

/**
 * What is stored of a card or tag. Card numbers and NFC ids are short enough to
 * be found from the hash by trying them all, so this only keeps them out of
 * plain sight; that they are not secret on the card either is inherent to them.
 * Readers disagree on case and separators (04:A2:…, 04a2…), so neither counts.
 */
function hashValue(orgId: string, value: string): string | undefined {
  const normal = value.toUpperCase().replace(/[\s:-]/g, '');
  return normal.length < MIN_VALUE_LENGTH ? undefined : createHash('sha256').update(`${orgId}:${normal}`).digest('hex');
}

/** The credential from which this sign-in computes the codes of a person. Asking again gives the same one. */
export async function deviceCredential(
  tx: Tx,
  owner: { orgId: string; personId: string; sessionId: string; sessionExpiresAt: Date },
): Promise<{ id: string; secret: string }> {
  const { orgId, personId, sessionId } = owner;
  // A stolen phone must not simply ask for another code, or for that of a child.
  const [refused] = await tx.select({ id: checkinCredentials.id }).from(checkinCredentials).where(and(eq(checkinCredentials.sessionId, sessionId), isNotNull(checkinCredentials.revokedAt))).limit(1);
  if (refused) throw refusals.revoked();
  const [created] = await tx
    .insert(checkinCredentials)
    .values({ orgId, personId, sessionId, kind: 'qr', secret: randomBytes(32).toString('hex'), expiresAt: owner.sessionExpiresAt })
    .onConflictDoNothing()
    .returning();
  if (created) {
    await emit(tx, orgId, 'checkin_credential.added', { credentialId: created.id, personId, kind: 'qr' });
    return { id: created.id, secret: created.secret! };
  }
  const [existing] = await tx
    .select()
    .from(checkinCredentials)
    .where(and(eq(checkinCredentials.sessionId, sessionId), eq(checkinCredentials.personId, personId)));
  if (!existing) throw refusals.revoked();
  return { id: existing.id, secret: existing.secret! };
}

/** Everything staff could want to revoke, and what they have revoked. Sign-ins that are over are left out. */
export const listCredentials = (tx: Tx, personId: string, now: Date): Promise<CredentialRow[]> =>
  tx
    .select()
    .from(checkinCredentials)
    .where(and(eq(checkinCredentials.personId, personId), or(ne(checkinCredentials.kind, 'qr'), gt(checkinCredentials.expiresAt, now))))
    .orderBy(asc(checkinCredentials.createdAt), asc(checkinCredentials.id));

export async function addCredential(
  tx: Tx,
  owner: { orgId: string; personId: string; userId: string },
  input: { kind: 'card_code' | 'nfc'; value?: string | undefined; label?: string | undefined },
): Promise<{ row: CredentialRow; generated: string | null }> {
  if (!input.value && input.kind === 'nfc') throw badRequest('Hold the tag to the reader, or type its number');
  const generated = input.value ? null : String(randomInt(10 ** 10)).padStart(10, '0');
  const value = input.value || generated!;
  // Such a code would never be looked up as a card.
  const valueHash = readMemberCode(value) ? undefined : hashValue(owner.orgId, value);
  if (!valueHash) throw badRequest(`This cannot be used as a card or tag number. It needs at least ${MIN_VALUE_LENGTH} letters or digits`);
  const [row] = await tx
    .insert(checkinCredentials)
    .values({ orgId: owner.orgId, personId: owner.personId, kind: input.kind, label: input.label || null, valueHash, createdByUserId: owner.userId })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new HttpError(409, 'credential_taken', 'Someone at this gym already has this card or tag. Revoke it on their page first');
  await emit(tx, owner.orgId, 'checkin_credential.added', { credentialId: row.id, personId: row.personId, kind: row.kind });
  return { row, generated };
}

export async function revokeCredential(tx: Tx, orgId: string, credentialId: string, now: Date): Promise<CredentialRow> {
  const [revoked] = await tx
    .update(checkinCredentials)
    .set({ revokedAt: now })
    .where(and(eq(checkinCredentials.id, credentialId), isNull(checkinCredentials.revokedAt)))
    .returning();
  if (revoked) {
    await emit(tx, orgId, 'checkin_credential.revoked', { credentialId, personId: revoked.personId, kind: revoked.kind });
    return revoked;
  }
  const [already] = await tx.select().from(checkinCredentials).where(eq(checkinCredentials.id, credentialId));
  if (!already) throw notFound('Card or tag not found');
  return already;
}

/**
 * Whose code this is, for whatever a camera, a scanner or a tag reader yields:
 * readers hand over text, and which kind of credential it is shows here. Every
 * new kind of reader therefore only has to produce the text.
 *
 * A member code is used up by this. The conditions are part of the update, so
 * of two readers given the same code at once only one gets an answer.
 */
export async function identify(tx: Tx, orgId: string, scanned: string, now: Date): Promise<string> {
  const read = readMemberCode(scanned);
  if (read) {
    const [found] = await tx.select().from(checkinCredentials).where(eq(checkinCredentials.id, read.credentialId));
    if (!found?.secret || !isGenuine(read, { id: found.id, secret: found.secret })) throw refusals.unknown();
    if (found.revokedAt || found.expiresAt! <= now) throw refusals.revoked();
    const current = stepAt(now.getTime());
    if (read.step < current - MAX_AGE_STEPS || read.step > current + MAX_AHEAD_STEPS) throw refusals.expired();
    const [used] = await tx
      .update(checkinCredentials)
      .set({ lastStep: read.step, lastUsedAt: now })
      .where(
        and(
          eq(checkinCredentials.id, found.id),
          isNull(checkinCredentials.revokedAt),
          or(isNull(checkinCredentials.lastStep), lt(checkinCredentials.lastStep, read.step)),
        ),
      )
      .returning({ personId: checkinCredentials.personId });
    if (!used) throw refusals.used();
    return used.personId;
  }

  const valueHash = hashValue(orgId, scanned);
  if (!valueHash) throw refusals.unknown();
  const [card] = await tx
    .update(checkinCredentials)
    .set({ lastUsedAt: now })
    .where(and(eq(checkinCredentials.valueHash, valueHash), isNull(checkinCredentials.revokedAt)))
    .returning({ personId: checkinCredentials.personId });
  if (card) return card.personId;
  const [revoked] = await tx.select({ id: checkinCredentials.id }).from(checkinCredentials).where(eq(checkinCredentials.valueHash, valueHash)).limit(1);
  throw revoked ? new HttpError(403, 'code_revoked', 'This card or tag no longer works. Ask at the front desk') : refusals.unknown();
}
