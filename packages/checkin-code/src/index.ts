import { hmacSha256 } from './sha256.js';

/**
 * The rotating code a member shows at the door. The app makes it, the server
 * checks it, and both use this file.
 *
 * Construction. When the app first opens its check-in screen it asks the server
 * for a credential: a random id and a random 256-bit secret, tied to that
 * sign-in on that device. From then on it needs no connection. Every 30 seconds
 * it shows
 *
 *   OJ1 + base32( credential id (16 bytes) | time step (4) | HMAC-SHA256(secret, label | id | step), first 10 bytes )
 *
 * The time step is written out rather than guessed by the server, so a code that
 * is merely old can be told from one that is wrong. The server accepts a step
 * from MAX_AGE_STEPS ago up to MAX_AHEAD_STEPS ahead, and per credential only
 * steps later than the last one it accepted: every code works once.
 *
 * The phone's clock need not be right. The app keeps the difference between its
 * clock and the server's from their last contact and counts in server time; the
 * accepted window only has to cover drift since then, and the time it takes to
 * hold up a phone.
 *
 * What an attacker can do:
 * - With a photo or screenshot of a code: use it once, within MAX_CODE_AGE_SECONDS
 *   and before its owner does. The only effect is that the owner is checked in.
 *   Nothing in the code says who that is, and later codes cannot be derived from it.
 * - With an unlocked stolen phone: show valid codes, as its owner could, until the
 *   credential is revoked. Staff can do that on the person's page; signing out or
 *   resetting the password ends the sign-in and the credential with it. A revoked
 *   device gets a new credential only by signing in again.
 * - With a kiosk, or its token: read what is scanned there, and check in the people
 *   who scan. It sees codes, never secrets, so it cannot make codes, and a code it
 *   has passed on is spent.
 * - With a copy of the database: make codes. Secrets are stored as they are, since
 *   the server must compute with them; whoever holds the database already has more
 *   than a code would give them.
 */
export const STEP_SECONDS = 30;
export const MAX_AGE_STEPS = 2;
export const MAX_AHEAD_STEPS = 1;
/** How long after it first appears a code can still be used. */
export const MAX_CODE_AGE_SECONDS = (MAX_AGE_STEPS + 1) * STEP_SECONDS;

const PREFIX = 'OJ1';
const LABEL = 'openjim member code 1';
const MAC_BYTES = 10;
const BODY_BYTES = 16 + 4 + MAC_BYTES;

// Digits and capitals only: the compact mode of QR codes, and safe through a scanner that types on a keyboard.
// I, L, O and U are left out, so what is read aloud or typed by hand is not mistaken for 1 and 0.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function toBase32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

function fromBase32(text: string): Uint8Array | undefined {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return undefined;
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
    }
    value &= (1 << bits) - 1;
  }
  return Uint8Array.from(out);
}

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export const stepAt = (ms: number) => Math.floor(ms / 1000 / STEP_SECONDS);

export interface MemberCredential {
  /** A UUID. */
  id: string;
  /** 32 bytes, hex. */
  secret: string;
}

/** Id and step as they stand in the code, followed by the bytes that prove them. */
function codeBody({ id, secret }: MemberCredential, step: number): Uint8Array {
  const claim = new Uint8Array(20);
  claim.set(fromHex(id.replaceAll('-', '')));
  new DataView(claim.buffer).setUint32(16, step);
  const signed = new Uint8Array(LABEL.length + claim.length);
  signed.set(Array.from(LABEL, (c) => c.charCodeAt(0)));
  signed.set(claim, LABEL.length);
  const body = new Uint8Array(BODY_BYTES);
  body.set(claim);
  body.set(hmacSha256(fromHex(secret), signed).subarray(0, MAC_BYTES), claim.length);
  return body;
}

/** The code for the time step that contains `ms`, in the server's time. */
export const memberCode = (credential: MemberCredential, ms: number): string => PREFIX + toBase32(codeBody(credential, stepAt(ms)));

/** What a scanned text claims, or undefined if it is not a member code at all. Nothing is proven until `isGenuine`. */
export function readMemberCode(scanned: string): { credentialId: string; step: number; code: string } | undefined {
  // A scanner behind a keyboard with caps lock on types lower case.
  const code = scanned.trim().toUpperCase();
  if (!code.startsWith(PREFIX) || code.length !== PREFIX.length + (BODY_BYTES * 8) / 5) return undefined;
  const body = fromBase32(code.slice(PREFIX.length));
  if (!body) return undefined;
  const hex = toHex(body.subarray(0, 16));
  return {
    credentialId: [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-'),
    step: new DataView(body.buffer).getUint32(16),
    code,
  };
}

export function isGenuine(read: { step: number; code: string }, credential: MemberCredential): boolean {
  const expected = PREFIX + toBase32(codeBody(credential, read.step));
  // Compared in full whatever differs, so that the time taken says nothing about how much was right.
  let difference = expected.length ^ read.code.length;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ read.code.charCodeAt(i);
  return difference === 0;
}
