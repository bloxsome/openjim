import type { api } from '@openjim/contracts';
import { and, asc, desc, eq, exists, inArray, isNull, or } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { classSessions, coachProfiles, coverInvitations, coverRequests, locations } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { lockSession } from '../schedule.service.js';
import { coachesOfSession, everyone, lockCoaches, roleIn, setSessionCoaches } from './assignments.js';
import { candidates, coachJudge, spanOf } from './issues.js';

/**
 * Finding cover: every colleague who is qualified and free is asked, and the
 * first to accept takes the class. The session is locked before the request,
 * as everywhere, so two people accepting at once are taken one after the other.
 */

export type CoverRow = typeof coverRequests.$inferSelect;

const DEFAULT_WAIT_MS = 24 * 3_600_000;

/** Tell managers that nobody has taken it. Once per request; the request stays open. */
export async function escalate(tx: Tx, cover: CoverRow, now: Date): Promise<void> {
  if (cover.escalatedAt) return;
  await tx.update(coverRequests).set({ escalatedAt: now }).where(eq(coverRequests.id, cover.id));
  await emit(tx, cover.orgId, 'cover.unanswered', { coverId: cover.id, sessionId: cover.sessionId, userId: cover.userId });
}

export async function requestCover(
  tx: Tx,
  input: { sessionId: string; userId: string; requestedBy: string; requestId: string; note?: string | undefined; respondBy?: Date | undefined },
  now: Date,
): Promise<string> {
  const session = await lockSession(tx, input.sessionId);
  if (!session) throw notFound('Class not found');
  const [earlier] = await tx.select().from(coverRequests).where(eq(coverRequests.requestId, input.requestId));
  const hash = requestHash({ userId: input.userId, note: input.note || null, respondBy: input.respondBy });
  if (earlier) {
    if (earlier.sessionId !== session.id) throw conflict('This request id was already used for something else');
    assertSameRequest(earlier, hash);
    return earlier.id;
  }
  if (session.status === 'canceled') throw conflict('This class has been canceled');
  if (session.startsAt <= now) throw conflict('This class has already begun');
  const coaches = await coachesOfSession(tx, session);
  if (!everyone(coaches).includes(input.userId)) throw conflict('Only someone who coaches this class can be covered');
  const [open] = await tx
    .select({ id: coverRequests.id })
    .from(coverRequests)
    .where(and(eq(coverRequests.sessionId, session.id), eq(coverRequests.userId, input.userId), eq(coverRequests.status, 'open')));
  if (open) throw conflict('Cover has already been asked for');

  const untilClass = session.startsAt.getTime() - now.getTime();
  const respondBy = input.respondBy ?? new Date(now.getTime() + Math.min(DEFAULT_WAIT_MS, untilClass / 2));
  if (respondBy <= now || respondBy > session.startsAt) throw badRequest('Choose a time to hear back by that is between now and the start of the class');

  const [cover] = await tx
    .insert(coverRequests)
    .values({
      orgId: session.orgId,
      sessionId: session.id,
      userId: input.userId,
      role: roleIn(coaches, input.userId),
      requestedBy: input.requestedBy,
      note: input.note || null,
      respondBy,
      requestId: input.requestId,
      requestHash: hash,
    })
    .returning();
  const askable = (await candidates(tx, [session], cover!.role)).filter((c) => !c.issues.length && !everyone(coaches).includes(c.userId));
  if (askable.length) await tx.insert(coverInvitations).values(askable.map((c) => ({ orgId: session.orgId, coverId: cover!.id, userId: c.userId })));
  await emit(tx, session.orgId, 'cover.requested', { coverId: cover!.id, sessionId: session.id, userId: input.userId });
  if (!askable.length) await escalate(tx, cover!, now);
  return cover!.id;
}

/** Lock a request and the class it is for. */
async function lockCover(tx: Tx, coverId: string) {
  const [found] = await tx.select({ sessionId: coverRequests.sessionId }).from(coverRequests).where(eq(coverRequests.id, coverId));
  if (!found) throw notFound('Request for cover not found');
  const session = (await lockSession(tx, found.sessionId))!;
  const [cover] = await tx.select().from(coverRequests).where(eq(coverRequests.id, coverId)).for('update');
  return { session, cover: cover! };
}

async function assertAsked(tx: Tx, coverId: string, userId: string): Promise<void> {
  const [asked] = await tx
    .select({ userId: coverInvitations.userId })
    .from(coverInvitations)
    .where(and(eq(coverInvitations.coverId, coverId), eq(coverInvitations.userId, userId)));
  if (!asked) throw notFound('Request for cover not found');
}

const answer = (tx: Tx, coverId: string, userId: string, given: 'accepted' | 'declined', now: Date) =>
  tx
    .update(coverInvitations)
    .set({ answer: given, answeredAt: now })
    .where(and(eq(coverInvitations.coverId, coverId), eq(coverInvitations.userId, userId)));

