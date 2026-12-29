import type { DomainEvent, EventPayload, EventType } from '@openjim/contracts';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import {
  classSeries,
  classSessionAssistants,
  classSessions,
  coachProfiles,
  coachTimeOff,
  coverInvitations,
  coverRequests,
  locations,
} from '../../db/schema.js';
import type { EventSubscriber, SubscriberDeps } from '../../events/subscribers.js';
import { formatClock, formatDates, formatDay } from '../../lib/format.js';
import { staffWith, writeToStaff } from '../messaging/staff.js';
import { isCoachOf } from '../schedule.service.js';
import { affectedAppointments, affectedClasses } from './time-off.js';

type Handlers = { [T in EventType]?: (event: DomainEvent, payload: EventPayload<T>) => Promise<void> };

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const listOf = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''));

const nameOf = async (tx: Tx, userId: string) => (await tx.select({ name: coachProfiles.name }).from(coachProfiles).where(eq(coachProfiles.userId, userId)))[0]?.name ?? 'A coach';

/** The classes of these that have not begun, with where they are, soonest first. */
const upcoming = (tx: Tx, sessionIds: string[]) =>
  tx
    .select({ session: classSessions, location: { name: locations.name, timezone: locations.timezone } })
    .from(classSessions)
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .where(and(inArray(classSessions.id, sessionIds), sql`${classSessions.startsAt} > now()`))
    .orderBy(asc(classSessions.startsAt));

type Upcoming = Awaited<ReturnType<typeof upcoming>>[number];

/** The first of some classes with its day and time, or the pattern of all `count` of them. */
async function describe(tx: Tx, { session, location }: Upcoming, count: number) {
  const day = formatDay(session.startsAt, location.timezone);
  const time = formatClock(session.startsAt, location.timezone);
  let when = `${day} at ${time}`;
  if (count > 1) {
    const [series] = session.seriesId ? await tx.select().from(classSeries).where(eq(classSeries.id, session.seriesId)) : [];
    const days = series ? listOf([...series.weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => WEEKDAYS[d]!)) : '';
    when = days ? `every ${days} at ${time}, from ${day}` : `${count} classes from ${day}`;
  }
  return { class: { name: session.name, when, location: location.name } };
}

async function loadCover(tx: Tx, coverId: string) {
  const [cover] = await tx.select().from(coverRequests).where(eq(coverRequests.id, coverId));
  const [first] = cover ? await upcoming(tx, [cover.sessionId]) : [];
  if (!cover || !first) return;
  return { cover, push: { id: cover.sessionId, until: first.session.startsAt }, data: { ...(await describe(tx, first, 1)), cover: { coach: await nameOf(tx, cover.userId), by: cover.acceptedBy ? await nameOf(tx, cover.acceptedBy) : '' } } };
}

/** Whether they are off this class because someone covers for them, which they hear about separately. */
const covered = async (tx: Tx, orgId: string, p: EventPayload<'coaching.changed'>, userId: string): Promise<boolean> =>
  p.byUserId !== null &&
  (
    await tx
      .select({ id: coverRequests.id })
      .from(coverRequests)
      .where(
        and(
          eq(coverRequests.orgId, orgId),
          inArray(coverRequests.sessionId, p.sessionIds),
          eq(coverRequests.userId, userId),
          eq(coverRequests.status, 'filled'),
          eq(coverRequests.acceptedBy, p.byUserId),
        ),
      )
  ).length > 0;

const counted = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);

/**
 * Messages to coaches and managers. Like the ones to members, each has a key
 * made from the fact it announces and is sent only while its news is still
 * true. The reasons people give for being away stay out of them: messages are
 * kept in a log that more staff can read than should.
 */
