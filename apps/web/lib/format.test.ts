import { afterEach, describe, expect, it } from 'vitest';
import {
  addDays, dayKey, formatCalendarDate, formatDate, formatDateTime, formatDayTimeRange, formatLocalTime, formatMoney, minorToInput, parseMoney, planLimits, planTerms, timeKey, weekStart, wholeNumber, zonedToInstant, zoneNote,
} from './format';

describe('money', () => {
  it('reads typed amounts exactly in the currency’s own minor unit', () => {
    expect(parseMoney('49.5', 'USD')).toBe(4950);
    expect(parseMoney(' 1,234.56 ', 'USD')).toBe(123456);
    expect(parseMoney('12,345,678', 'USD')).toBe(1_234_567_800);
    // 1.15 * 100 is 114.99999999999999 as a float.
    expect(parseMoney('1.15', 'USD')).toBe(115);
    expect(parseMoney('5000', 'JPY')).toBe(5000);
    expect(parseMoney('1.234', 'KWD')).toBe(1234);
    expect(parseMoney('0', 'USD')).toBe(0);
  });

  it.each([['', 'USD'], ['-5', 'USD'], ['4.999', 'USD'], ['1.5', 'JPY'], ['1e3', 'USD'], ['.5', 'USD'], ['99999999999999999', 'USD'],
    // A decimal comma, and commas that do not set off thousands.
    ['49,50', 'USD'], ['49,5', 'USD'], ['0,500', 'KWD'], ['1.234,56', 'EUR'], ['1,23,456', 'USD'], ['1234,567', 'USD'], ['1,', 'USD'], [',500', 'USD']])(
    'refuses %j in %s',
    (typed, currency) => expect(parseMoney(typed, currency)).toBeNull(),
  );

  it('fills an input with what parses back to the same amount', () => {
    for (const [minor, currency, shown] of [[5, 'USD', '0.05'], [123456, 'USD', '1234.56'], [700, 'JPY', '700'], [1234, 'KWD', '1.234']] as const) {
      expect(minorToInput(minor, currency)).toBe(shown);
      expect(parseMoney(shown, currency)).toBe(minor);
    }
    expect(minorToInput(-5, 'USD')).toBe('-0.05');
  });

  it('shows whole yen, and falls back to the code for a currency the browser does not accept', () => {
    expect(formatMoney(5000, 'JPY')).toContain('5,000');
    expect(formatMoney(4900, 'USD')).toContain('49.00');
    expect(formatMoney(4900, 'not a code')).toBe('49.00 not a code');
  });
});

