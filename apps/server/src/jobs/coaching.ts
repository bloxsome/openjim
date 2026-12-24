import { and, eq, isNull, lte, or } from 'drizzle-orm';
import { classSessions, coverRequests } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { escalate } from '../modules/coaching/cover.js';
import type { ScheduledJob } from './index.js';

/** Tell managers about requests for cover nobody has accepted in time, and close those whose class has begun. */
const cover: ScheduledJob = {
  name: 'coaching.cover',
  cron: '*/5 * * * *',
  async run({ db, log }, now) {
    const due = await db.system
      .select({ id: coverRequests.id, orgId: coverRequests.orgId })
      .from(coverRequests)
      .innerJoin(classSessions, eq(classSessions.id, coverRequests.sessionId))
      .where(and(eq(coverRequests.status, 'open'), or(lte(classSessions.startsAt, now), and(isNull(coverRequests.escalatedAt), lte(coverRequests.respondBy, now)))));
    for (const { id, orgId } of due) {
      try {
        await db.withOrg(orgId, async (tx) => {
          // Someone accepting right now holds the request; whatever they leave is for the next run.
          const [row] = await tx
            .select()
            .from(coverRequests)
            .where(and(eq(coverRequests.id, id), eq(coverRequests.status, 'open')))
            .for('update', { skipLocked: true });
          if (!row) return;
          const [session] = await tx.select({ startsAt: classSessions.startsAt }).from(classSessions).where(eq(classSessions.id, row.sessionId));
          if (session!.startsAt > now) return escalate(tx, row, now);
          await tx.update(coverRequests).set({ status: 'expired', closedAt: now }).where(eq(coverRequests.id, id));
          await emit(tx, orgId, 'cover.closed', { coverId: id, sessionId: row.sessionId, userId: row.userId, status: 'expired' });
        });
      } catch (err) {
        log.error({ err, job: 'coaching.cover', id }, 'could not follow up a request for cover');
      }
    }
  },
};

export const coachingJobs: ScheduledJob[] = [cover];
