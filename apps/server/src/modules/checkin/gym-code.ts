import { toBase32 } from '@openjim/checkin-code';
import { createHmac, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Config } from '../../config.js';
import type { Tx } from '../../db/client.js';
import { locationCheckinSecrets } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { HttpError } from '../../lib/errors.js';
import type { CheckinSettings } from './settings.js';

/**
 * Codes shown at a location, which members enter or scan to prove that they are
 * there. Both kinds come from one secret per location, so a code from one gym or
 * location means nothing at another, and replacing the secret ends them all.
 *
 * - The poster's code never changes by itself. A photo of the poster works from
 *   anywhere until staff replace the code: it keeps honest people honest.
 * - A kiosk's code changes every minute and is accepted for up to three. Sending
 *   it to someone at home in that time works; keeping it does not. It is six
 *   digits, which cannot be found by trying because members are signed in and
 *   limited to a few tries a minute.
 *
 * The secret stays on the server. A kiosk is told the current code only.
 */
const KIOSK_CODE_SECONDS = 60;
const KIOSK_CODES_ACCEPTED = 3;

const mac = (secret: string, what: string) => createHmac('sha256', Buffer.from(secret, 'hex')).update(what).digest();
const posterCode = (secret: string) => toBase32(mac(secret, 'poster')).slice(0, 10);
const kioskCode = (secret: string, step: number) => String(mac(secret, `kiosk ${step}`).readUInt32BE() % 1_000_000).padStart(6, '0');
const stepAt = (now: Date) => Math.floor(now.getTime() / 1000 / KIOSK_CODE_SECONDS);
const newSecret = () => randomBytes(32).toString('hex');

/** Codes are read aloud and typed: spaces and case do not matter, and the letters left out of the alphabet are taken for the digits they look like. */
export const typedCode = (text: string) => text.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

async function secretOf(tx: Tx, orgId: string, locationId: string): Promise<string> {
  await tx.insert(locationCheckinSecrets).values({ orgId, locationId, secret: newSecret() }).onConflictDoNothing();
  const [row] = await tx.select().from(locationCheckinSecrets).where(eq(locationCheckinSecrets.locationId, locationId));
  return row!.secret;
}

export const currentPosterCode = async (tx: Tx, orgId: string, locationId: string) => posterCode(await secretOf(tx, orgId, locationId));

export const currentKioskCode = async (tx: Tx, orgId: string, locationId: string, now: Date) => kioskCode(await secretOf(tx, orgId, locationId), stepAt(now));

export const gymCodeView = (config: Pick<Config, 'publicWebUrl'>, code: string) => ({ code, url: `${config.publicWebUrl}/check-in#${code}` });

export async function replaceGymCodes(tx: Tx, orgId: string, locationId: string): Promise<string> {
  const secret = newSecret();
  await tx
    .insert(locationCheckinSecrets)
    .values({ orgId, locationId, secret })
    .onConflictDoUpdate({ target: locationCheckinSecrets.locationId, set: { secret } });
  await emit(tx, orgId, 'location.gym_code_replaced', { locationId });
  return posterCode(secret);
}

/** Refuses a member's own check-in at a location unless the gym's settings, and the code they give, allow it. */
export async function assertAppCheckin(
  tx: Tx,
  { appCheckin }: CheckinSettings,
  at: { orgId: string; locationId: string; code: string | undefined; now: Date },
): Promise<void> {
  if (appCheckin === 'anywhere') return;
  if (appCheckin === 'off') throw new HttpError(403, 'app_checkin_off', 'This gym does not take check-ins from the app. Check in at the kiosk or the front desk');
  if (!at.code) throw new HttpError(403, 'gym_code_required', 'Enter the check-in code shown at the gym');
  const secret = await secretOf(tx, at.orgId, at.locationId);
  const given = typedCode(at.code);
  if (appCheckin === 'gym_code' && given === posterCode(secret)) return;
  const step = stepAt(at.now);
  for (let age = 0; age < KIOSK_CODES_ACCEPTED; age++) if (given === kioskCode(secret, step - age)) return;
  throw new HttpError(
    403,
    'gym_code_wrong',
    appCheckin === 'kiosk_code'
      ? 'That is not the code on the kiosk right now. It changes every minute: enter the one you see there'
      : 'That is not the check-in code of the location this class is at',
  );
}
