import { toBase32 } from '@openjim/checkin-code';
import { randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../../config.js';
import type { Database, Tx } from '../../db/client.js';
import { kiosks, kioskVisits, people } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { hashToken, newSessionToken } from '../../lib/crypto.js';
import { forbidden, HttpError, notFound } from '../../lib/errors.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { typedCode } from './gym-code.js';

export type KioskRow = typeof kiosks.$inferSelect;

export const KIOSK_COOKIE = 'oj_kiosk';
const PAIRING_MINUTES = 15;
const VISIT_MINUTES = 2;
/** The longest browsers keep a cookie. It is set again whenever the kiosk page asks how things are. */
const COOKIE_DAYS = 400;

export const toKiosk = (k: KioskRow) => ({
  id: k.id,
  locationId: k.locationId,
  name: k.name,
  status: k.revokedAt ? ('revoked' as const) : k.tokenHash ? ('paired' as const) : ('waiting' as const),
  createdAt: k.createdAt.toISOString(),
  lastSeenAt: k.lastSeenAt?.toISOString() ?? null,
});

// Managing --------------------------------------------------------------------

/** 40 random bits that work once, for a quarter of an hour, on an endpoint limited per address. */
function newPairingCode(now: Date) {
  const code = toBase32(randomBytes(5));
  const pairingExpiresAt = new Date(now.getTime() + PAIRING_MINUTES * 60_000);
  return {
    shown: { pairingCode: `${code.slice(0, 4)}-${code.slice(4)}`, pairingExpiresAt: pairingExpiresAt.toISOString() },
    stored: { pairingCodeHash: hashToken(code), pairingExpiresAt },
  };
}

export async function createKiosk(tx: Tx, orgId: string, input: { name: string; locationId: string }, now: Date) {
  const { shown, stored } = newPairingCode(now);
  const [row] = await tx.insert(kiosks).values({ orgId, ...input, ...stored }).returning();
  await emit(tx, orgId, 'kiosk.created', { kioskId: row!.id, locationId: row!.locationId, name: row!.name });
  return { ...toKiosk(row!), ...shown };
}

/** For a tablet that was replaced or reset. The one paired before keeps working until the new code is used. */
export async function renewPairingCode(tx: Tx, kioskId: string, now: Date) {
  const { shown, stored } = newPairingCode(now);
  const [row] = await tx
    .update(kiosks)
    .set(stored)
    .where(and(eq(kiosks.id, kioskId), isNull(kiosks.revokedAt)))
    .returning();
  if (!row) throw notFound('Kiosk not found, or its access was removed');
  return { ...toKiosk(row), ...shown };
}

export async function renameKiosk(tx: Tx, orgId: string, kioskId: string, name: string): Promise<KioskRow> {
  const [row] = await tx.update(kiosks).set({ name }).where(eq(kiosks.id, kioskId)).returning();
  if (!row) throw notFound('Kiosk not found');
  await emit(tx, orgId, 'kiosk.updated', { kioskId, locationId: row.locationId, name });
  return row;
}

export async function revokeKiosk(tx: Tx, orgId: string, kioskId: string, now: Date): Promise<KioskRow> {
  const [revoked] = await tx
    .update(kiosks)
    .set({ revokedAt: now, tokenHash: null, pairingCodeHash: null, pairingExpiresAt: null })
    .where(and(eq(kiosks.id, kioskId), isNull(kiosks.revokedAt)))
    .returning();
  if (revoked) {
    await emit(tx, orgId, 'kiosk.revoked', { kioskId, locationId: revoked.locationId });
    return revoked;
  }
  const [already] = await tx.select().from(kiosks).where(eq(kiosks.id, kioskId));
  if (!already) throw notFound('Kiosk not found');
  return already;
}

// The device ------------------------------------------------------------------

export function createKioskAuth(db: Database, config: Config) {
  function setCookie(reply: FastifyReply, token: string) {
    reply.setCookie(KIOSK_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: config.env === 'production',
      // Never sent to, and therefore never of use at, any other endpoint.
      path: '/v1/kiosk',
      maxAge: COOKIE_DAYS * 86_400,
    });
  }

  /** Swap a pairing code for the device's own token, which replaces the token of a tablet paired before. */
  async function pair(typed: string, reply: FastifyReply): Promise<KioskRow> {
    const { token, tokenHash } = newSessionToken();
    const now = new Date();
    const kiosk = await db.system.transaction(async (tx) => {
      const [paired] = await tx
        .update(kiosks)
        .set({ tokenHash, pairingCodeHash: null, pairingExpiresAt: null, lastSeenAt: now })
        .where(and(eq(kiosks.pairingCodeHash, hashToken(typedCode(typed))), gt(kiosks.pairingExpiresAt, now), isNull(kiosks.revokedAt)))
        .returning();
      if (paired) await emit(tx, paired.orgId, 'kiosk.paired', { kioskId: paired.id, locationId: paired.locationId });
      return paired;
    });
    if (!kiosk) throw new HttpError(404, 'pairing_code_wrong', 'This code is wrong or has expired. Make a new one in Settings, under Kiosks');
    setCookie(reply, token);
    return kiosk;
  }

  /** The kiosk making this request, or 401. A kiosk's token opens nothing but the routes that ask for it here. */
  async function authenticate(req: FastifyRequest, reply: FastifyReply): Promise<KioskRow> {
    const token = req.cookies[KIOSK_COOKIE];
    const origin = req.headers.origin;
    if (req.method !== 'GET' && !(origin && config.webOrigins.includes(origin))) throw forbidden('Cross-site request blocked');
    const [kiosk] = token
      ? await db.system.select().from(kiosks).where(and(eq(kiosks.tokenHash, hashToken(token)), isNull(kiosks.revokedAt)))
      : [];
    if (!kiosk) throw new HttpError(401, 'kiosk_not_paired', 'This device is not paired with a gym');
    if (req.method === 'GET') setCookie(reply, token!);
    await db.system
      .update(kiosks)
      .set({ lastSeenAt: sql`now()` })
      .where(and(eq(kiosks.id, kiosk.id), or(isNull(kiosks.lastSeenAt), lt(kiosks.lastSeenAt, sql`now() - interval '1 minute'`))));
    return kiosk;
  }

  return { pair, authenticate };
}

