import type { EventPayload } from '@openjim/contracts';
import { and, count, eq, isNotNull, like, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { conversations, inboxNotices, messages, people } from '../../db/schema.js';
import type { EventSubscriber, SubscriberDeps } from '../../events/subscribers.js';
import { guardiansOf, nameOf } from '../families/relations.js';
import { writeToStaff } from '../messaging/staff.js';
import { lockPerson, unreadKey } from './conversations.js';
import { inboxStaff } from './thread.js';

/** Per gym, person and hour. When this many people write at once, the inbox says as much as more notices would. */
const MAX_NOTICES_PER_HOUR = 20;

const NOTICE = 'inbox.staff_notice';
const PUSH_KEY = 'inbox.staff_push';

const HOW: Record<string, string> = { sms: 'by text', email: 'by email', app: 'in the app' };

/**
 * Email and notifications about something unread, once until it is read: to staff when somebody writes, and to a member the
 * gym answered in the app. Staff have to ask for the email; a notification goes to phones that allow them, unless switched
 * off. The time since when it is unread is part of the key, so that a repeated or late event adds nothing.
 */
export function inboxMessages({ db, config, messenger }: SubscriberDeps): EventSubscriber {
  /** Whether so many notices went out in the last hour that more would not help. */
  async function enough(tx: Tx, key: string, readers: number): Promise<boolean> {
    const [sent] = await tx
      .select({ n: count() })
      .from(messages)
      .where(and(like(messages.idempotencyKey, `${key}:%`), sql`${messages.createdAt} > now() - interval '1 hour'`));
    return sent!.n >= MAX_NOTICES_PER_HOUR * readers;
  }

  /** To the phone of whoever it is assigned to, or else, also when that phone cannot be reached, of everyone who may answer. */
  async function notifyStaff(tx: Tx, orgId: string, c: typeof conversations.$inferSelect, channel: string, able: string[]): Promise<void> {
    if (!able.length || (await enough(tx, PUSH_KEY, able.length))) return;
    const notify = (userId: string) =>
      messenger.push.notify(tx, orgId, {
        to: { userId },
        kind: 'inbox',
        // Others can read a locked phone, so it does not say who wrote, or what.
        title: 'New message to the gym',
        body: `Somebody has written ${HOW[channel]}. Open it to read and answer.`,
        opens: { as: 'staff', to: 'conversation' },
        id: c.id,
        key: `${PUSH_KEY}:${unreadKey(c.id, c.unreadSince!)}`,
      });
    if (c.assignedUserId && able.includes(c.assignedUserId) && (await notify(c.assignedUserId))) return;
    for (const userId of able) if (userId !== c.assignedUserId) await notify(userId);
  }

  async function tellStaff(tx: Tx, orgId: string, { conversationId, personId, channel }: EventPayload<'message.received'>): Promise<void> {
    // Locked until it is written about them: whoever deletes their account at the same time has to find that.
    const [person] = personId ? await tx.select().from(people).where(eq(people.id, personId)).for('key share') : [];
    const [c] = await tx.select().from(conversations).where(and(eq(conversations.id, conversationId!), isNotNull(conversations.unreadSince)));
    if (!c) return;
    const readers = new Set((await inboxStaff(tx, orgId, 'inbox.read')).map((s) => s.userId));
    await notifyStaff(tx, orgId, c, channel, (await inboxStaff(tx, orgId, 'inbox.reply')).map((s) => s.userId).filter((id) => readers.has(id)));
    const wanting = (await tx.select().from(inboxNotices)).map((n) => n.userId).filter((id) => readers.has(id));
    if (!wanting.length) return;
    // If whoever it is assigned to does not want email, the others are told, so that it does not lie there.
    const told = c.assignedUserId && wanting.includes(c.assignedUserId) ? [c.assignedUserId] : wanting;
    if (await enough(tx, NOTICE, wanting.length)) return;
    await writeToStaff(messenger, tx, orgId, told, NOTICE, unreadKey(c.id, c.unreadSince!), {
      conversation: { with: person ? nameOf(person) : c.phone, how: HOW[channel] },
      link: { url: `${config.publicWebUrl}/inbox/${c.id}` },
    }, person ? { aboutPersonId: person.id } : {});
  }

  async function tellMember(tx: Tx, orgId: string, { conversationId, byUserId }: EventPayload<'conversation.answered'>): Promise<void> {
    const [c] = await tx.select().from(conversations).where(and(eq(conversations.id, conversationId), isNotNull(conversations.memberUnreadSince)));
    if (!c?.personId || !(await lockPerson(tx, orgId, c.personId))) return;
    // Every guardian who can read it, as any of them may have asked. For one without an account there is nothing to open.
    const guardians = await guardiansOf(tx, orgId, c.personId);
    const readers = guardians.length ? guardians.filter((g) => g.userId).map((g) => g.id) : [c.personId];
    for (const personId of readers) {
      await messenger.enqueue(tx, orgId, {
        template: { key: 'inbox.answer' },
        personId,
        aboutPersonId: c.personId,
        data: { link: { url: `${config.publicWebUrl}/member/messages` } },
        push: { byUserId },
        key: `inbox.answer:${unreadKey(c.id, c.memberUnreadSince!)}:${personId}`,
      });
    }
  }

  return {
    name: 'inbox-messages',
    events: ['message.received', 'conversation.answered'],
    async handle(event) {
      await db.withOrg(event.orgId, async (tx) => {
        if (event.type === 'message.received') {
          const payload = event.payload as EventPayload<'message.received'>;
          if (payload.needsAnswer) await tellStaff(tx, event.orgId, payload);
        } else {
          const payload = event.payload as EventPayload<'conversation.answered'>;
          if (payload.channel === 'app') await tellMember(tx, event.orgId, payload);
        }
      });
    },
  };
}
