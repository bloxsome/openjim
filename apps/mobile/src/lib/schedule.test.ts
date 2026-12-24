import { expect, it } from 'vitest';
import { scheduleDays, scheduleRange } from './schedule';

const at = (timezone: string, startsAt: string) => ({ timezone, startsAt, endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString() });

it('puts each class on the date where it takes place, over a week with a clock change', () => {
  // Friday evening in New York, which moves its clocks in the night to Sunday, March 8.
  const now = Date.parse('2026-03-07T01:00:00Z');
  const over = at('America/New_York', '2026-03-06T22:00:00Z');
  const tonight = at('America/New_York', '2026-03-07T02:00:00Z');
  const sundayEarly = at('America/New_York', '2026-03-08T05:30:00Z');
  const sundayLate = at('America/New_York', '2026-03-09T03:30:00Z');
  const lastNight = at('America/New_York', '2026-03-13T03:30:00Z');
  const tooFar = at('America/New_York', '2026-03-13T04:30:00Z');
  const days = scheduleDays([over, tonight, sundayEarly, sundayLate, lastNight, tooFar], '2026-03-06', now);
  expect(days.map((d) => d.day)).toEqual(['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12']);
  expect(days.map((d) => d.sessions)).toEqual([[tonight], [], [sundayEarly, sundayLate], [], [], [], [lastNight]]);
});

it('starts a day earlier while a class is still to come at a location where it is yesterday', () => {
  const now = Date.parse('2026-07-01T20:00:00Z');
  const elsewhere = at('America/New_York', '2026-07-01T22:00:00Z');
  const days = scheduleDays([elsewhere], '2026-07-02', now);
  expect([days.length, days[0], days[1]!.day]).toEqual([8, { day: '2026-07-01', sessions: [elsewhere] }, '2026-07-02']);
});

it('asks for enough to fill those days in every time zone', () => {
  const { from, to } = scheduleRange('2026-07-02');
  // Midnight at the start of July 2 where the day comes first, and at the end of July 8 where it comes last.
  expect(Date.parse(from)).toBeLessThanOrEqual(Date.parse('2026-07-02T00:00:00+14:00'));
  expect(Date.parse(to)).toBeGreaterThanOrEqual(Date.parse('2026-07-09T00:00:00-12:00'));
});
