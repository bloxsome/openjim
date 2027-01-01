import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import { unionAll } from 'drizzle-orm/pg-core';
import type { Tx } from '../../db/client.js';
import {
  appointments,
  appointmentTypes,
  classSeries,
  classSeriesAssistants,
  classSessionAssistants,
  classSessions,
  coachDateHours,
  coachProfiles,
  coachTimeOff,
  coachWeeklyHours,
  locations,
} from '../../db/schema.js';
import { addDays, localDate, weekdayOf, zonedTimeToUtc } from '../../lib/time.js';
import { occurrences } from '../schedule.service.js';

/**
 * When coaches are free. Everything that offers a coach's time (assigning a
 * class, asking for cover, appointments) works from the calendars built here,
 * so they cannot disagree about it.
 *
 * Hours are kept as wall-clock times and turned into instants date by date, so
 * a day on which the clocks change has the 23 or 25 hours it really has.
 */

/** Milliseconds since the epoch; `to` is not included. */
export interface Interval {
  from: number;
  to: number;
}

/** Something a coach is already doing. */
interface Commitment extends Interval {
  userId: string;
  /** Tells one commitment from another, so that a class does not clash with itself. */
  id: string;
  label: string;
}

/** Sorted, with overlapping and touching intervals joined and empty ones dropped. */
export function merge(intervals: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const { from, to } of [...intervals].sort((a, b) => a.from - b.from)) {
    if (to <= from) continue;
    const last = out.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else out.push({ from, to });
  }
  return out;
}

/** What is left of `intervals` once `holes` are cut out. */
export function subtract(intervals: Interval[], holes: Interval[]): Interval[] {
  let left = merge(intervals);
  for (const hole of merge(holes)) {
    left = left.flatMap((i) =>
      hole.to <= i.from || hole.from >= i.to ? [i] : [{ from: i.from, to: hole.from }, { from: hole.to, to: i.to }].filter((p) => p.to > p.from),
    );
  }
  return left;
}

export const overlaps = (a: Interval, b: Interval): boolean => a.from < b.to && b.from < a.to;

/** One coach's hours, leave and commitments over a stretch of time. */
export interface CoachCalendar {
  userId: string;
  /** False until they give any weekly hours: when they are free is then unknown rather than never. */
  hasHours: boolean;
  /** Working hours at each location, before leave and commitments. */
  hours: Map<string, Interval[]>;
  /** Approved time off. Its days are read in the location's zone, so it is listed for each. */
  leave: Map<string, Array<Interval & { startsOn: string; endsOn: string }>>;
  busy: Commitment[];
}

type Leave = Pick<typeof coachTimeOff.$inferSelect, 'startsOn' | 'endsOn' | 'startTime' | 'endTime'>;

/** When time off begins and ends for classes in a zone. */
export const leaveInterval = (t: Leave, zone: string): Interval => ({
  from: zonedTimeToUtc(t.startsOn, t.startTime ?? '00:00', zone).getTime(),
  to: zonedTimeToUtc(t.endsOn, t.endTime ?? '24:00', zone).getTime(),
});

export interface CalendarQuery {
  from: Date;
  to: Date;
  /** Default: every active coach. */
  userIds?: string[];
  /** All the locations of the gym, where the caller has read them for itself. */
  places?: Array<Pick<typeof locations.$inferSelect, 'id' | 'timezone'>>;
}

/**
 * A class or appointment that reaches into a stretch of time began at most this long before it: the longest is over ten
 * hours after its start, the time kept free behind it included. Indexes are by start, so without it every class a coach
 * ever gave would be read.
 */
const LONGEST_MS = 86_400_000;