export function coachMessages({ db, config, messenger }: SubscriberDeps): EventSubscriber {
  const link = (path: string) => ({ link: { url: `${config.publicWebUrl}${path}` } });

  const send = writeToStaff.bind(null, messenger);

  const handlers: Handlers = {
    'coaching.changed': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const classes = (await upcoming(tx, p.sessionIds)).filter((c) => c.session.status === 'scheduled');
        const [first] = classes;
        if (!first) return;
        const data = await describe(tx, first, classes.length);
        const push = { until: classes.at(-1)!.session.startsAt };
        const assigned = async (userId: string) => (await tx.select({ id: classSessions.id }).from(classSessions).where(and(eq(classSessions.id, first.session.id), isCoachOf(userId)))).length > 0;
        // Nobody needs to be told what they did themselves.
        for (const userId of p.added) if (userId !== p.byUserId && (await assigned(userId))) await send(tx, event.orgId, [userId], 'coach.assigned', event.id, { ...data, ...link('/coaching') }, { push });
        for (const userId of p.removed) if (userId !== p.byUserId && !(await assigned(userId)) && !(await covered(tx, event.orgId, p, userId))) await send(tx, event.orgId, [userId], 'coach.unassigned', event.id, { ...data, ...link('/coaching') }, { push });
      }),

    'class_session.canceled': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const [canceled] = await tx.select().from(classSessions).where(eq(classSessions.id, p.sessionId));
        if (canceled?.status !== 'canceled') return;
        // Ending a recurring class cancels many sessions in one go, which is one piece of news.
        const together = canceled.seriesId
          ? (await tx.select({ id: classSessions.id }).from(classSessions).where(and(eq(classSessions.seriesId, canceled.seriesId), eq(classSessions.canceledAt, canceled.canceledAt!)))).map((s) => s.id)
          : [canceled.id];
        const classes = await upcoming(tx, together);
        if (!classes.length) return;
        const assistants = await tx.select().from(classSessionAssistants).where(inArray(classSessionAssistants.sessionId, together));
        for (const userId of new Set([...classes.flatMap((c) => c.session.coachUserId ?? []), ...assistants.map((a) => a.userId)])) {
          const theirs = classes.filter((c) => c.session.coachUserId === userId || assistants.some((a) => a.userId === userId && a.sessionId === c.session.id));
          const [first] = theirs;
          if (!first) continue;
          await send(tx, event.orgId, [userId], 'coach.class_canceled', `${canceled.seriesId ?? canceled.id}:${canceled.canceledAt!.toISOString()}`, { ...(await describe(tx, first, theirs.length)), ...link('/coaching') }, { push: { until: theirs.at(-1)!.session.startsAt } });
        }
      }),

    'cover.requested': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const found = await loadCover(tx, p.coverId);
        if (found?.cover.status !== 'open') return;
        const asked = await tx.select({ userId: coverInvitations.userId }).from(coverInvitations).where(and(eq(coverInvitations.coverId, p.coverId), isNull(coverInvitations.answer)));
        await send(tx, event.orgId, asked.map((a) => a.userId), 'cover.requested', p.coverId, { ...found.data, ...link('/coaching?tab=cover') }, { push: found.push });
      }),

    'cover.accepted': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const found = await loadCover(tx, p.coverId);
        if (found?.cover.status !== 'filled') return;
        const { cover } = found;
        // Managers who were told that nobody had accepted also hear that somebody has.
        const told = [cover.userId, ...(cover.requestedBy ? [cover.requestedBy] : []), ...(cover.escalatedAt ? await staffWith(tx, 'schedule.manage') : [])];
        await send(tx, event.orgId, told.filter((id) => id !== p.acceptedBy), 'cover.accepted', p.coverId, { ...found.data, ...link('/coaching') }, { push: found.push });
      }),

    'cover.unanswered': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const found = await loadCover(tx, p.coverId);
        if (found?.cover.status !== 'open') return;
        await send(tx, event.orgId, [...(await staffWith(tx, 'schedule.manage')), found.cover.userId], 'cover.unanswered', p.coverId, { ...found.data, ...link(`/schedule/sessions/${p.sessionId}`) }, { push: found.push });
      }),

    'time_off.requested': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const [row] = await tx.select().from(coachTimeOff).where(eq(coachTimeOff.id, p.timeOffId));
        if (row?.status !== 'requested') return;
        const busy = [
          ...counted((await affectedClasses(tx, row, new Date())).length, 'class', 'classes'),
          ...counted((await affectedAppointments(tx, row, new Date())).length, 'appointment', 'appointments'),
        ];
        const classes = `They have ${busy.length ? listOf(busy) : 'no classes or appointments'} in that time.`;
        const managers = (await staffWith(tx, 'coach.manage')).filter((id) => id !== p.userId);
        await send(tx, event.orgId, managers, 'time_off.requested', row.id, { timeOff: { coach: await nameOf(tx, p.userId), dates: formatDates(row.startsOn, row.endsOn), classes }, ...link('/coaches?tab=time-off') });
      }),

    'time_off.decided': (event, p) =>
      db.withOrg(event.orgId, async (tx) => {
        const [row] = await tx.select().from(coachTimeOff).where(eq(coachTimeOff.id, p.timeOffId));
        if (row?.status !== (p.approved ? 'approved' : 'declined') || row.decidedBy === row.userId) return;
        await send(tx, event.orgId, [row.userId], 'time_off.decided', row.id, { timeOff: { dates: formatDates(row.startsOn, row.endsOn), answer: p.approved ? 'approved' : 'declined' }, ...link('/coaching?tab=time') });
      }),
  };

  return {
    name: 'coach-messages',
    events: Object.keys(handlers) as EventType[],
    async handle(event) {
      const handler = handlers[event.type] as ((event: DomainEvent, payload: DomainEvent['payload']) => Promise<void>) | undefined;
      await handler?.(event, event.payload);
    },
  };
}
