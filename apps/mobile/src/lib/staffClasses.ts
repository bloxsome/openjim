import type { CoachClass, StaffClass, StaffGym, StaffWorkout } from './api';
import { dayIn } from './format';

type Times = Pick<StaffClass, 'startsAt' | 'endsAt' | 'timezone'>;

const HOUR = 3_600_000;

/** A day and a half to either side covers "today" in every time zone. */
export const aroundToday = (now: number) => ({ from: new Date(now - 36 * HOUR).toISOString(), to: new Date(now + 36 * HOUR).toISOString() });

/** The classes on today's date where they take place: those still to come or under way, and those that are over. */
export function todaysClasses<T extends Times>(classes: T[], now: number): { ahead: T[]; over: T[] } {
  const today = classes.filter((c) => dayIn(c.startsAt, c.timezone) === dayIn(now, c.timezone));
  const isOver = (c: T) => Date.parse(c.endsAt) <= now;
  return { ahead: today.filter((c) => !isOver(c)), over: today.filter(isOver) };
}

/** Classes by the date where they take place, in the order they come. */
export function byDay<T extends Times>(classes: T[]): Array<{ day: string; classes: T[] }> {
  const days = new Map<string, T[]>();
  for (const c of classes) {
    const day = dayIn(c.startsAt, c.timezone);
    days.set(day, [...(days.get(day) ?? []), c]);
  }
  return [...days].map(([day, list]) => ({ day, classes: list }));
}

/** Whose classes someone can look through. Coaches begin with their own, and those who may see any roster can look at all. */
export function classScopes(gym: Pick<StaffGym, 'coach' | 'permissions'>): Array<'mine' | 'all'> {
  if (!gym.coach) return ['all'];
  const seesAll = ['attendance.manage', 'people.read', 'schedule.manage'].some((p) => gym.permissions.includes(p));
  return seesAll ? ['mine', 'all'] : ['mine'];
}

/** The scored parts of a class's workout, once members can see it and its day has come. */
export function partsToLog(workout: StaffWorkout | null | undefined, session: Times, now: number): StaffWorkout['parts'] {
  if (!workout?.visible) return [];
  return dayIn(session.startsAt, session.timezone) <= dayIn(now, session.timezone) ? workout.parts.filter((p) => p.scoring !== 'none') : [];
}

/** "Alex Doe, with Sam Roe": the lead first, then who assists. */
export function coachLine(coaches: CoachClass['coaches']): string {
  const lead = coaches.find((c) => c.role === 'lead')?.name;
  const assistants = coaches.filter((c) => c.role === 'assistant').map((c) => c.name);
  if (!assistants.length) return lead ?? 'No coach yet';
  return `${lead ?? 'No lead coach yet'}, with ${assistants.join(' and ')}`;
}
