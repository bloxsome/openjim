import { describe, expect, it } from 'vitest';
import { mapDecline } from './declines.js';

describe('mapDecline', () => {
  it('treats missing, null and empty values alike', () => {
    expect(mapDecline(undefined)).toEqual({ reason: 'unknown', retryable: false });
    expect(mapDecline(null)).toEqual({ reason: 'unknown', retryable: false });
    expect(mapDecline({})).toEqual({ reason: 'unknown', retryable: false });
    expect(mapDecline({ code: 'card_declined', decline_code: '', advice_code: null })).toEqual({ reason: 'card_declined', retryable: true });
  });

  it('lets the specific decline code win over the general error code', () => {
    expect(mapDecline({ code: 'card_declined', decline_code: 'insufficient_funds' })).toEqual({ reason: 'insufficient_funds', retryable: true });
    expect(mapDecline({ code: 'card_declined', decline_code: 'expired_card' })).toEqual({ reason: 'expired_method', retryable: false });
    expect(mapDecline({ code: 'card_declined', decline_code: 'authentication_required' })).toEqual({ reason: 'authentication_required', retryable: false });
    expect(mapDecline({ code: 'card_declined', decline_code: 'invalid_account' })).toEqual({ reason: 'invalid_method', retryable: false });
  });

  it('only calls a reason retryable when the same method can work later', () => {
    const retryable = (details: Parameters<typeof mapDecline>[0]) => mapDecline(details).retryable;
    expect(retryable({ code: 'card_declined', decline_code: 'insufficient_funds' })).toBe(true);
    expect(retryable({ code: 'card_declined', decline_code: 'card_velocity_exceeded' })).toBe(true);
    expect(retryable({ code: 'card_declined', decline_code: 'pickup_card' })).toBe(false);
    expect(retryable({ code: 'card_declined', decline_code: 'do_not_honor', advice_code: 'confirm_card_data' })).toBe(false);
    expect(retryable({ code: 'expired_card' })).toBe(false);
    expect(retryable({ code: 'authentication_required' })).toBe(false);
    expect(retryable({ code: 'incorrect_cvc' })).toBe(false);
    expect(retryable({ code: 'never_heard_of_it' })).toBe(false);
  });
});
