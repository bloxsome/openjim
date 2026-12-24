import type { api } from '@openjim/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { checkins, documents, signatures } from '../../db/schema.js';
import { roster } from '../attendance.service.js';
import { stillCounts } from '../families/relations.js';
import { toSession, type SessionView } from '../schedule.service.js';
import { openCover } from './assignments.js';

/** A coach's own classes: their role, and whether they are looking for cover. */
export async function asMyClasses(tx: Tx, sessions: SessionView[], userId: string) {
  const covers = await openCover(tx, sessions, userId);
  return sessions.map((s) => ({
    ...toSession(s),
    role: s.coachUserId === userId ? ('lead' as const) : ('assistant' as const),
    cover: covers.get(s.id) ?? null,
  }));
}

/** The roster with what a coach should know before class: who is here for the first time, and who still has to sign something. */
export async function coachRoster(tx: Tx, session: SessionView): Promise<Array<z.infer<typeof api.CoachRosterEntry>>> {
  const entries = await roster(tx, session.id);
  const ids = entries.map((e) => e.personId);
  if (!ids.length) return [];
  const earlier = await tx
    .selectDistinct({ personId: checkins.personId })
    .from(checkins)
    .where(
      and(
        inArray(checkins.personId, ids),
        sql`${checkins.sessionId} is distinct from ${session.id}`,
        // Up to the end, so that open gym just before a first class counts as having been here.
        sql`${checkins.checkedInAt} < ${session.endsAt.toISOString()}::timestamptz`,
      ),
    );
  const known = new Set(earlier.map((c) => c.personId));
  const required = await tx
    .select({ id: documents.id, name: documents.name, version: documents.version })
    .from(documents)
    .where(and(eq(documents.required, true), eq(documents.active, true)))
    .orderBy(asc(documents.name));
  const signed = required.length
    ? await tx
        .select({ personId: signatures.personId, documentId: signatures.documentId, version: signatures.version })
        .from(signatures)
        .where(and(inArray(signatures.personId, ids), inArray(signatures.documentId, required.map((d) => d.id)), stillCounts))
    : [];
  return entries.map((e) => ({
    ...e,
    isNew: !known.has(e.personId),
    unsigned: required.filter((d) => !signed.some((s) => s.personId === e.personId && s.documentId === d.id && s.version === d.version)).map((d) => d.name),
  }));
}
