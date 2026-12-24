import { describe, expect, it } from 'vitest';
import { localDate, localTime } from '../../lib/time.js';
import { addInterval, addLocalDays, nextPeriodEnd } from './periods.js';

const at = (iso: string) => new Date(iso);
const NY = 'America/New_York';
const JAN_31 = at('2024-01-31T10:00:00.000Z');
const FEB_29 = at('2024-02-29T10:00:00.000Z');

describe('addInterval', () => {
  it('clamps to the end of a short month and returns to the anchor day', () => {
    expect(addInterval(at('2023-01-31T10:00:00Z'), 'month', 1, 'UTC').toISOString()).toBe('2023-02-28T10:00:00.000Z');
    expect(addInterval(JAN_31, 'month', 1, 'UTC')).toEqual(FEB_29);
    expect(addInterval(JAN_31, 'month', 2, 'UTC').toISOString()).toBe('2024-03-31T10:00:00.000Z');
    expect(addInterval(JAN_31, 'month', 12, 'UTC').toISOString()).toBe('2025-01-31T10:00:00.000Z');
    expect(addInterval(at('2024-02-29T08:30:00Z'), 'year', 1, 'UTC').toISOString()).toBe('2025-02-28T08:30:00.000Z');
    expect(addInterval(at('2024-12-30T23:59:59.123Z'), 'week', 2, 'UTC').toISOString()).toBe('2025-01-13T23:59:59.123Z');
  });

  it("counts on the gym's calendar, not on UTC's", () => {
    // 8 pm on January 30 in New York is already the 31st in UTC, whose February clamps to an instant that is still the 27th there.
    const evening = at('2023-01-31T01:00:00Z');
    expect(localDate(evening, NY)).toBe('2023-01-30');
    expect(localDate(addInterval(evening, 'month', 1, 'UTC'), NY)).toBe('2023-02-27');
    expect(localDate(addInterval(evening, 'month', 1, NY), NY)).toBe('2023-02-28');
    expect(localDate(addInterval(evening, 'month', 2, NY), NY)).toBe('2023-03-30');
    // 8 pm on January 31 there is February 1 in UTC.
    const monthEnd = at('2023-02-01T01:00:00Z');
    const dates = [1, 2, 3, 4].map((n) => localDate(addInterval(monthEnd, 'month', n, NY), NY));
    expect(dates).toEqual(['2023-02-28', '2023-03-31', '2023-04-30', '2023-05-31']);
    // East of Greenwich the date is ahead instead: 6 am on March 4 in Auckland.
    const early = at('2023-03-03T17:00:00Z');
    expect(localDate(addInterval(early, 'month', 1, 'Pacific/Auckland'), 'Pacific/Auckland')).toBe('2023-04-04');
  });

  it('keeps the time of day when the clocks change', () => {
    const anchor = at('2027-02-14T23:30:15.250Z'); // 18:30 in New York; clocks go forward on March 14.
    for (const end of [addInterval(anchor, 'month', 1, NY), addInterval(anchor, 'week', 5, NY), addLocalDays(anchor, 30, NY)]) {
      expect(localTime(end, NY)).toBe('18:30');
      expect(end.toISOString().slice(17)).toBe('15.250Z');
    }
    expect(addInterval(anchor, 'month', 1, NY).toISOString()).toBe('2027-03-14T22:30:15.250Z');
  });
});

describe('nextPeriodEnd', () => {
  it('finds the next boundary from the anchor, however far behind', () => {
    const next = (unit: 'week' | 'month' | 'year', count: number, after: string | Date) => nextPeriodEnd(JAN_31, unit, count, new Date(after), 'UTC').toISOString();
    expect(next('month', 1, FEB_29)).toBe('2024-03-31T10:00:00.000Z');
    expect(next('month', 1, '2024-03-31T10:00:00Z')).toBe('2024-04-30T10:00:00.000Z');
    expect(next('month', 3, '2024-04-30T10:00:00Z')).toBe('2024-07-31T10:00:00.000Z');
    expect(next('month', 1, '2031-06-15T00:00:00Z')).toBe('2031-06-30T10:00:00.000Z');
    expect(next('week', 2, '2024-02-14T10:00:00Z')).toBe('2024-02-28T10:00:00.000Z');
    expect(next('year', 1, JAN_31)).toBe('2025-01-31T10:00:00.000Z');
  });

  it('never skips or repeats a boundary, in any zone', () => {
    for (const zone of ['UTC', NY, 'Europe/Berlin', 'Australia/Lord_Howe', 'Pacific/Kiritimati']) {
      for (const anchor of ['2024-01-31T04:59:59.999Z', '2024-02-29T12:00:00Z', '2023-11-05T05:30:00Z'].map(at)) {
        for (const [unit, count] of [['week', 1], ['month', 1], ['month', 3], ['year', 1]] as const) {
          let end = anchor;
          for (let k = 1; k <= 30; k++) {
            const next = nextPeriodEnd(anchor, unit, count, end, zone);
            expect(next).toEqual(addInterval(anchor, unit, k * count, zone));
            expect(next.getTime()).toBeGreaterThan(end.getTime());
            end = next;
          }
        }
      }
    }
  });
});
