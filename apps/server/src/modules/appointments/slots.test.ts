import { describe, expect, it } from 'vitest';
import { addDays, localDate, localTime, zonedTimeToUtc } from '../../lib/time.js';
import { overlaps, type Interval } from '../coaching/availability.js';
import { clockOf, startsIn } from './slots.js';

const MINUTE = 60_000;
const NEW_YORK = 'America/New_York';
const type = { durationMinutes: 60, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, startEveryMinutes: 60 };

/** The same numbers in every run, so that a failure can be repeated. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

/** What the clock on the wall reads at each start in a day's hours. */
function readings(date: string, from: string, to: string, zone: string, extra: Partial<typeof type> = {}): string[] {
  const hours = { from: zonedTimeToUtc(date, from, zone).getTime(), to: zonedTimeToUtc(date, to, zone).getTime() };
  return startsIn([hours], [], { ...type, ...extra }, hours, clockOf(zone)).map((ms) => localTime(new Date(ms), zone));
}

describe('bookable times', () => {
  it('fit into free working time with their buffers, whatever the calendar looks like', () => {
    const zones = ['UTC', NEW_YORK, 'Europe/Berlin', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'America/St_Johns'];
    for (let seed = 1; seed <= 150; seed++) {
      const pick = random(seed);
      const zone = zones[pick(zones.length)]!;
      // Days around the clock changes of either half of the year.
      const base = zonedTimeToUtc(addDays(pick(2) ? '2027-03-12' : '2027-10-30', pick(4)), '00:00', zone).getTime();
      const some = (n: number, longest: number): Interval[] =>
        Array.from({ length: n }, () => {
          const from = base + pick(2 * 1440) * MINUTE;
          return { from, to: from + (1 + pick(longest)) * MINUTE };
        });
      const working = some(1 + pick(4), 900);
      const busy = some(pick(8), 150);
      const window = { from: base + pick(600) * MINUTE, to: base + (600 + pick(2000)) * MINUTE };
      const t = { durationMinutes: 5 * (1 + pick(24)), bufferBeforeMinutes: pick(3) * 10, bufferAfterMinutes: pick(3) * 15, startEveryMinutes: [15, 30, 60][pick(3)]! };
      const starts = startsIn(working, busy, t, window, clockOf(zone));

      const fits = (at: number) => {
        const time = { from: at, to: at + t.durationMinutes * MINUTE };
        const blocked = { from: time.from - t.bufferBeforeMinutes * MINUTE, to: time.to + t.bufferAfterMinutes * MINUTE };
        if (busy.some((b) => overlaps(b, blocked))) return false;
        // Minute by minute, which is slower than the real thing and too simple to be wrong in the same way.
        for (let m = time.from; m < time.to; m += MINUTE) if (!working.some((w) => w.from <= m && m < w.to)) return false;
        const [hour, minute] = localTime(new Date(at), zone).split(':').map(Number) as [number, number];
        return (hour * 60 + minute) % t.startEveryMinutes === 0;
      };
      const expected: number[] = [];
      for (let at = window.from; at < window.to; at += MINUTE) if (fits(at)) expected.push(at);
      expect(starts, `seed ${seed}`).toEqual(expected);
    }
  });

  it('keep their buffers clear of what a coach does just before and after the working hours', () => {
    const at = (time: string) => zonedTimeToUtc('2027-05-04', time, 'UTC').getTime();
    const hours = { from: at('09:00'), to: at('12:00') };
    const around = [{ from: at('08:00'), to: at('09:00') }, { from: at('12:00'), to: at('13:00') }];
    const starts = (extra: Partial<typeof type>) => startsIn([hours], around, { ...type, ...extra }, hours, clockOf('UTC')).map((ms) => localTime(new Date(ms), 'UTC'));
    expect(starts({})).toEqual(['09:00', '10:00', '11:00']);
    expect(starts({ bufferBeforeMinutes: 15 })).toEqual(['10:00', '11:00']);
    expect(starts({ bufferAfterMinutes: 15 })).toEqual(['09:00', '10:00']);
  });

  it('skip the hour the clocks skip', () => {
    expect(readings('2027-03-14', '00:00', '05:00', NEW_YORK)).toEqual(['00:00', '01:00', '03:00', '04:00']);
  });

  it('offer the hour the clocks repeat twice, as two different times', () => {
    expect(readings('2027-11-07', '00:00', '03:00', NEW_YORK)).toEqual(['00:00', '01:00', '01:00', '02:00']);
  });

  it('keep to the local clock through a change of half an hour', () => {
    // Lord Howe Island goes from 02:00 to 02:30.
    expect(readings('2027-10-03', '01:00', '05:00', 'Australia/Lord_Howe')).toEqual(['01:00', '03:00', '04:00']);
  });

  it('start on the hour where the offset from UTC is not a whole hour', () => {
    expect(readings('2027-05-04', '09:10', '12:00', 'Asia/Kathmandu')).toEqual(['10:00', '11:00']);
    expect(readings('2027-05-04', '09:10', '11:00', 'Asia/Kathmandu', { startEveryMinutes: 15, durationMinutes: 45 })).toEqual(['09:15', '09:30', '09:45', '10:00', '10:15']);
  });

  it('are the same clock times the day before and after a change', () => {
    for (const date of ['2027-03-13', '2027-03-14', '2027-03-15']) {
      expect(readings(date, '09:00', '12:00', NEW_YORK)).toEqual(['09:00', '10:00', '11:00']);
      expect(localDate(zonedTimeToUtc(date, '09:00', NEW_YORK), NEW_YORK)).toBe(date);
    }
  });
});
