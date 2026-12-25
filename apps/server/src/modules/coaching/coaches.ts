import type { api } from '@openjim/contracts';
import { and, asc, eq, exists, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import {
  classTypes,
  coachClassTypes,
  coachDateHours,
  coachProfiles,
  coachQualifications,
  coachWeeklyHours,
  locations,
  orgMembers,
  users,
} from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { assertClassTypes } from '../schedule.service.js';

type Coach = z.infer<typeof api.Coach>;
type HourRange = z.infer<typeof api.HourRange>;

// Profiles ---------------------------------------------------------------------

export async function listCoaches(tx: Tx, userId?: string): Promise<Coach[]> {
  const only = userId ? eq(coachProfiles.userId, userId) : undefined;
  const rows = await tx
    .select({
      profile: coachProfiles,
      email: users.email,
      hasHours: sql<boolean>`${exists(tx.select({ one: coachWeeklyHours.weekday }).from(coachWeeklyHours).where(eq(coachWeeklyHours.userId, coachProfiles.userId)))}`,
    })
    .from(coachProfiles)
    .innerJoin(users, eq(users.id, coachProfiles.userId))
    .where(only)
    .orderBy(asc(coachProfiles.name), asc(coachProfiles.userId));
  const leads = await tx
    .select({ userId: coachClassTypes.userId, id: classTypes.id, name: classTypes.name })
    .from(coachClassTypes)
    .innerJoin(classTypes, eq(classTypes.id, coachClassTypes.classTypeId))
    .orderBy(asc(classTypes.name));
  const held = await tx
    .select({ q: coachQualifications, typeName: classTypes.name })
    .from(coachQualifications)
    .leftJoin(classTypes, eq(classTypes.id, coachQualifications.classTypeId))
    .orderBy(asc(coachQualifications.name), asc(coachQualifications.id));
  return rows.map(({ profile: p, email, hasHours }) => ({
    userId: p.userId,
    name: p.name,
    photoUrl: p.photoUrl,
    bio: p.bio,
    email,
    active: p.active,
    classTypes: p.allClassTypes ? null : leads.filter((l) => l.userId === p.userId).map(({ id, name }) => ({ id, name })),
    qualifications: held
      .filter(({ q }) => q.userId === p.userId)
      .map(({ q, typeName }) => ({ name: q.name, classType: q.classTypeId ? { id: q.classTypeId, name: typeName! } : null, expiresOn: q.expiresOn })),
    hasHours,
  }));
}

export async function getCoach(tx: Tx, userId: string): Promise<Coach> {
  const [coach] = await listCoaches(tx, userId);
  if (!coach) throw notFound('This person is not set up as a coach');
  return coach;
}

/** Create or replace a profile. Any staff member can be made a coach. */
export async function saveCoach(tx: Tx, orgId: string, userId: string, body: z.infer<typeof api.SaveCoachBody>): Promise<void> {
  const [staff] = await tx.select({ userId: orgMembers.userId }).from(orgMembers).where(eq(orgMembers.userId, userId));
  if (!staff) throw notFound('Staff member not found');
  const { classTypeIds, ...profile } = body;
  const set = { ...profile, bio: profile.bio || null, allClassTypes: classTypeIds === null };
  await tx.insert(coachProfiles).values({ orgId, userId, ...set }).onConflictDoUpdate({ target: [coachProfiles.orgId, coachProfiles.userId], set });
  const before = new Set((await tx.select().from(coachClassTypes).where(eq(coachClassTypes.userId, userId))).map((l) => l.classTypeId));
  const wanted = [...new Set(classTypeIds ?? [])];
  await assertClassTypes(tx, wanted.filter((id) => !before.has(id)));
  await tx.delete(coachClassTypes).where(eq(coachClassTypes.userId, userId));
  if (wanted.length) await tx.insert(coachClassTypes).values(wanted.map((classTypeId) => ({ orgId, userId, classTypeId })));
  await emit(tx, orgId, 'coach.updated', { userId, active: body.active });
}

export async function saveQualifications(tx: Tx, orgId: string, userId: string, body: z.infer<typeof api.SaveQualificationsBody>): Promise<void> {
  const before = await tx.select().from(coachQualifications).where(eq(coachQualifications.userId, userId));
  const typeIds = new Set(body.qualifications.flatMap((q) => q.classTypeId ?? []));
  await assertClassTypes(tx, [...typeIds].filter((id) => !before.some((q) => q.classTypeId === id)));
  await tx.delete(coachQualifications).where(eq(coachQualifications.userId, userId));
  if (body.qualifications.length) await tx.insert(coachQualifications).values(body.qualifications.map((q) => ({ orgId, userId, ...q })));
}

// Hours ------------------------------------------------------------------------

/** Sorted, with overlapping and touching ranges joined. Refuses one that ends before it starts, which is what an overnight range looks like. */
function tidy(ranges: HourRange[]): HourRange[] {
  const out: HourRange[] = [];
  for (const { startTime, endTime } of [...ranges].sort((a, b) => a.startTime.localeCompare(b.startTime))) {
    if (endTime <= startTime) {
      throw badRequest(`${startTime} to ${endTime} ends before it starts. For hours past midnight, end the first day at 24:00 and start the next at 00:00`);
    }
    const last = out.at(-1);
    if (last && startTime <= last.endTime) last.endTime = last.endTime > endTime ? last.endTime : endTime;
    else out.push({ startTime, endTime });
  }
  return out;
}

async function assertLocations(tx: Tx, ids: string[]): Promise<void> {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return;
  const found = await tx.select({ id: locations.id }).from(locations).where(inArray(locations.id, wanted));
  if (found.length !== wanted.length) throw badRequest('Unknown location');
}

export async function hoursOf(tx: Tx, userId: string): Promise<z.infer<typeof api.CoachHours>> {
  const weekly = await tx
    .select()
    .from(coachWeeklyHours)
    .where(eq(coachWeeklyHours.userId, userId))
    .orderBy(asc(coachWeeklyHours.locationId), asc(coachWeeklyHours.weekday), asc(coachWeeklyHours.startTime));
  // Dates gone by no longer matter to anyone.
  const dates = await tx
    .select()
    .from(coachDateHours)
    .where(and(eq(coachDateHours.userId, userId), sql`${coachDateHours.date} >= current_date - 1`))
    .orderBy(asc(coachDateHours.date), asc(coachDateHours.locationId));
  return {
    weekly: weekly.map(({ locationId, weekday, startTime, endTime }) => ({ locationId, weekday, startTime, endTime })),
    dates: dates.map(({ locationId, date, ranges }) => ({ locationId, date, ranges })),
  };
}

export async function saveWeeklyHours(tx: Tx, orgId: string, userId: string, weekly: z.infer<typeof api.SaveWeeklyHoursBody>['weekly']): Promise<void> {
  await assertLocations(tx, weekly.map((w) => w.locationId));
  const days = new Map<string, typeof weekly>();
  for (const w of weekly) days.set(`${w.locationId}:${w.weekday}`, [...(days.get(`${w.locationId}:${w.weekday}`) ?? []), w]);
  const rows = [...days.values()].flatMap((day) => tidy(day).map(({ startTime, endTime }) => ({ orgId, userId, locationId: day[0]!.locationId, weekday: day[0]!.weekday, startTime, endTime })));
  // Two saves at once would otherwise each delete what the other has not written yet.
  await tx.select({ userId: coachProfiles.userId }).from(coachProfiles).where(eq(coachProfiles.userId, userId)).for('update');
  await tx.delete(coachWeeklyHours).where(eq(coachWeeklyHours.userId, userId));
  if (rows.length) await tx.insert(coachWeeklyHours).values(rows);
}

export async function saveDateHours(tx: Tx, orgId: string, day: { userId: string; locationId: string; date: string }, given: HourRange[]): Promise<void> {
  await assertLocations(tx, [day.locationId]);
  const ranges = tidy(given);
  await tx
    .insert(coachDateHours)
    .values({ orgId, ...day, ranges })
    .onConflictDoUpdate({ target: [coachDateHours.orgId, coachDateHours.userId, coachDateHours.locationId, coachDateHours.date], set: { ranges } });
}

export const clearDateHours = (tx: Tx, userId: string, locationId: string, date: string) =>
  tx.delete(coachDateHours).where(and(eq(coachDateHours.userId, userId), eq(coachDateHours.locationId, locationId), eq(coachDateHours.date, date)));
