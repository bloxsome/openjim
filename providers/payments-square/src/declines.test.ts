import { expect, it } from 'vitest';
import { mapDecline } from './declines.js';

const about = (code: string, category = 'PAYMENT_METHOD_ERROR') => mapDecline([{ category, code }]);

it.each([
  ['INSUFFICIENT_FUNDS', 'insufficient_funds', true],
  ['CARD_EXPIRED', 'expired_method', false],
  ['EXPIRATION_FAILURE', 'expired_method', false],
  ['CARD_DECLINED_VERIFICATION_REQUIRED', 'authentication_required', false],
  ['INVALID_CARD', 'invalid_method', false],
  ['CVV_FAILURE', 'invalid_method', false],
  ['CARD_TOKEN_USED', 'invalid_method', false],
  ['GENERIC_DECLINE', 'card_declined', true],
  ['CARD_DECLINED', 'card_declined', true],
  ['CARD_DECLINED_CALL_ISSUER', 'card_declined', false],
])('%s is %s, worth another try: %s', (code, reason, retryable) => {
  expect(about(code)).toEqual({ reason, retryable });
});

it('takes a card error it does not know as final, and leaves errors about anything else alone', () => {
  expect(about('SOMETHING_NEW')).toEqual({ reason: 'unknown', retryable: false });
  expect(about('UNAUTHORIZED', 'AUTHENTICATION_ERROR')).toBeUndefined();
  expect(mapDecline([])).toBeUndefined();
  expect(mapDecline([{ category: 'PAYMENT_METHOD_ERROR', code: 'SOMETHING_NEW' }, { category: 'PAYMENT_METHOD_ERROR', code: 'CARD_EXPIRED' }])?.reason).toBe('expired_method');
});
