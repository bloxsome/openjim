import { lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { sessions } from '../db/schema.js';
import type { ScheduledJob } from './index.js';

/** How long the record of what happened is kept. It answers questions about past bookings, changes and payments. */
const KEEP_EVENTS_DAYS = 365;

const DAY_MS = 86_400_000;
/** Few enough that a table that has never been cleaned up does not become one long transaction. */
const BATCH = 5000;

/**
 * Delete events that happened before `before`. Two kinds stay, however old:
 * those not delivered yet, and the last one before then that says what someone's status
 * was, because an automation for new members compares the next one with it (see `isTrigger` in automations.ts).
 */
async function deleteEvents(db: Db, before: Date): Promise<number> {
  const old = sql`${before.toISOString()}::timestamptz`;
  let deleted = 0;
  for (;;) {
    const { rowCount } = await db.execute(sql`
      delete from outbox_events where id in (
        select e.id from outbox_events e
        where e.occurred_at < ${old} and e.dispatched_at is not null
          and (e.type not in ('person.created', 'person.updated') or exists (
            select 1 from outbox_events n
            where n.payload ->> 'personId' = e.payload ->> 'personId' and n.type in ('person.created', 'person.updated')
              and n.occurred_at < ${old} and (n.occurred_at, n.id) > (e.occurred_at, e.id)))
        limit ${BATCH})`);
    deleted += rowCount ?? 0;
    if (!rowCount || rowCount < BATCH) return deleted;
  }
}

export const cleanupJobs: ScheduledJob[] = [
  {
    name: 'cleanup.daily',
    cron: '50 2 * * *',
    async run({ db, log }, now) {
      const events = await deleteEvents(db.system, new Date(now.getTime() - KEEP_EVENTS_DAYS * DAY_MS));
      const { rowCount } = await db.system.delete(sessions).where(lt(sessions.expiresAt, now));
      log.info({ events, sessions: rowCount ?? 0 }, 'cleanup.daily finished');
    },
  },
];
