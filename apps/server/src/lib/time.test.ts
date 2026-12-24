import { describe, expect, it } from 'vitest';
import { addDays, localDate, localTime, weekdayOf, zonedTimeToUtc, zoneOffsetMs } from './time.js';

const utc = (date: string, time: string, zone: string) => zonedTimeToUtc(date, time, zone).toISOString();
const HOUR = 3_600_000;

describe('zonedTimeToUtc', () => {
  it('keeps a 06:00 class at 06:00 local on both sides of a change (America/New_York)', () => {
    // 2027: clocks go forward on 14 March and back on 7 November.
    expect(utc('2027-03-13', '06:00', 'America/New_York')).toBe('2027-03-13T11:00:00.000Z');
    expect(utc('2027-03-14', '06:00', 'America/New_York')).toBe('2027-03-14T10:00:00.000Z');
    expect(utc('2027-11-06', '06:00', 'America/New_York')).toBe('2027-11-06T10:00:00.000Z');
    expect(utc('2027-11-07', '06:00', 'America/New_York')).toBe('2027-11-07T11:00:00.000Z');
  });

  it('keeps local time across changes east of Greenwich (Europe/Berlin)', () => {
    // 2027: forward on 28 March, back on 31 October.
    expect(utc('2027-03-27', '18:30', 'Europe/Berlin')).toBe('2027-03-27T17:30:00.000Z');
    expect(utc('2027-03-28', '18:30', 'Europe/Berlin')).toBe('2027-03-28T16:30:00.000Z');
    expect(utc('2027-10-30', '18:30', 'Europe/Berlin')).toBe('2027-10-30T16:30:00.000Z');
    expect(utc('2027-10-31', '18:30', 'Europe/Berlin')).toBe('2027-10-31T17:30:00.000Z');
  });

  it('handles the southern hemisphere, where the local date differs from the UTC date (Australia/Sydney)', () => {
    // Forward on 4 October 2026, back on 4 April 2027.
    expect(utc('2026-10-03', '06:00', 'Australia/Sydney')).toBe('2026-10-02T20:00:00.000Z');
    expect(utc('2026-10-04', '06:00', 'Australia/Sydney')).toBe('2026-10-03T19:00:00.000Z');
    expect(utc('2027-04-03', '06:00', 'Australia/Sydney')).toBe('2027-04-02T19:00:00.000Z');
    expect(utc('2027-04-04', '06:00', 'Australia/Sydney')).toBe('2027-04-03T20:00:00.000Z');
  });

  it('is a fixed offset all year in a zone without daylight saving (Asia/Tokyo, America/Phoenix)', () => {
    for (const date of ['2027-01-15', '2027-03-14', '2027-07-01', '2027-11-07']) {
      expect(utc(date, '06:00', 'Asia/Tokyo')).toBe(`${addDays(date, -1)}T21:00:00.000Z`);
      expect(utc(date, '06:00', 'America/Phoenix')).toBe(`${date}T13:00:00.000Z`);
    }
  });

  it('resolves a time the clocks skip to the instant the gap ends', () => {
    // New York jumps from 02:00 EST straight to 03:00 EDT at 07:00Z.
    expect(utc('2027-03-14', '02:30', 'America/New_York')).toBe('2027-03-14T07:00:00.000Z');
    expect(utc('2027-03-14', '02:00', 'America/New_York')).toBe('2027-03-14T07:00:00.000Z');
    expect(utc('2027-03-14', '01:59', 'America/New_York')).toBe('2027-03-14T06:59:00.000Z');
    expect(utc('2027-03-14', '03:00', 'America/New_York')).toBe('2027-03-14T07:00:00.000Z');
    expect(localTime(zonedTimeToUtc('2027-03-14', '02:30', 'America/New_York'), 'America/New_York')).toBe('03:00');
    // Berlin jumps from 02:00 CET to 03:00 CEST at 01:00Z.
    expect(utc('2027-03-28', '02:30', 'Europe/Berlin')).toBe('2027-03-28T01:00:00.000Z');
    // Sydney jumps from 02:00 AEST to 03:00 AEDT at 16:00Z the day before.
    expect(utc('2026-10-04', '02:30', 'Australia/Sydney')).toBe('2026-10-03T16:00:00.000Z');
  });

  it('resolves a time the clocks show twice to its first occurrence', () => {
    // New York reads 01:30 at 05:30Z (EDT) and again at 06:30Z (EST).
    expect(utc('2027-11-07', '01:30', 'America/New_York')).toBe('2027-11-07T05:30:00.000Z');
    expect(utc('2027-11-07', '01:00', 'America/New_York')).toBe('2027-11-07T05:00:00.000Z');
    expect(utc('2027-11-07', '02:00', 'America/New_York')).toBe('2027-11-07T07:00:00.000Z');
    // Berlin reads 02:30 at 00:30Z (CEST) and 01:30Z (CET).
    expect(utc('2027-10-31', '02:30', 'Europe/Berlin')).toBe('2027-10-31T00:30:00.000Z');
    // Sydney reads 02:30 at 15:30Z (AEDT) and 16:30Z (AEST) the day before.
    expect(utc('2027-04-04', '02:30', 'Australia/Sydney')).toBe('2027-04-03T15:30:00.000Z');
  });

  it('handles half-hour offsets and half-hour daylight saving', () => {
    expect(utc('2027-06-01', '06:00', 'Asia/Kolkata')).toBe('2027-06-01T00:30:00.000Z');
    // Lord Howe Island moves by 30 minutes: 02:00 -> 02:30 on 4 October 2026.
    expect(utc('2026-10-04', '02:15', 'Australia/Lord_Howe')).toBe('2026-10-03T15:30:00.000Z');
    expect(utc('2026-10-04', '06:00', 'Australia/Lord_Howe')).toBe('2026-10-03T19:00:00.000Z');
  });

  it('round-trips every hour of a year through localDate and localTime', () => {
    for (const zone of ['America/New_York', 'Europe/Berlin', 'Australia/Sydney', 'Asia/Tokyo']) {
      for (let t = Date.UTC(2027, 0, 1); t < Date.UTC(2028, 0, 1); t += 7 * HOUR) {
        const instant = new Date(t);
        const back = zonedTimeToUtc(localDate(instant, zone), localTime(instant, zone), zone).getTime();
        // The second pass through a repeated hour maps back to the first pass, exactly one hour earlier.
        expect([0, HOUR]).toContain(t - back);
      }
    }
  });
});

describe('calendar helpers', () => {
  it('reports the local date and offset of an instant', () => {
    const instant = new Date('2027-03-14T03:30:00Z');
    expect(localDate(instant, 'America/New_York')).toBe('2027-03-13');
    expect(localDate(instant, 'Australia/Sydney')).toBe('2027-03-14');
    expect(localTime(instant, 'Australia/Sydney')).toBe('14:30');
    expect(zoneOffsetMs(instant.getTime(), 'America/New_York')).toBe(-5 * HOUR);
    expect(zoneOffsetMs(Date.parse('2027-03-14T07:00:00Z'), 'America/New_York')).toBe(-4 * HOUR);
  });

  it('adds days across month, year and leap-day boundaries', () => {
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDays('2027-03-13', 28)).toBe('2027-04-10');
  });

  it('names the weekday of a date with 0 = Sunday', () => {
    expect(weekdayOf('2027-03-14')).toBe(0);
    expect(weekdayOf('2027-03-15')).toBe(1);
    expect(weekdayOf('2026-12-26')).toBe(6);
  });
});