// Visits ----------------------------------------------------------------------

type VisitRow = typeof kioskVisits.$inferSelect;

/** The visit an earlier attempt at the same request opened, or a new one for whoever `find` identifies. */
export async function openVisit(tx: Tx, kiosk: KioskRow, request: { requestId: string }, now: Date, find: () => Promise<string>): Promise<VisitRow> {
  const { requestId, ...asked } = request;
  const hash = requestHash(asked);
  // One request of a kiosk at a time, so that a repeat sent while the first is still running waits for its answer.
  await tx.select({ id: kiosks.id }).from(kiosks).where(eq(kiosks.id, kiosk.id)).for('no key update');
  const [repeated] = await tx.select().from(kioskVisits).where(and(eq(kioskVisits.kioskId, kiosk.id), eq(kioskVisits.requestId, requestId)));
  if (repeated) {
    assertSameRequest(repeated, hash);
    return repeated;
  }
  await tx.delete(kioskVisits).where(and(eq(kioskVisits.kioskId, kiosk.id), lt(kioskVisits.expiresAt, now)));
  const [row] = await tx
    .insert(kioskVisits)
    .values({
      orgId: kiosk.orgId,
      kioskId: kiosk.id,
      personId: await find(),
      requestId,
      requestHash: hash,
      expiresAt: new Date(now.getTime() + VISIT_MINUTES * 60_000),
    })
    .returning();
  return row!;
}

export async function liveVisit(tx: Tx, kiosk: KioskRow, visitId: string, now: Date): Promise<VisitRow> {
  const [visit] = await tx
    .select()
    .from(kioskVisits)
    .where(and(eq(kioskVisits.id, visitId), eq(kioskVisits.kioskId, kiosk.id), gt(kioskVisits.expiresAt, now)));
  if (!visit) throw new HttpError(409, 'visit_expired', 'That took too long. Scan again');
  return visit;
}

const plain = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Find someone who cannot scan. They must know a whole name and the last four
 * digits of its phone number; nothing is ever suggested or listed, and a right
 * name with wrong digits gets the same answer as a name nobody has. With the
 * limit of ten tries a minute per kiosk, going through all digits for one known
 * name takes most of a day at the tablet, and yields a first name.
 */
export async function findByNameAndPhone(tx: Tx, name: string, phoneDigits: string): Promise<string> {
  // A child is found with the number of a guardian. The last digits are compared first, as they rule out nearly everyone.
  const known = sql`exists (
    select 1 from people o
    where (o.id = ${people.id} or o.id in (
      select g.person_id from family_members c join family_members g on g.org_id = c.org_id and g.family_id = c.family_id and g.role = 'guardian'
      where c.person_id = ${people.id} and c.role = 'child'))
    and right(regexp_replace(o.phone, '\\D', '', 'g'), 4) = ${phoneDigits} and length(regexp_replace(o.phone, '\\D', '', 'g')) >= 7)`;
  const candidates = await tx
    .select({ id: people.id, firstName: people.firstName, lastName: people.lastName })
    .from(people)
    .where(known);
  const wanted = plain(name);
  const full = candidates.filter((p) => [`${p.firstName} ${p.lastName}`, `${p.lastName} ${p.firstName}`].some((n) => plain(n) === wanted));
  const found = full.length > 0 ? full : candidates.filter((p) => [p.firstName, p.lastName].some((n) => plain(n) === wanted));
  if (found.length === 1) return found[0]!.id;
  if (full.length > 1) throw new HttpError(409, 'name_ambiguous', 'Please check in at the front desk');
  // A family often shares a last name and a phone number.
  if (found.length > 1) throw new HttpError(409, 'name_ambiguous', 'Enter both your first and last name');
  throw new HttpError(404, 'person_not_found', 'No match. Check the name and the phone number the gym has for you, or ask at the front desk');
}