export async function acceptCover(tx: Tx, coverId: string, userId: string, now: Date): Promise<void> {
  const { session, cover } = await lockCover(tx, coverId);
  await assertAsked(tx, coverId, userId);
  if (cover.status === 'filled' && cover.acceptedBy === userId) return;
  if (cover.status === 'filled') throw new HttpError(409, 'cover_taken', 'Someone else has already taken this class');
  if (cover.status !== 'open') throw conflict('This class no longer needs cover');
  if (session.startsAt <= now) throw conflict('This class has already begun');

  await lockCoaches(tx, [userId]);
  const coaches = await coachesOfSession(tx, session);
  if (everyone(coaches).includes(userId)) throw conflict('You already coach this class');
  // Their own hours are theirs to stretch; the rest may have changed since they were asked.
  const judge = await coachJudge(tx, { ...spanOf([session]), userIds: [userId] });
  const against = judge.issues(userId, session, cover.role).filter((i) => i.kind !== 'unavailable');
  if (against.length) throw new HttpError(409, 'coach_issues', `You cannot take this class: ${against.map((i) => i.message).join(', ')}`);

  await tx.update(coverRequests).set({ status: 'filled', acceptedBy: userId, closedAt: now }).where(eq(coverRequests.id, coverId));
  await answer(tx, coverId, userId, 'accepted', now);
  await setSessionCoaches(
    tx,
    session,
    {
      coachUserId: coaches.coachUserId === cover.userId ? userId : coaches.coachUserId,
      assistantUserIds: coaches.assistantUserIds.map((id) => (id === cover.userId ? userId : id)),
    },
    userId,
    now,
  );
  await emit(tx, session.orgId, 'cover.accepted', { coverId, sessionId: session.id, userId: cover.userId, acceptedBy: userId });
}

export async function declineCover(tx: Tx, coverId: string, userId: string, now: Date): Promise<void> {
  const { cover } = await lockCover(tx, coverId);
  await assertAsked(tx, coverId, userId);
  if (cover.status !== 'open') return;
  await answer(tx, coverId, userId, 'declined', now);
  const [waiting] = await tx
    .select({ userId: coverInvitations.userId })
    .from(coverInvitations)
    .where(and(eq(coverInvitations.coverId, coverId), isNull(coverInvitations.answer)))
    .limit(1);
  // No use in waiting once everybody has said no.
  if (!waiting) await escalate(tx, cover, now);
}

/** Withdraw a request: the coach keeps the class. */
export async function cancelCover(tx: Tx, coverId: string, by: { userId: string; manager: boolean }, now: Date): Promise<void> {
  const { cover } = await lockCover(tx, coverId);
  if (!by.manager && by.userId !== cover.userId) throw notFound('Request for cover not found');
  if (cover.status === 'canceled') return;
  if (cover.status === 'filled') throw conflict('Someone has already taken this class');
  await tx.update(coverRequests).set({ status: 'canceled', closedAt: now }).where(eq(coverRequests.id, coverId));
  await emit(tx, cover.orgId, 'cover.closed', { coverId, sessionId: cover.sessionId, userId: cover.userId, status: 'canceled' });
}

type CoverView = z.infer<typeof api.CoverRequest>;

/** Requests as the caller may see them: a manager all of them; a coach their own and those they were asked about. */
export async function listCover(
  tx: Tx,
  viewer: { userId: string; manager: boolean },
  query: { id?: string; status?: CoverRow['status'] | undefined; mine?: boolean },
): Promise<CoverView[]> {
  const asked = tx
    .select({ one: coverInvitations.userId })
    .from(coverInvitations)
    .where(and(eq(coverInvitations.coverId, coverRequests.id), eq(coverInvitations.userId, viewer.userId)));
  const rows = await tx
    .select({ cover: coverRequests, session: classSessions, location: { name: locations.name, timezone: locations.timezone } })
    .from(coverRequests)
    .innerJoin(classSessions, eq(classSessions.id, coverRequests.sessionId))
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .where(
      and(
        query.id ? eq(coverRequests.id, query.id) : undefined,
        query.status ? eq(coverRequests.status, query.status) : undefined,
        viewer.manager && !query.mine ? undefined : or(eq(coverRequests.userId, viewer.userId), exists(asked)),
      ),
    )
    .orderBy(desc(classSessions.startsAt), asc(coverRequests.id))
    .limit(200);
  const invited = rows.length
    ? await tx.select().from(coverInvitations).where(inArray(coverInvitations.coverId, rows.map((r) => r.cover.id)))
    : [];
  const names = new Map((await tx.select({ userId: coachProfiles.userId, name: coachProfiles.name }).from(coachProfiles)).map((c) => [c.userId, c.name]));
  const person = (userId: string) => ({ userId, name: names.get(userId) ?? 'Someone' });
  return rows.map(({ cover, session, location }) => {
    const seesAll = viewer.manager || cover.userId === viewer.userId;
    return {
      id: cover.id,
      status: cover.status,
      session: { id: session.id, name: session.name, startsAt: session.startsAt.toISOString(), endsAt: session.endsAt.toISOString(), location: location.name, timezone: location.timezone },
      role: cover.role,
      coach: person(cover.userId),
      note: cover.note,
      respondBy: cover.respondBy.toISOString(),
      escalated: cover.escalatedAt !== null,
      acceptedBy: cover.acceptedBy ? person(cover.acceptedBy) : null,
      asked: invited
        .filter((i) => i.coverId === cover.id && (seesAll || i.userId === viewer.userId))
        .map((i) => ({ ...person(i.userId), answer: i.answer }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      createdAt: cover.createdAt.toISOString(),
    };
  });
}