/** The classes these coaches lead or assist that touch the given time. */
async function classCommitments(tx: Tx, userIds: string[], from: Date, to: Date): Promise<Commitment[]> {
  const fields = { id: classSessions.id, label: classSessions.name, startsAt: classSessions.startsAt, endsAt: classSessions.endsAt };
  const during = and(
    eq(classSessions.status, 'scheduled'),
    gt(classSessions.startsAt, new Date(from.getTime() - LONGEST_MS)),
    lt(classSessions.startsAt, to),
    gt(classSessions.endsAt, from),
  );
  const rows = await unionAll(
    tx
      .select({ userId: classSessions.coachUserId, ...fields })
      .from(classSessions)
      .where(and(during, inArray(classSessions.coachUserId, userIds))),
    tx
      .select({ userId: classSessionAssistants.userId, ...fields })
      .from(classSessionAssistants)
      .innerJoin(classSessions, eq(classSessions.id, classSessionAssistants.sessionId))
      .where(and(during, inArray(classSessionAssistants.userId, userIds))),
  );
  return rows.map((r) => ({ userId: r.userId!, id: r.id, label: r.label, from: r.startsAt.getTime(), to: r.endsAt.getTime() })).sort((a, b) => a.from - b.from);
}

/**
 * Recurring classes beyond the four weeks for which sessions exist, so that an
 * appointment booked further ahead does not land on one. Those with coaches of
 * their own for a single day do not exist yet either.
 */
async function comingClasses(tx: Tx, userIds: string[], from: Date, to: Date): Promise<Commitment[]> {
  const lastDate = addDays(to.toISOString().slice(0, 10), 1);
  const series = await tx
    .select({ series: classSeries, timezone: locations.timezone, assistant: classSeriesAssistants.userId })
    .from(classSeries)
    .innerJoin(locations, eq(locations.id, classSeries.locationId))
    .leftJoin(classSeriesAssistants, and(eq(classSeriesAssistants.seriesId, classSeries.id), inArray(classSeriesAssistants.userId, userIds)))
    .where(
      and(
        eq(classSeries.active, true),
        lt(classSeries.generatedThrough, lastDate),
        or(isNull(classSeries.endsOn), gt(classSeries.endsOn, classSeries.generatedThrough)),
      ),
    );
  const found = new Map<string, Commitment>();
  for (const { series: s, timezone, assistant } of series) {
    const last = s.endsOn && s.endsOn < lastDate ? s.endsOn : lastDate;
    for (const { startsAt, endsAt } of occurrences(s, addDays(s.generatedThrough!, 1), last, timezone)) {
      if (startsAt >= to || endsAt <= from) continue;
      for (const userId of [s.coachUserId, assistant]) {
        if (!userId || !userIds.includes(userId)) continue;
        const id = `${s.id}:${startsAt.toISOString()}`;
        found.set(`${id}:${userId}`, { userId, id, label: s.name, from: startsAt.getTime(), to: endsAt.getTime() });
      }
    }
  }
  return [...found.values()];
}

/** Their appointments, with the buffers around them. */
async function appointmentCommitments(tx: Tx, userIds: string[], from: Date, to: Date): Promise<Commitment[]> {
  const rows = await tx
    .select({ userId: appointments.coachUserId, id: appointments.id, label: appointmentTypes.name, from: appointments.blockedFrom, to: appointments.blockedTo })
    .from(appointments)
    .innerJoin(appointmentTypes, eq(appointmentTypes.id, appointments.typeId))
    .where(
      and(
        eq(appointments.status, 'scheduled'),
        inArray(appointments.coachUserId, userIds),
        gt(appointments.startsAt, new Date(from.getTime() - LONGEST_MS)),
        lt(appointments.startsAt, new Date(to.getTime() + LONGEST_MS)),
        lt(appointments.blockedFrom, to),
        gt(appointments.blockedTo, from),
      ),
    );
  return rows.map(({ userId, id, label, from: start, to: end }) => ({ userId, id, label, from: start.getTime(), to: end.getTime() }));
}

