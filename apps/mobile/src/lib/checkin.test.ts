import { expect, it } from 'vitest';
import type { MyCheckinSettings } from './api';
import { canCheckIn, needsGymCode } from './checkin';

const rules = (more: Partial<MyCheckinSettings> = {}) => ({ opensMinutesBefore: 45, appCheckin: 'anywhere', ...more }) as MyCheckinSettings;
const session = { startsAt: '2026-07-01T18:00:00Z', endsAt: '2026-07-01T19:00:00Z' };
const booked = { status: 'booked', checkedIn: false } as const;
const during = Date.parse('2026-07-01T18:10:00Z');

it('opens as long before a class as the gym has set and closes when the class ends', () => {
  const open = (time: string) => canCheckIn(booked, session, rules(), Date.parse(`2026-07-01T${time}Z`));
  expect(['17:14:59', '17:15:00', '18:59:59', '19:00:00'].map(open)).toEqual([false, true, true, false]);
});

it('is for people with a place who are not in yet, at gyms that allow it', () => {
  expect(canCheckIn({ ...booked, status: 'waitlisted' }, session, rules(), during)).toBe(false);
  expect(canCheckIn({ ...booked, checkedIn: true }, session, rules(), during)).toBe(false);
  expect(canCheckIn(booked, session, rules({ appCheckin: 'off' }), during)).toBe(false);
});

it('asks for the code at the gym only where the gym wants it', () => {
  expect((['off', 'anywhere', 'gym_code', 'kiosk_code'] as const).map((appCheckin) => needsGymCode(rules({ appCheckin })))).toEqual([false, false, true, true]);
});
