import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { appointments, coachProfiles, locations } from '../../db/schema.js';
import { badRequest } from '../../lib/errors.js';
import { localTime } from '../../lib/time.js';
import { coachCalendars, overlaps, subtract, type Interval } from '../coaching/availability.js';
import type { TypeRow } from './types.js';

const MINUTE = 60_000;
const DAY = 86_400_000;
const MAX_RANGE_DAYS = 31;
/** Every zone's offset is a multiple of this, so stepping by it meets each quarter hour of any local clock. */
const STEP = 15 * MINUTE;

export interface Slot {
  startsAt: Date;
  endsAt: Date;
  coachUserId: string;
  locationId: string;
  seatsLeft: number;
}

type Lengths = Pick<TypeRow, 'durationMinutes' | 'bufferBeforeMinutes' | 'bufferAfterMinutes' | 'startEveryMinutes'>;

/** When an appointment that starts then takes place, and the time it takes up on the coach's calendar. */
export function timesOf(type: Lengths, startsAt: Date) {
  const start = startsAt.getTime();
  const end = start + type.durationMinutes * MINUTE;
  return {
    startsAt,
    endsAt: new Date(end),
    blockedFrom: new Date(start - type.bufferBeforeMinutes * MINUTE),
    blockedTo: new Date(end + type.bufferAfterMinutes * MINUTE),
  };
}

type Blocked = Pick<ReturnType<typeof timesOf>, 'blockedFrom' | 'blockedTo'>;
export const overlapping = (a: Blocked, b: Blocked): boolean => a.blockedFrom < b.blockedTo && b.blockedFrom < a.blockedTo;

/** The minute of the day the clocks in a zone show. Remembered, because coaches at one place are offered at the same times. */
export function clockOf(zone: string): (at: number) => number {
  const shown = new Map<number, number>();
  return (at) => {
    let minute = shown.get(at);
    if (minute === undefined) {
      const time = localTime(new Date(at), zone);
      shown.set(at, (minute = Number(time.slice(0, 2)) * 60 + Number(time.slice(3))));
    }
    return minute;
  };
}

/**
 * The starts at which an appointment fits: all of it within working hours, and
 * clear of commitments with its buffers. Buffers may lie outside working hours:
 * the first appointment of the day can begin when the coach does.
 *
 * Steps through instants and asks what the local clock shows, so a time the
 * clocks skip never comes up and the hour they repeat has room for two.
 */
export function startsIn(working: Interval[], busy: Interval[], type: Lengths, window: Interval, clock: (at: number) => number): number[] {
  const starts: number[] = [];
  for (const free of subtract(working, [])) {
    // Only what touches these hours can be in the way: a coach may have a month of commitments.
    const reach = { from: free.from - type.bufferBeforeMinutes * MINUTE, to: free.to + type.bufferAfterMinutes * MINUTE };
    const near = busy.filter((b) => overlaps(b, reach));
    const first = Math.ceil(Math.max(free.from, window.from) / STEP) * STEP;
    for (let at = first; at < window.to && at + type.durationMinutes * MINUTE <= free.to; at += STEP) {
      if (clock(at) % type.startEveryMinutes !== 0) continue;
      const blocked = { from: at - type.bufferBeforeMinutes * MINUTE, to: at + (type.durationMinutes + type.bufferAfterMinutes) * MINUTE };
      if (!near.some((b) => overlaps(b, blocked))) starts.push(at);
    }
  }
  return starts;
}

export interface SlotQuery {
  from: Date;
  to: Date;
  coachUserId?: string | undefined;
  locationId?: string | undefined;
}

/**
 * The times someone can book this type at, soonest first. Of a type for
 * several people, that includes times already on the calendar with room left.
 * `moving` is an appointment whose own time counts as free because it is about to leave it.
 */
export async function openSlots(tx: Tx, type: TypeRow, query: SlotQuery, opts: { now: Date; moving?: string | undefined }): Promise<Slot[]> {
  const { now } = opts;
  if (query.to <= query.from) throw badRequest('"to" must be after "from"');
  if (query.to.getTime() - query.from.getTime() > MAX_RANGE_DAYS * DAY) throw badRequest(`Ask for at most ${MAX_RANGE_DAYS} days at a time`);
  const window = {
    from: Math.max(query.from.getTime(), now.getTime() + type.minNoticeMinutes * MINUTE),
    to: Math.min(query.to.getTime(), now.getTime() + type.bookingHorizonDays * DAY),
  };
  if (window.to <= window.from) return [];

  const active = await tx.select({ userId: coachProfiles.userId }).from(coachProfiles).where(eq(coachProfiles.active, true));
  const userIds = active.map((c) => c.userId).filter((id) => (!type.coachUserIds || type.coachUserIds.includes(id)) && (!query.coachUserId || query.coachUserId === id));
  const everywhere = await tx.select().from(locations);
  const places = everywhere.filter((l) => (!type.locationIds || type.locationIds.includes(l.id)) && (!query.locationId || query.locationId === l.id));
  if (!userIds.length || !places.length) return [];

  const slots: Slot[] = [];
  const clocks = new Map(places.map((l) => [l.id, clockOf(l.timezone)]));
  const reach = (type.durationMinutes + type.bufferBeforeMinutes + type.bufferAfterMinutes) * MINUTE;
  const calendars = await coachCalendars(tx, { userIds, places: everywhere, from: new Date(window.from - reach), to: new Date(window.to + reach) });
  for (const { userId, hasHours, hours, leave, busy } of calendars.values()) {
    if (!hasHours) continue;
    const taken = busy.filter((b) => b.id !== opts.moving);
    for (const { id: locationId } of places) {
      const working = subtract(hours.get(locationId)!, leave.get(locationId)!);
      for (const start of startsIn(working, taken, type, window, clocks.get(locationId)!)) {
        slots.push({ startsAt: new Date(start), endsAt: new Date(start + type.durationMinutes * MINUTE), coachUserId: userId, locationId, seatsLeft: type.capacity });
      }
    }
  }

  if (type.capacity > 1) {
    const shared = await tx
      .select({ appointment: appointments, booked: seatsTaken })
      .from(appointments)
      .where(
        and(
          eq(appointments.typeId, type.id),
          eq(appointments.status, 'scheduled'),
          gte(appointments.startsAt, new Date(window.from)),
          lt(appointments.startsAt, new Date(window.to)),
          inArray(appointments.coachUserId, userIds),
          inArray(appointments.locationId, places.map((l) => l.id)),
        ),
      )
      .orderBy(asc(appointments.startsAt));
    for (const { appointment: a, booked } of shared) {
      if (a.id === opts.moving || booked >= a.capacity) continue;
      slots.push({ startsAt: a.startsAt, endsAt: a.endsAt, coachUserId: a.coachUserId, locationId: a.locationId, seatsLeft: a.capacity - booked });
    }
  }
  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/** Places in an appointment that are taken. For a select list over `appointments`. */
export const seatsTaken = sql<number>`(select count(*)::int from appointment_bookings b where b.appointment_id = appointments.id and b.status <> 'canceled')`;

export const toSlot = (s: Slot) => ({ ...s, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString() });
