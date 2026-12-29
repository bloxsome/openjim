import { createHash } from 'node:crypto';
import { alreadySent, type HttpError } from './errors.js';

const inOrder = (_key: string, value: unknown): unknown =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;

/** A fingerprint of what a request asks for: the same whatever order its fields came in, and whether one is undefined or left out. */
export const requestHash = (content: object): string => createHash('sha256').update(JSON.stringify(content, inOrder)).digest('hex');

/**
 * Refuse a repeated request with other content than the first. Compares what was sent both times, never what has become of
 * it since, so that the same request gets its answer however late it is sent again.
 */
export function assertSameRequest(earlier: { requestHash: string | null }, hash: string, refusal: () => HttpError = alreadySent): void {
  if (earlier.requestHash !== null && earlier.requestHash !== hash) throw refusal();
}
