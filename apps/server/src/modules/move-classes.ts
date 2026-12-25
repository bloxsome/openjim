import { and, asc, eq, gt, inArray, isNotNull } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { checkins, classSeries, classSessions, locations } from '../db/schema.js';
import { localDate, zonedTimeToUtc } from '../lib/time.js';
import { coachesOfSessions, everyone, refuseAppointmentClash } from './coaching/assignments.js';

/**
 * Keep recurring classes at their local date and time when the time zone of their location changes. Call it before the
 * change is written, with the location locked, which keeps others from adding a series in the old zone meanwhile.
 *
 * What people were told about a class stays true, so nobody needs a message. Single classes and appointments were
 * entered as a moment and are left alone, and so is a class of a series
 * - that does not start when its series does: it was put there on purpose, or before classes moved along;
 * - that somebody has checked in to, because it is taking place;
 * - whose new time has passed: people booked on it could no longer cancel and would lose the credit.
 */
export async function moveClasses(tx: Tx, location: typeof locations.$inferSelect, timezone: string, now: Date): Promise<void> {
  // The job that generates classes holds the series, so whatever it is adding right now is seen here.
  const series = await tx.select().from(classSeries).where(eq(classSeries.locationId, location.id)).orderBy(asc(classSeries.id)).for('update');
  const startTimes = new Map(series.map((s) => [s.id, s.startTime]));
  // Canceled ones too: they say when the class would have been, and take up that time in the series.
  const sessions = await tx
    .select()
    .from(classSessions)
    .where(and(eq(classSessions.locationId, location.id), isNotNull(classSessions.seriesId), gt(classSessions.startsAt, now)))
    .orderBy(asc(classSessions.startsAt), asc(classSessions.id))
    .for('update');
  if (!sessions.length) return;
  const visited = await tx.selectDistinct({ id: checkins.sessionId }).from(checkins).where(inArray(checkins.sessionId, sessions.map((s) => s.id)));
  const attended = new Set(visited.map((v) => v.id));

  const slot = (s: { seriesId: string | null; startsAt: Date }) => `${s.seriesId} ${s.startsAt.getTime()}`;
  const staying = new Map<string, string>();
  const moved: typeof sessions = [];
  for (const s of sessions) {
    const at = (zone: string) => zonedTimeToUtc(localDate(s.startsAt, location.timezone), startTimes.get(s.seriesId!)!, zone);
    const startsAt = at(timezone);
    if (startsAt <= now || attended.has(s.id) || at(location.timezone).getTime() !== s.startsAt.getTime()) staying.set(slot(s), s.id);
    else if (startsAt.getTime() !== s.startsAt.getTime()) moved.push({ ...s, startsAt, endsAt: new Date(s.endsAt.getTime() + startsAt.getTime() - s.startsAt.getTime()) });
  }
  const coaches = await coachesOfSessions(tx, moved);
  await refuseAppointmentClash(tx, moved.flatMap((s) => (s.status === 'scheduled' ? everyone(coaches.get(s.id)!).map((userId) => ({ ...s, userId })) : [])));

  // A series has one class at a time. Across the date line classes move by a whole day, onto each other's times, so the
  // one whose new time is free goes first, and one that stays where another belongs becomes a single class.
  const before = new Map(sessions.map((s) => [s.id, s.startsAt]));
  if (moved.some((s) => s.startsAt > before.get(s.id)!)) moved.reverse();
  for (const s of moved) {
    const inTheWay = staying.get(slot(s));
    if (inTheWay) await tx.update(classSessions).set({ seriesId: null }).where(eq(classSessions.id, inTheWay));
    await tx.update(classSessions).set({ startsAt: s.startsAt, endsAt: s.endsAt }).where(eq(classSessions.id, s.id));
  }
}
