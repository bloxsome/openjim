import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Database, Tx } from '../../db/client.js';
import { broadcasts, messages, people } from '../../db/schema.js';
import type { EventSubscriber, SubscriberDeps } from '../../events/subscribers.js';
import { addressee, matches } from './audience.js';
import type { Messenger } from './messenger.js';

const BATCH = 200;

/** Cancel queued messages. One being sent right now is stopped by the messenger if it returns to the queue. */
export async function cancelQueued(tx: Tx, by: { broadcastId: string } | { automationId: string }, detail: string): Promise<void> {
  const where = 'broadcastId' in by ? eq(messages.broadcastId, by.broadcastId) : eq(messages.automationId, by.automationId);
  await tx.update(messages).set({ status: 'canceled', detail, finishedAt: new Date() }).where(and(where, eq(messages.status, 'queued')));
}

/**
 * Write a broadcast's messages, one batch per transaction. Each batch locks the broadcast and moves its cursor along with the
 * messages it wrote, so this can be interrupted, repeated or run by two workers at once, and a cancel takes effect after the
 * batch in progress.
 */
export async function prepareBroadcast({ db, messenger }: { db: Database; messenger: Messenger }, orgId: string, broadcastId: string): Promise<void> {
  const batch = () =>
    db.withOrg(orgId, async (tx) => {
      const [broadcast] = await tx.select().from(broadcasts).where(eq(broadcasts.id, broadcastId)).for('update');
      if (broadcast?.status !== 'preparing') return false;
      const group = await tx
        .select(addressee)
        .from(people)
        .where(
          and(
            matches(tx, broadcast.filter, broadcast.createdAt),
            // Compared in the database, whose clock is finer than a Date.
            sql`${people.createdAt} <= (select ${broadcasts.createdAt} from ${broadcasts} where ${broadcasts.id} = ${broadcast.id})`,
            broadcast.cursorPersonId ? gt(people.id, broadcast.cursorPersonId) : undefined,
          ),
        )
        .orderBy(asc(people.id))
        .limit(BATCH);
      if (group.length) await messenger.enqueueBroadcast(tx, broadcast, group);
      const more = group.length === BATCH;
      await tx
        .update(broadcasts)
        .set({ cursorPersonId: group.at(-1)?.id ?? broadcast.cursorPersonId, status: more ? 'preparing' : 'sending' })
        .where(eq(broadcasts.id, broadcast.id));
      return more;
    });
  while (await batch());
}

export const broadcastSubscriber = (deps: SubscriberDeps): EventSubscriber => ({
  name: 'broadcasts',
  events: ['broadcast.created'],
  handle: (event) => prepareBroadcast(deps, event.orgId, (event.payload as { broadcastId: string }).broadcastId),
});

/** Broadcasts nobody has finished preparing, e.g. because the worker's retries ran out during an outage. */
export const unprepared = (db: Database, before: Date) =>
  db.system
    .select({ id: broadcasts.id, orgId: broadcasts.orgId })
    .from(broadcasts)
    .where(and(eq(broadcasts.status, 'preparing'), sql`${broadcasts.createdAt} < ${before.toISOString()}::timestamptz`));

export async function skipReasons(tx: Tx, broadcastIds: string[]) {
  if (!broadcastIds.length) return [];
  return tx
    .select({ broadcastId: messages.broadcastId, reason: sql<string>`coalesce(${messages.detail}, '')`, count: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(inArray(messages.broadcastId, broadcastIds), eq(messages.status, 'skipped')))
    .groupBy(messages.broadcastId, messages.detail)
    .orderBy(sql`count(*) desc`);
}
