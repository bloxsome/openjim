import type { RejectReason, SendResult } from '@openjim/provider-kit';

/** An error answer from Resend. `name` is Resend's error code, empty when the body was not one of its errors. */
export interface ResendFailure {
  status: number;
  name: string;
  message: string;
}

const KEY_ERRORS = new Set(['missing_api_key', 'invalid_api_key', 'suspended_api_key', 'restricted_api_key', 'invalid_permission']);
const LIMIT_ERRORS = new Set(['rate_limit_exceeded', 'daily_quota_exceeded', 'monthly_quota_exceeded', 'email_above_quota']);

const rejected = (reason: RejectReason, retryable: boolean, message: string): SendResult => ({ status: 'rejected', reason, retryable, message });

/** Whether Resend refused the key itself. The name alone is not enough: a wrong key may also come back as a `validation_error`. */
export function isKeyError(failure: ResendFailure): boolean {
  return KEY_ERRORS.has(failure.name) || failure.status === 401 || /api key is invalid/i.test(failure.message);
}

/** Translate an error answer to a send. Throws when the answer leaves open whether the message goes out. */
export function mapSendFailure(failure: ResendFailure): SendResult {
  const { status, name } = failure;
  const message = failure.message || `Resend answered with HTTP status ${status}`;

  if (name === 'concurrent_idempotent_requests') {
    // An earlier attempt is still running and may yet send. Repeating returns its result.
    throw new Error('Resend is still processing an earlier attempt to send this message');
  }
  if (name === 'invalid_idempotent_request') {
    // Not retryable: once Resend forgets the key, a repeat would be delivered as a second message.
    return rejected('unknown', false, 'This message was already handed to Resend with different content, so it was not sent again. The earlier version may have been delivered.');
  }
  if (isKeyError(failure)) return rejected('unauthorized', false, 'Resend did not accept the API key. Check the email settings.');
  if (LIMIT_ERRORS.has(name) || status === 429) return rejected('rate_limited', true, message);
  if (status >= 500) return rejected('unavailable', true, message);
  // 403 answers a send from an unverified domain, or from the testing domain to anyone but the account's owner.
  if (name === 'invalid_from_address' || status === 403) return rejected('sender_not_ready', false, message);
  if (name === 'validation_error') {
    if (/[`'"]to[`'"]/.test(message)) return rejected('invalid_recipient', false, message);
    if (/[`'"]from[`'"]/.test(message)) return rejected('sender_not_ready', false, message);
  }
  // 451 is Resend's security_error, 413 a message that is too large.
  if (status === 400 || status === 413 || status === 422 || status === 451) return rejected('content_rejected', false, message);
  return rejected('unknown', false, message);
}
