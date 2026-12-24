import type { DeclineReason } from '@openjim/provider-kit';

/**
 * The parts of a Stripe error that say why a payment failed. The same fields
 * appear on a thrown card error and on `PaymentIntent.last_payment_error`.
 */
export interface StripeFailureDetails {
  code?: string | null;
  decline_code?: string | null;
  advice_code?: string | null;
}

export interface Decline {
  reason: DeclineReason;
  /** True when charging the same stored method again later can succeed. */
  retryable: boolean;
}

const AUTHENTICATION = new Set(['authentication_required', 'payment_intent_authentication_failure']);

const INSUFFICIENT_FUNDS = new Set(['insufficient_funds', 'balance_insufficient']);

const EXPIRED = new Set(['expired_card', 'expired_payment_method']);

/** The stored details are wrong or the account behind them is gone: only a new method helps. */
const INVALID_METHOD = new Set([
  'incorrect_number',
  'invalid_number',
  'incorrect_cvc',
  'invalid_cvc',
  'invalid_expiry_month',
  'invalid_expiry_year',
  'incorrect_zip',
  'incorrect_postal_code',
  'incorrect_address',
  'invalid_card_type',
  'invalid_account',
  'account_closed',
  'account_invalid',
  'account_number_invalid',
  'no_account',
  'bank_account_unusable',
  'bank_account_restricted',
  'debit_not_authorized',
  'payment_intent_mandate_invalid',
  'payment_method_unactivated',
  'payment_method_bank_account_blocked',
  'sepa_unsupported_account',
]);

/**
 * Issuer decline codes that are "soft": the issuer or network did not give a
 * lasting reason, so the same card can work on a later attempt.
 */
const RETRYABLE_DECLINE_CODES = new Set([
  'generic_decline',
  'do_not_honor',
  'try_again_later',
  'issuer_not_available',
  'processing_error',
  'reenter_transaction',
  'card_velocity_exceeded',
  'withdrawal_count_limit_exceeded',
]);

/**
 * Map Stripe's error code and issuer decline code to OpenJim's reasons.
 *
 * The specific code wins over the general one: Stripe reports most issuer
 * declines as `code: card_declined` with the detail in `decline_code`.
 */
export function mapDecline(details: StripeFailureDetails | null | undefined): Decline {
  // The SDK's card error carries an empty string when Stripe sent no decline code.
  const code = details?.code || undefined;
  const declineCode = details?.decline_code || undefined;
  const advice = details?.advice_code || undefined;
  const has = (set: Set<string>) => (code !== undefined && set.has(code)) || (declineCode !== undefined && set.has(declineCode));

  if (has(AUTHENTICATION)) return { reason: 'authentication_required', retryable: false };
  if (has(EXPIRED)) return { reason: 'expired_method', retryable: false };
  if (has(INVALID_METHOD)) return { reason: 'invalid_method', retryable: false };
  if (has(INSUFFICIENT_FUNDS)) return { reason: 'insufficient_funds', retryable: advice !== 'do_not_try_again' };

  if (code === 'card_declined' || code === 'processing_error') {
    // Stripe's own advice, when the issuer gave one, beats our list.
    if (advice === 'do_not_try_again' || advice === 'confirm_card_data') return { reason: 'card_declined', retryable: false };
    if (advice === 'try_again_later') return { reason: 'card_declined', retryable: true };
    // A decline with no decline code at all is a generic one.
    const soft = code === 'processing_error' || declineCode === undefined || RETRYABLE_DECLINE_CODES.has(declineCode);
    return { reason: 'card_declined', retryable: soft };
  }

  return { reason: 'unknown', retryable: false };
}