describe('dates and times of a location', () => {
  it('puts an instant on the location’s own calendar day', () => {
    const late = '2026-12-24T02:30:00Z';
    expect([dayKey(late, 'America/New_York'), timeKey(late, 'America/New_York')]).toEqual(['2026-12-23', '21:30']);
    expect([dayKey(late, 'Asia/Tokyo'), timeKey(late, 'Asia/Tokyo')]).toEqual(['2026-12-24', '11:30']);
    expect(timeKey('2026-06-01T04:00:00Z', 'America/New_York')).toBe('00:00');
  });

  // The API's rules for class series (apps/server/src/lib/time.ts), so that a one-off class and a series agree.
  it.each([
    ['an ordinary day', '2026-07-01', '18:30', 'America/New_York', '2026-07-01T22:30:00.000Z'],
    ['after the change, same day', '2026-03-08', '18:00', 'America/New_York', '2026-03-08T22:00:00.000Z'],
    ['shown twice', '2026-11-01', '01:30', 'America/New_York', '2026-11-01T05:30:00.000Z'],
    ['shown twice, east of Greenwich', '2026-10-25', '02:30', 'Europe/Berlin', '2026-10-25T00:30:00.000Z'],
    ['skipped', '2026-03-08', '02:30', 'America/New_York', '2026-03-08T07:00:00.000Z'],
    ['skipped, east of Greenwich', '2026-03-29', '02:30', 'Europe/Berlin', '2026-03-29T01:00:00.000Z'],
    ['skipped at midnight', '2026-09-06', '00:00', 'America/Santiago', '2026-09-06T04:00:00.000Z'],
    ['a half-hour change', '2026-10-04', '02:15', 'Australia/Lord_Howe', '2026-10-03T15:30:00.000Z'],
  ])('finds the instant of a time: %s', (_case, date, time, zone, instant) => {
    expect(zonedToInstant(date, time, zone).toISOString()).toBe(instant);
  });

  it('counts calendar days across month ends and clock changes, with weeks from Monday', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDays('2026-03-07', 2)).toBe('2026-03-09');
    expect(weekStart('2026-12-27')).toBe('2026-12-21');
    expect(weekStart('2026-12-21')).toBe('2026-12-21');
  });

  describe('whatever zone the browser is in', () => {
    const before = process.env.TZ;
    afterEach(() => {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    });

    it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])('keeps plain dates and times as they are in %s', (zone) => {
      process.env.TZ = zone;
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
      expect(formatCalendarDate('2026-12-23')).toContain('23');
      expect(formatLocalTime('18:30')).toMatch(/6:30|18:30/);
    });

    it('shows the gym’s day and clock on both sides of a clock change, and names the zone only when it is another', () => {
      const plain = (text: string) => text.replaceAll('\u202f', ' ');
      const hour = (startsAt: string) => ({ startsAt, endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString() });
      process.env.TZ = 'Asia/Tokyo';
      expect(plain(formatDayTimeRange(hour('2026-03-07T23:30:00Z'), 'America/New_York'))).toBe('Sat, Mar 7, 6:30 PM to 7:30 PM EST');
      expect(plain(formatDayTimeRange(hour('2026-03-08T22:30:00Z'), 'America/New_York'))).toBe('Sun, Mar 8, 6:30 PM to 7:30 PM EDT');
      expect(plain(formatDateTime('2026-11-01T06:30:00Z', 'America/New_York'))).toBe('Nov 1, 2026, 1:30 AM EST');
      expect(formatDate('2026-03-08T01:00:00Z', 'America/New_York')).toBe('Mar 7, 2026');
      expect(plain(formatDateTime('2026-03-08T01:00:00Z', 'Asia/Seoul'))).toBe('Mar 8, 2026, 10:00 AM');
      // The same clock on another date.
      process.env.TZ = 'Pacific/Pago_Pago';
      expect(zoneNote('2026-07-01T12:00:00Z', 'Pacific/Tongatapu')).not.toBe('');
    });
  });
});

describe('plan terms', () => {
  const plan = { kind: 'recurring' as const, intervalUnit: 'month' as const, intervalCount: 1, classCredits: null, expiresAfterDays: null };
  it('says how often, how many and for how long', () => {
    expect(planTerms(plan)).toBe('Billed every month · unlimited classes');
    expect(planTerms({ ...plan, intervalCount: 3, classCredits: 1 })).toBe('Billed every 3 months · 1 class per period');
    expect(planTerms({ ...plan, kind: 'pack', classCredits: 10, expiresAfterDays: 90 })).toBe('Class pack · 10 classes · expires after 90 days');
    expect(planTerms({ ...plan, kind: 'drop_in', classCredits: 1 })).toBe('Drop-in · 1 class · never expires');
  });

  it('says what a pack of appointments is for', () => {
    const pack = { ...plan, kind: 'pack' as const, classCredits: 10, classTypes: [], appointmentTypes: [{ id: 'a', name: 'Personal training' }], openGym: false };
    expect([planTerms(pack), planLimits(pack)]).toEqual(['Pack · 10 sessions · never expires', 'Only Personal training']);
    expect(planLimits({ ...pack, classTypes: null, openGym: true })).toBe('All classes, Personal training and open gym');
  });
});

it('tells an empty number field from a wrong one', () => {
  const form = new FormData();
  form.set('empty', '  ');
  form.set('good', ' 12 ');
  form.set('bad', '1.5');
  expect([wholeNumber(form, 'missing'), wholeNumber(form, 'empty'), wholeNumber(form, 'good'), wholeNumber(form, 'bad')]).toEqual([null, null, 12, NaN]);
});
