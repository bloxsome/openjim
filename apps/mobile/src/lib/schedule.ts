import type { ClassSession } from './api';
import { dayIn, shiftDay } from './format';

const DAYS = 7;

/** From the day before `today` to the day after the last one: wide enough for each of the days at a location in any time zone. */
export const scheduleRange = (today: string) => ({ from: `${shiftDay(today, -1)}T00:00:00Z`, to: `${shiftDay(today, DAYS + 1)}T00:00:00Z` });

/**
 * A week of the gym's days from its today, each with the classes that are not over yet and take place on that date where they are held.
 * Starts earlier while a class at another location is still to end on an earlier date.
 */
export function scheduleDays<T extends Pick<ClassSession, 'startsAt' | 'endsAt' | 'timezone'>>(sessions: T[], today: string, now: number): Array<{ day: string; sessions: T[] }> {
  const byDay = new Map<string, T[]>();
  for (const session of sessions) {
    if (Date.parse(session.endsAt) <= now) continue;
    const day = dayIn(session.startsAt, session.timezone);
    byDay.set(day, [...(byDay.get(day) ?? []), session]);
  }
  const days: string[] = [];
  for (let day = [today, ...byDay.keys()].sort()[0]!; day < shiftDay(today, DAYS); day = shiftDay(day, 1)) days.push(day);
  return days.map((day) => ({ day, sessions: byDay.get(day) ?? [] }));
}
