import { createHash } from 'node:crypto';

/**
 * Stripe may forget an idempotency key a day after it was used. From this age
 * on, a repeated request first looks for what the earlier one did.
 */
const TRUST_KEY_MS = 12 * 3_600_000;

export const mayBeForgotten = (firstSentAt: Date | undefined): firstSentAt is Date =>
  firstSentAt !== undefined && Date.now() - firstSentAt.getTime() > TRUST_KEY_MS;

/** Stripe rejects idempotency keys longer than this. */
const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function idempotencyKey(key: string): string {
  if (!key) throw new Error('An idempotency key is required');
  return key.length <= MAX_IDEMPOTENCY_KEY_LENGTH ? key : `openjim-${sha256(key)}`;
}
