import { inArray, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { messages } from '../../db/schema.js';

const NONE = { pending: 0, sent: 0, delivered: 0, failed: 0, skipped: 0, canceled: 0 };
export type MessageCounts = typeof NONE;

/** What became of the messages of each broadcast or automation. `delivered` is part of `sent`. */
export async function countMessages(tx: Tx, by: 'broadcastId' | 'automationId', ids: string[]): Promise<(id: string) => MessageCounts> {
  if (!ids.length) return () => NONE;
  const n = (...statuses: string[]) => sql<number>`(count(*) filter (where ${inArray(messages.status, statuses as never)}))::int`;
  const rows = await tx
    .select({
      id: messages[by],
      pending: n('queued', 'sending'),
      sent: n('sent', 'delivered'),
      delivered: n('delivered'),
      failed: n('failed', 'bounced', 'complained'),
      skipped: n('skipped'),
      canceled: n('canceled'),
    })
    .from(messages)
    .where(inArray(messages[by], ids))
    .groupBy(messages[by]);
  const found = new Map(rows.map(({ id, ...counts }) => [id, counts]));
  return (id) => found.get(id) ?? NONE;
}
