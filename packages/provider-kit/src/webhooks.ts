import { timingSafeEqual } from 'node:crypto';
import type { RawWebhookRequest } from './payments.js';

/** A header by its name in lower case, whatever case it came in. Nothing when it is missing, empty or there more than once. */
export function headerOf(headers: RawWebhookRequest['headers'], name: string): string | undefined {
  const value = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return typeof value === 'string' && value ? value : undefined;
}

/** Whether a signature is the expected one. How long that takes does not tell how much of it was right. */
export function sameSignature(given: string, expected: string): boolean {
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}
