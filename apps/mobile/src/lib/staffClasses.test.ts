import { expect, it } from 'vitest';
import type { CoachClass, StaffWorkout } from './api';
import { dayIn, timeIn, zoneName } from './format';
import { aroundToday, byDay, classScopes, coachLine, partsToLog, todaysClasses } from './staffClasses';

const at = (timezone: string, startsAt: string, minutes = 60) => ({ timezone, startsAt, endsAt: new Date(Date.parse(startsAt) + minutes * 60_000).toISOString() });
const nyc = 'America/New_York';
// Evening of March 7 in New York and already March 8 in Sydney.
const now = Date.parse('2026-03-08T01:00:00Z');

it('falls back to UTC, and says so, for a zone the device does not know', () => {
  const noon = '2026-03-08T12:00:00Z';
  expect([timeIn(noon, 'Mars/Olympus').replaceAll('\u202f', ' '), zoneName(noon, 'Mars/Olympus'), dayIn(noon, 'Mars/Olympus')]).toEqual(['12:00 PM', 'UTC', '2026-03-08']);
});

it('takes today from each location’s own calendar and sets apart what is over', () => {
  const over = at(nyc, '2026-03-07T11:00:00Z');
  const underWay = at(nyc, '2026-03-08T00:30:00Z');
  const tonight = at(nyc, '2026-03-08T04:30:00Z');
  const tomorrow = at(nyc, '2026-03-08T05:30:00Z');
  const sydneyYesterday = at('Australia/Sydney', '2026-03-07T12:30:00Z');
  const sydneyToday = at('Australia/Sydney', '2026-03-08T08:00:00Z');
  const all = [over, sydneyYesterday, underWay, tonight, tomorrow, sydneyToday];
  expect(todaysClasses(all, now)).toEqual({ ahead: [underWay, tonight, sydneyToday], over: [over] });
  expect(byDay([underWay, tonight, tomorrow])).toEqual([
    { day: '2026-03-07', classes: [underWay, tonight] },
    { day: '2026-03-08', classes: [tomorrow] },
  ]);
  const { from, to } = aroundToday(now);
  expect(all.every((c) => c.startsAt >= from.replace('.000', '') && c.startsAt < to)).toBe(true);
});

it('starts coaches with their own classes, and gives the rest to those who may see rosters', () => {
  expect(classScopes({ coach: false, permissions: [] })).toEqual(['all']);
  expect(classScopes({ coach: true, permissions: ['report.read'] })).toEqual(['mine']);
  expect(classScopes({ coach: true, permissions: ['attendance.manage'] })).toEqual(['mine', 'all']);
});

it('takes results for scored parts of a workout members can see, from the day of the class', () => {
  const scored = { scoring: 'time' };
  const workout = { visible: true, parts: [{ scoring: 'none' }, scored] } as unknown as StaffWorkout;
  const lateToday = at(nyc, '2026-03-08T04:30:00Z');
  expect(partsToLog(workout, lateToday, now)).toEqual([scored]);
  expect(partsToLog(workout, at(nyc, '2026-03-08T05:30:00Z'), now)).toEqual([]);
  expect(partsToLog({ ...workout, visible: false }, lateToday, now)).toEqual([]);
  expect(partsToLog(null, lateToday, now)).toEqual([]);
});

it('names the lead coach and those who assist', () => {
  const coach = (role: 'lead' | 'assistant', name: string) => ({ userId: name, name, role }) as CoachClass['coaches'][number];
  expect(coachLine([])).toBe('No coach yet');
  expect(coachLine([coach('lead', 'Alex')])).toBe('Alex');
  expect(coachLine([coach('lead', 'Alex'), coach('assistant', 'Sam'), coach('assistant', 'Kim')])).toBe('Alex, with Sam and Kim');
  expect(coachLine([coach('assistant', 'Sam')])).toBe('No lead coach yet, with Sam');
});
