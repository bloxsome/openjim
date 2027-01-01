import { parseEventPayload, type DomainEvent, type EventPayload, type EventType } from '@openjim/contracts';
import { asc, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { outboxEvents } from '../db/schema.js';

/**
 * Record a domain event in the same transaction as the state change it
 * describes. If the transaction rolls back, the event never existed; if it
 * commits, the relay will deliver it at least once.
 */
export async function emit<T extends EventType>(tx: Tx | Db, orgId: string, type: T, payload: EventPayload<T>): Promise<void> {
  await emitAll(tx, orgId, type, [payload]);
}

/** Record the same thing happening to several, such as everyone booked into a class that is canceled. */
export async function emitAll<T extends EventType>(tx: Tx | Db, orgId: string, type: T, payloads: Array<EventPayload<T>>): Promise<void> {
  if (payloads.length) await tx.insert(outboxEvents).values(payloads.map((payload) => ({ orgId, type, payload: parseEventPayload(type, payload) })));
}

export type EventSink = (event: DomainEvent) => Promise<void>;

/**
 * Move a batch of undelivered events to `sink` and mark them dispatched.
 * Rows are locked with SKIP LOCKED so several workers can relay concurrently.
 * Delivery is at-least-once: subscribers must be idempotent on event.id.
 */
export async function relayOutbox(db: Db, sink: EventSink, batchSize = 100): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(outboxEvents)
      .where(isNull(outboxEvents.dispatchedAt))
      .orderBy(asc(outboxEvents.occurredAt))
      .limit(batchSize)
      .for('update', { skipLocked: true });
    if (rows.length === 0) return 0;
    for (const row of rows) {
      await sink({
        id: row.id,
        type: row.type,
        orgId: row.orgId,
        occurredAt: row.occurredAt.toISOString(),
        payload: row.payload,
      });
    }
    await tx
      .update(outboxEvents)
      .set({ dispatchedAt: sql`now()` })
      .where(inArray(outboxEvents.id, rows.map((r) => r.id)));
    return rows.length;
  });
}
