import type { DeclineReason } from '@openjim/provider-kit';
import type { SquareErrorDetail } from './client.js';

export interface Decline {
  reason: DeclineReason;
  /** True when charging the same stored card again later can succeed. */
  retryable: boolean;
}

const to = (reason: DeclineReason, retryable: boolean, codes: string[]): Array<[string, Decline]> => codes.map((code) => [code, { reason, retryable }]);

/** Square's error codes that are about the card, by what they mean for charging it again. */
const DECLINES = new Map<string, Decline>([
  ...to('insufficient_funds', true, ['INSUFFICIENT_FUNDS']),
  ...to('expired_method', false, [
    'CARD_EXPIRED',
    'EXPIRATION_FAILURE',
    'BAD_EXPIRATION',
    'INVALID_EXPIRATION',
    'INVALID_EXPIRATION_YEAR',
    'INVALID_EXPIRATION_DATE',
  ]),
  ...to('authentication_required', false, ['CARD_DECLINED_VERIFICATION_REQUIRED']),
  // The stored details are wrong or the account behind them is gone: only a new card helps.
  ...to('invalid_method', false, [
    'INVALID_CARD',
    'INVALID_CARD_DATA',
    'INVALID_ENCRYPTED_CARD',
    'INVALID_ACCOUNT',
    'ACCOUNT_UNUSABLE',
    'PAN_FAILURE',
    'CVV_FAILURE',
    'VERIFY_CVV_FAILURE',
    'ADDRESS_VERIFICATION_FAILURE',
    'VERIFY_AVS_FAILURE',
    'INVALID_POSTAL_CODE',
    'CARD_NOT_SUPPORTED',
    'UNSUPPORTED_CARD_BRAND',
    'CARD_MISMATCH',
    'CARD_TOKEN_EXPIRED',
    'CARD_TOKEN_USED',
    'SOURCE_EXPIRED',
    'SOURCE_USED',
  ]),
  // The issuer gave no lasting reason. TRANSACTION_LIMIT mostly means that the card has reached its limit.
  ...to('card_declined', true, ['GENERIC_DECLINE', 'CARD_DECLINED', 'TRANSACTION_LIMIT']),
  // The cardholder has to talk to their bank, or the card may not be used here at all.
  ...to('card_declined', false, ['CARD_DECLINED_CALL_ISSUER', 'VOICE_FAILURE', 'CARDHOLDER_INSUFFICIENT_PERMISSIONS']),
]);

/** Why a card was refused, or undefined when none of the errors is about the card. */
export function mapDecline(errors: SquareErrorDetail[]): Decline | undefined {
  for (const { code } of errors) {
    const known = DECLINES.get(code);
    if (known) return known;
  }
  return errors.some((e) => e.category === 'PAYMENT_METHOD_ERROR') ? { reason: 'unknown', retryable: false } : undefined;
}
