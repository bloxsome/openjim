import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PaymentMethod, Plan } from './api';
import { dateIn, dayIn, dayTimeIn, methodLabel, money, planCredits, planLimits, planTerms, whenIn, zoneNote } from './format';

it('shows an amount with the decimals of its currency', () => {
  expect(money(4900, 'USD')).toContain('49.00');
  expect(money(5000, 'JPY')).toContain('5,000');
  expect(money(4900, 'not a code')).toBe('49.00 not a code');
});

describe('on a phone in Tokyo', () => {
  const before = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'Asia/Tokyo';
  });
  afterAll(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  const plain = (text: string) => text.replaceAll('\u202f', ' ');
  const hour = (startsAt: string) => ({ startsAt, endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString() });

  it('shows the gym’s own day and clock on both sides of a clock change, and names the zone', () => {
    // New York moves its clocks in the nights to March 8 and November 1.
    expect(plain(whenIn(hour('2026-03-07T23:30:00Z'), 'America/New_York'))).toBe('Sat, Mar 7, 6:30 PM – 7:30 PM EST');
    expect(plain(whenIn(hour('2026-03-08T22:30:00Z'), 'America/New_York'))).toBe('Sun, Mar 8, 6:30 PM – 7:30 PM EDT');
    expect(plain(dayTimeIn('2026-11-01T05:30:00Z', 'America/New_York'))).toBe('Sun, Nov 1, 1:30 AM EDT');
    expect(plain(dayTimeIn('2026-11-01T06:30:00Z', 'America/New_York'))).toBe('Sun, Nov 1, 1:30 AM EST');
    expect(dateIn('2026-03-08T01:00:00Z', 'America/New_York')).toBe('Mar 7, 2026');
  });

  it('leaves the zone out where the phone’s clock reads the same', () => {
    expect(plain(dayTimeIn('2026-03-08T01:00:00Z', 'Asia/Tokyo'))).toBe('Sun, Mar 8, 10:00 AM');
    expect(zoneNote('2026-03-08T01:00:00Z', 'Asia/Seoul')).toBe('');
  });

  it('uses the phone’s zone for a gym remembered without one', () => {
    expect(dayIn('2026-03-07T20:00:00Z', undefined as unknown as string)).toBe('2026-03-08');
  });
});

it('names the zone when only the date differs', () => {
  const before = process.env.TZ;
  process.env.TZ = 'Pacific/Pago_Pago';
  try {
    expect(zoneNote('2026-07-01T12:00:00Z', 'Pacific/Tongatapu')).not.toBe('');
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

it('says what a pack of appointments is for', () => {
  const pack = { kind: 'pack', classCredits: 10, expiresAfterDays: null, classTypes: [], appointmentTypes: [{ id: 'a', name: 'Personal training' }], openGym: false } as unknown as Plan;
  expect([planCredits(pack), planLimits(pack)]).toEqual(['10 sessions', 'Only Personal training']);
  const both = { ...pack, classCredits: null, classTypes: null, openGym: true } as Plan;
  expect([planCredits(both), planLimits(both)]).toEqual(['Unlimited visits', 'All classes, Personal training and open gym']);
});

it('describes a plan’s price and what it includes', () => {
  const plan = { kind: 'recurring', totalAmount: 4900, currency: 'USD', intervalUnit: 'month', intervalCount: 1, classCredits: null, expiresAfterDays: null } as Plan;
  expect([planTerms(plan), planCredits(plan)]).toEqual(['$49.00 per month', 'Unlimited classes']);
  const quarterly = { ...plan, intervalCount: 3, classCredits: 1 } as Plan;
  expect([planTerms(quarterly), planCredits(quarterly)]).toEqual(['$49.00 every 3 months', '1 class per period']);
  const pack = { ...plan, kind: 'pack', intervalUnit: null, intervalCount: null, classCredits: 10, expiresAfterDays: 90 } as Plan;
  expect([planTerms(pack), planCredits(pack)]).toEqual(['$49.00', '10 classes, use within 90 days']);
});

it('names a payment method by its brand, or else its kind', () => {
  expect(methodLabel({ kind: 'card', brand: 'visa', last4: '4242' } as PaymentMethod)).toBe('Visa ending 4242');
  expect(methodLabel({ kind: 'us_bank_account', brand: null, last4: null } as PaymentMethod)).toBe('Us bank account');
});
