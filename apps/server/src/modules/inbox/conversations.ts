import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.js';
import { conversationMessages, conversationNumbers, conversations, messages, orgMembers, people } from '../../db/schema.js';
import { notFound, personDeleted } from '../../lib/errors.js';
import { guardiansOf, isChild } from '../families/relations.js';
import { toE164 } from '../messaging/address.js';
import type { MessageRow } from '../messaging/messenger.js';

/**
 * Conversations and what is written in them. Whoever writes locks the conversation first, so that its messages, who has
 * read them and whether it is open agree. Before it come the people it is with, and then a number whose owner is asked for
 * or changes; of two conversations, the one with a person comes first. Whoever a conversation is or becomes assigned to is
 * locked before all of these, see `holdStaff`. Some callers are outside row-level security (reports from providers), so every
 * query names the gym.
 */

export type ConversationRow = typeof conversations.$inferSelect;
export type EntryRow = typeof conversationMessages.$inferSelect;
type NewEntry = Omit<typeof conversationMessages.$inferInsert, 'id' | 'orgId' | 'conversationId' | 'createdAt'>;

/** From one conversation. Nobody types this fast; a script does. */
export const MAX_PER_HOUR = 30;

const UNSEEN = /[\u202a-\u202e\u2066-\u2069]|(?![\n\t])\p{Cc}/gu;
/** What somebody sent, without characters that only disturb: control characters and those that reverse the order of what follows. */
export const tidy = (text: string, max: number): string => text.replace(/\r\n?/g, '\n').replace(UNSEEN, '').trim().slice(0, max).toWellFormed();

/**
 * Keep someone, and for a child also the guardians, who get what is for it, from deleting their account until what is
 * being written has been. That locks them first and then the conversation. False if they are gone.
 */
export async function lockPerson(tx: Tx, orgId: string, personId: string): Promise<boolean> {
  const ids = [personId, ...(await guardiansOf(tx, orgId, personId)).map((g) => g.id)];
  const rows = await tx
    .select({ id: people.id, deletedAt: people.deletedAt })
    .from(people)
    .where(and(eq(people.orgId, orgId), inArray(people.id, ids)))
    .orderBy(asc(people.id))
    .for('key share');
  return rows.some((p) => p.id === personId && !p.deletedAt);
}

/**
 * Keep someone on the staff until a conversation has been assigned to them. Before anything else is locked, as taking them
 * off the staff locks them first and then the conversations they have.
 */
export const holdStaff = async (tx: Tx, orgId: string, userId: string): Promise<void> =>
  void (await tx.select({ id: orgMembers.userId }).from(orgMembers).where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId))).for('key share'));

