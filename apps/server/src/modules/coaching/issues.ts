import type { api } from '@openjim/contracts';
import { asc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { classTypes, coachClassTypes, coachProfiles, coachQualifications, locations } from '../../db/schema.js';
import { formatClock, formatDate, formatDates } from '../../lib/format.js';
import { localDate } from '../../lib/time.js';
import { coachCalendars, overlaps, type CalendarQuery, type Interval } from './availability.js';

export type CoachIssue = z.infer<typeof api.CoachIssue>;
export type CoachRole = z.infer<typeof api.CoachRole>;

/** A class as far as who can coach it is concerned. */
export interface Slot {
  /** The session, once there is one, so that it does not clash with itself. */
  id?: string;
  locationId: string;
  classTypeId: string | null;
  startsAt: Date;
  endsAt: Date;
}

const intervalOf = (s: Slot): Interval => ({ from: s.startsAt.getTime(), to: s.endsAt.getTime() });

/**
 * Prepare to judge coaches for classes in a stretch of time. The function
 * returned lists what speaks against a coach for one class; nothing means
 * qualified and free. Assistants may be learning, so for them only their time counts.
 */
export async function coachJudge(tx: Tx, query: CalendarQuery) {
  const profiles = await tx
    .select()
    .from(coachProfiles)
    .where(query.userIds ? inArray(coachProfiles.userId, query.userIds) : eq(coachProfiles.active, true))
    .orderBy(asc(coachProfiles.name));
  const userIds = query.userIds ?? profiles.map((p) => p.userId);
  const everywhere = await tx.select().from(locations);
  const calendars = await coachCalendars(tx, { ...query, userIds, places: everywhere });
  const leads = userIds.length ? await tx.select().from(coachClassTypes).where(inArray(coachClassTypes.userId, userIds)) : [];
  const held = userIds.length ? await tx.select().from(coachQualifications).where(inArray(coachQualifications.userId, userIds)) : [];
  const typeNames = new Map((await tx.select({ id: classTypes.id, name: classTypes.name }).from(classTypes)).map((t) => [t.id, t.name]));
  const places = new Map(everywhere.map((l) => [l.id, l]));
  const byId = new Map(profiles.map((p) => [p.userId, p]));

  function issues(userId: string, slot: Slot, role: CoachRole): CoachIssue[] {
    const profile = byId.get(userId);
    const calendar = calendars.get(userId);
    const place = places.get(slot.locationId);
    if (!profile?.active || !calendar || !place) return [{ kind: 'inactive', message: 'No longer coaching' }];
    const found: CoachIssue[] = [];
    const time = intervalOf(slot);

    if (role === 'lead') {
      if (slot.classTypeId && !profile.allClassTypes && !leads.some((l) => l.userId === userId && l.classTypeId === slot.classTypeId)) {
        found.push({ kind: 'not_qualified', message: `Does not lead ${typeNames.get(slot.classTypeId)}` });
      }
      const day = localDate(slot.startsAt, place.timezone);
      for (const q of held) {
        if (q.userId !== userId || (q.classTypeId && q.classTypeId !== slot.classTypeId) || !q.expiresOn || q.expiresOn >= day) continue;
        found.push({ kind: 'lapsed', message: `${q.name} is only valid until ${formatDate(q.expiresOn)}` });
      }
    }

    const away = calendar.leave.get(slot.locationId)!.filter((l) => overlaps(l, time));
    for (const l of away) found.push({ kind: 'on_leave', message: `On leave ${formatDates(l.startsOn, l.endsOn)}` });
    for (const b of calendar.busy) {
      if (b.id === slot.id || !overlaps(b, time)) continue;
      const [from, to] = [b.from, b.to].map((ms) => formatClock(new Date(ms), place.timezone));
      found.push({ kind: 'double_booked', message: `Already on ${b.label}, ${from} to ${to}` });
    }
    // Leave says it better than "outside their hours".
    if (!away.length && calendar.hasHours && !calendar.hours.get(slot.locationId)!.some((h) => h.from <= time.from && h.to >= time.to)) {
      found.push({ kind: 'unavailable', message: `Outside their hours at ${place.name}` });
    }
    return found;
  }
  return { profiles, calendars, issues };
}

/** The same problem on several classes is told once, with how many it affects. */
export function summarize(perSlot: CoachIssue[][]): CoachIssue[] {
  const counted = new Map<string, { issue: CoachIssue; count: number }>();
  for (const issue of perSlot.flat()) {
    const key = `${issue.kind}:${issue.message}`;
    const seen = counted.get(key);
    if (seen) seen.count += 1;
    else counted.set(key, { issue, count: 1 });
  }
  return [...counted.values()].map(({ issue, count }) => (perSlot.length > 1 ? { ...issue, message: `${issue.message} (${count} of ${perSlot.length} classes)` } : issue));
}

/** The stretch of time a list of classes covers; without any, no time at all. */
export function spanOf(slots: Slot[]): { from: Date; to: Date } {
  const from = slots.length ? Math.min(...slots.map((s) => s.startsAt.getTime())) : Date.now();
  return { from: new Date(from), to: new Date(Math.max(from, ...slots.map((s) => s.endsAt.getTime()))) };
}

/** Every active coach with what speaks against them for these classes, those with nothing first. */
export async function candidates(tx: Tx, slots: Slot[], role: CoachRole = 'lead') {
  const judge = await coachJudge(tx, spanOf(slots));
  return judge.profiles
    .map((p) => ({ userId: p.userId, name: p.name, issues: summarize(slots.map((s) => judge.issues(p.userId, s, role))) }))
    .sort((a, b) => Number(a.issues.length > 0) - Number(b.issues.length > 0));
}