export async function coachCalendars(tx: Tx, query: CalendarQuery): Promise<Map<string, CoachCalendar>> {
  const { from, to } = query;
  const userIds =
    query.userIds ?? (await tx.select({ userId: coachProfiles.userId }).from(coachProfiles).where(eq(coachProfiles.active, true)).orderBy(asc(coachProfiles.name))).map((c) => c.userId);
  if (!userIds.length) return new Map();

  // A day either side covers every time zone.
  const firstDate = addDays(from.toISOString().slice(0, 10), -1);
  const lastDate = addDays(to.toISOString().slice(0, 10), 1);
  const places = query.places ?? (await tx.select({ id: locations.id, timezone: locations.timezone }).from(locations));
  const weekly = await tx.select().from(coachWeeklyHours).where(inArray(coachWeeklyHours.userId, userIds));
  const dated = await tx
    .select()
    .from(coachDateHours)
    .where(and(inArray(coachDateHours.userId, userIds), gte(coachDateHours.date, firstDate), lte(coachDateHours.date, lastDate)));
  const timeOff = await tx
    .select()
    .from(coachTimeOff)
    .where(and(inArray(coachTimeOff.userId, userIds), eq(coachTimeOff.status, 'approved'), lte(coachTimeOff.startsOn, lastDate), gte(coachTimeOff.endsOn, firstDate)))
    .orderBy(asc(coachTimeOff.startsOn));
  const busy = [
    ...(await classCommitments(tx, userIds, from, to)),
    ...(await comingClasses(tx, userIds, from, to)),
    ...(await appointmentCommitments(tx, userIds, from, to)),
  ].sort((a, b) => a.from - b.from);

  const instants = new Map<string, number>();
  /** The instant the clocks at a place read this, remembered because coaches share their hours' edges. */
  const at = (date: string, time: string, zone: string): number => {
    const key = `${date} ${time} ${zone}`;
    let ms = instants.get(key);
    if (ms === undefined) instants.set(key, (ms = zonedTimeToUtc(date, time, zone).getTime()));
    return ms;
  };

  return new Map(
    userIds.map((userId) => {
      const mine = weekly.filter((w) => w.userId === userId);
      const myDates = dated.filter((d) => d.userId === userId);
      const hours: CoachCalendar['hours'] = new Map();
      const leave: CoachCalendar['leave'] = new Map();
      for (const { id: locationId, timezone } of places) {
        const here = mine.filter((w) => w.locationId === locationId);
        const exceptions = new Map(myDates.filter((d) => d.locationId === locationId).map((d) => [d.date, d.ranges]));
        const working: Interval[] = [];
        if (here.length || exceptions.size) {
          const last = localDate(to, timezone);
          for (let date = localDate(from, timezone); date <= last; date = addDays(date, 1)) {
            const ranges = exceptions.get(date) ?? here.filter((w) => w.weekday === weekdayOf(date));
            for (const r of ranges) working.push({ from: at(date, r.startTime, timezone), to: at(date, r.endTime, timezone) });
          }
        }
        hours.set(locationId, merge(working));
        leave.set(
          locationId,
          timeOff
            .filter((t) => t.userId === userId)
            .map((t) => ({ startsOn: t.startsOn, endsOn: t.endsOn, ...leaveInterval(t, timezone) })),
        );
      }
      return [userId, { userId, hasHours: mine.length > 0, hours, leave, busy: busy.filter((b) => b.userId === userId) }];
    }),
  );
}

export interface FreeTime {
  userId: string;
  locationId: string;
  startsAt: Date;
  endsAt: Date;
}

/**
 * Who is free, where and when: every stretch between `from` and `to` in which a
 * coach works at a location, is not on approved leave and has no class or other
 * commitment, in order of time. A coach who has not given their hours is never
 * listed. Whether they are qualified is a separate question (see issues.ts).
 */
export async function whoIsFree(tx: Tx, query: CalendarQuery & { locationId?: string }): Promise<FreeTime[]> {
  const window = { from: query.from.getTime(), to: query.to.getTime() };
  const free: FreeTime[] = [];
  for (const { userId, hours, leave, busy } of (await coachCalendars(tx, query)).values()) {
    for (const [locationId, working] of hours) {
      if (query.locationId && locationId !== query.locationId) continue;
      const within = working.map((i) => ({ from: Math.max(i.from, window.from), to: Math.min(i.to, window.to) }));
      for (const i of subtract(within, [...leave.get(locationId)!, ...busy])) free.push({ userId, locationId, startsAt: new Date(i.from), endsAt: new Date(i.to) });
    }
  }
  return free.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}
