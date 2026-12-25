import { inArray, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { messages } from '../../db/schema.js';

const NONE = { pending: 0, sent: 0, delivered: 0, failed: 0, skipped: 0, canceled: 0 };
export type MessageCounts = typeof NONE;

const inStatus = (...statuses: Array<(typeof messages.$inferSelect)['status']>) =>
  sql<number>`(count(*) filter (where ${inArray(messages.status, statuses)}))::int`;

/** What became of the messages of each broadcast or automation. `delivered` is part of `sent`. */
export async function countMessages(tx: Tx, by: 'broadcastId' | 'automationId', ids: string[]): Promise<(id: string) => MessageCounts> {
  if (!ids.length) return () => NONE;
  const rows = await tx
    .select({
      id: messages[by],
      pending: inStatus('queued', 'sending'),
      sent: inStatus('sent', 'delivered'),
      delivered: inStatus('delivered'),
      failed: inStatus('failed', 'bounced', 'complained'),
      skipped: inStatus('skipped'),
      canceled: inStatus('canceled'),
    })
    .from(messages)
    .where(inArray(messages[by], ids))
    .groupBy(messages[by]);
  const found = new Map(rows.map(({ id, ...counts }) => [id, counts]));
  return (id) => found.get(id) ?? NONE;
}