/** Whose number this is stays as it is until the transaction ends. */
export const lockNumber = async (tx: Tx, orgId: string, phone: string): Promise<void> =>
  void (await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`conversation-number:${orgId}:${phone}`}, 0))`));

/** Lock the conversation with a person or a number, which begins here if there is none. */
export async function openConversation(tx: Tx, orgId: string, who: { personId: string } | { phone: string }): Promise<ConversationRow> {
  if ('personId' in who && !(await lockPerson(tx, orgId, who.personId))) throw personDeleted();
  const mine = and(eq(conversations.orgId, orgId), 'personId' in who ? eq(conversations.personId, who.personId) : eq(conversations.phone, who.phone));
  for (;;) {
    const [found] = await tx.select().from(conversations).where(mine).for('update');
    if (found) return found;
    await tx.insert(conversations).values({ orgId, ...who }).onConflictDoNothing();
  }
}

export async function lockConversation(tx: Tx, orgId: string, id: string): Promise<ConversationRow> {
  const mine = and(eq(conversations.orgId, orgId), eq(conversations.id, id));
  const [seen] = await tx.select({ personId: conversations.personId }).from(conversations).where(mine);
  if (seen?.personId) await lockPerson(tx, orgId, seen.personId);
  const [found] = await tx.select().from(conversations).where(mine).for('update');
  if (!found) throw notFound('Conversation not found');
  return found;
}

const writtenAt = (entry: EntryRow) => sql`(select created_at from conversation_messages where id = ${entry.id})`;

/** Write into a locked conversation. Undefined if this was written before. `needsAnswer`: staff should see it. */
export async function addEntry(tx: Tx, conversation: ConversationRow, entry: NewEntry, { needsAnswer = false } = {}): Promise<EntryRow | undefined> {
  const [row] = await tx.insert(conversationMessages).values({ ...entry, orgId: conversation.orgId, conversationId: conversation.id }).onConflictDoNothing().returning();
  if (!row) return undefined;
  await tx
    .update(conversations)
    .set({
      lastMessageAt: writtenAt(row),
      ...(needsAnswer ? { status: 'open' as const, unreadSince: sql`coalesce(${conversations.unreadSince}, ${writtenAt(row)})` } : {}),
      ...(row.fromGym && row.channel === 'app' ? { memberUnreadSince: sql`coalesce(${conversations.memberUnreadSince}, ${writtenAt(row)})` } : {}),
    })
    .where(eq(conversations.id, conversation.id));
  return row;
}

/** Whether a conversation has had as much from the other side in the last hour as OpenJim keeps. Counts the one that is refused. */
export async function isFlooded(tx: Tx, conversation: ConversationRow): Promise<boolean> {
  const [recent] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(conversationMessages)
    .where(and(eq(conversationMessages.conversationId, conversation.id), eq(conversationMessages.fromGym, false), sql`${conversationMessages.createdAt} > now() - interval '1 hour'`));
  return recent!.n >= MAX_PER_HOUR;
}

/** Everything up to `entryId` has been seen by one side: what the gym has not read, or the member. */
export async function markRead(tx: Tx, conversation: ConversationRow, entryId: string, side: 'gym' | 'member'): Promise<void> {
  const next = sql`(
    select min(e.created_at) from conversation_messages e join conversation_messages seen on seen.id = ${entryId} and seen.conversation_id = e.conversation_id
    where e.conversation_id = ${conversation.id} and (e.created_at, e.id) > (seen.created_at, seen.id)
      and ${side === 'gym' ? sql`not e.from_gym` : sql`e.from_gym and e.channel = 'app'`})`;
  const field = side === 'gym' ? 'unreadSince' : 'memberUnreadSince';
  // An id from somewhere else says nothing about this conversation.
  const known = sql`exists (select 1 from conversation_messages where id = ${entryId} and conversation_id = ${conversation.id})`;
  await tx.update(conversations).set({ [field]: next }).where(and(eq(conversations.id, conversation.id), isNotNull(conversations[field]), known));
}

/** The text of a message as staff wrote it, without the footer every email gets. */
export function writtenText(m: Pick<MessageRow, 'channel' | 'bodyText'>): string {
  const footer = m.channel === 'email' ? m.bodyText.lastIndexOf('\n\n--\n\n') : -1;
  return footer < 0 ? m.bodyText : m.bodyText.slice(0, footer);
}

/** Put a text or email that staff wrote into the conversation with whom it is about. */
export async function addSent(tx: Tx, conversation: ConversationRow, m: MessageRow, request: { requestId?: string; requestHash?: string } = {}): Promise<EntryRow | undefined> {
  return addEntry(tx, conversation, {
    fromGym: true,
    channel: m.channel as 'email' | 'sms',
    subject: m.subject,
    body: writtenText(m),
    address: m.recipient,
    messageId: m.id,
    authorUserId: m.sentByUserId,
    forGuardians: conversation.personId !== null && m.personId !== conversation.personId,
    ...request,
  });
}

export interface NumberOwner {
  id: string;
  firstName: string;
  lastName: string;
}

/** Everyone at the gym with this number on their profile. Children are left out: what is for them goes to a guardian. */
export async function ownersOf(tx: Tx | Db, orgId: string, phone: string, countryCode: string): Promise<NumberOwner[]> {
  const rows = await tx
    .select({ id: people.id, firstName: people.firstName, lastName: people.lastName, phone: people.phone })
    .from(people)
    // Profiles hold numbers as somebody typed them. The last digits are the same however it is written.
    .where(and(eq(people.orgId, orgId), sql`right(regexp_replace(${people.phone}, '\\D', '', 'g'), 6) = ${phone.slice(-6)}`, sql`not ${isChild}`))
    .orderBy(people.createdAt, people.id);
  return rows.filter((p) => toE164(p.phone!, countryCode) === phone).map(({ phone: _, ...owner }) => owner);
}

/** What the notices to staff about something unread in a conversation have as their key, before the time since when. */
export const noticeKey = (conversationId: string) => `inbox.staff_notice:${conversationId}`;

/** The part of a key that says about what, in which conversation, something goes out once. */
export const unreadKey = (conversationId: string, since: Date) => `${conversationId}:${since.toISOString()}`;

const NOTIFICATION_KEY = /^inbox\.(staff|answer)_push:([0-9a-f-]{36}):(\d{4}-[^Z]+Z):/;

/** Whether a notification about something unread has nothing to say any more. False for any other notification. */
export async function isRead(db: Db, orgId: string, notificationKey: string): Promise<boolean> {
  const [, side, id, since] = NOTIFICATION_KEY.exec(notificationKey) ?? [];
  if (!id) return false;
  const [c] = await db.select().from(conversations).where(and(eq(conversations.orgId, orgId), eq(conversations.id, id)));
  const unread = side === 'staff' ? c?.unreadSince : c?.memberUnreadSince;
  return !unread || unread > new Date(since!);
}

/** Move the conversation with a number into the one with the person it belongs to. Both are locked. */
export async function mergeInto(tx: Tx, from: ConversationRow, into: ConversationRow): Promise<void> {
  // So that these are found when the person deletes their account: they name the number.
  await tx
    .update(messages)
    .set({ aboutPersonId: into.personId })
    .where(and(eq(messages.orgId, from.orgId), sql`starts_with(${messages.idempotencyKey}, ${`${noticeKey(from.id)}:`})`));
  await tx.update(conversationMessages).set({ conversationId: into.id }).where(eq(conversationMessages.conversationId, from.id));
  await tx.execute(sql`
    update conversations c set
      status = case when f.status = 'open' then 'open' else c.status end,
      assigned_user_id = coalesce(c.assigned_user_id, f.assigned_user_id),
      last_message_at = greatest(c.last_message_at, f.last_message_at),
      unread_since = least(c.unread_since, f.unread_since),
      dropped = c.dropped + f.dropped
    from conversations f where c.id = ${into.id} and f.id = ${from.id}`);
  await tx.delete(conversations).where(eq(conversations.id, from.id));
}

/** After messages have been taken out: when the last one was written, and since when one is unread, going by when that began in `unreadIn`. */
export async function recount(tx: Tx, id: string, unreadIn = id): Promise<void> {
  await tx.execute(sql`
    update conversations c set last_message_at = (select max(created_at) from conversation_messages where conversation_id = c.id),
      unread_since = (
        select min(created_at) from conversation_messages
        where conversation_id = c.id and not from_gym and created_at >= (select unread_since from conversations where id = ${unreadIn}))
    where c.id = ${id}`);
}

/** Undo a wrong link: what was written from and to a number goes back to a conversation of its own. */
export async function splitNumber(tx: Tx, from: ConversationRow, phone: string): Promise<ConversationRow> {
  await tx.delete(conversationNumbers).where(and(eq(conversationNumbers.orgId, from.orgId), eq(conversationNumbers.phone, phone)));
  const into = await openConversation(tx, from.orgId, { phone });
  await tx
    .update(conversationMessages)
    .set({ conversationId: into.id })
    .where(and(eq(conversationMessages.conversationId, from.id), eq(conversationMessages.channel, 'sms'), eq(conversationMessages.address, phone)));
  // The new one first: it needs to know since when the old one was unread.
  for (const id of [into.id, from.id]) await recount(tx, id, from.id);
  await tx.update(conversations).set({ status: 'open' }).where(eq(conversations.id, into.id));
  return into;
}
