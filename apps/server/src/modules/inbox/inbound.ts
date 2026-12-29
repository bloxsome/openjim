import type { InboundEmail, InboundEmailText, InboundSms } from '@openjim/provider-kit';
import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.js';
import { conversationMessages, conversationNumbers, conversations, messages, orgs } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { guardiansOf } from '../families/relations.js';
import { addEntry, isFlooded, lockNumber, lockPerson, openConversation, ownersOf, tidy, type ConversationRow, type EntryRow } from './conversations.js';

/** Takes in what people send by text and email. Runs outside row-level security, on reports whose signature was checked. */

/** Somebody who answers a text does so within this time. Later, the number itself says who writes. */
const ANSWERS_WITHIN = sql`now() - interval '30 days'`;
/** On the server's shared number, how long a gym that texted someone counts as one they may be writing to. */
const SHARED_WITHIN = sql`now() - interval '90 days'`;
/** From numbers a gym does not know, so that texts from ever new numbers cannot bury the inbox. */
const MAX_STRANGERS_PER_HOUR = 60;

const MAX_TEXT = 2000;
const MAX_EMAIL = 20_000;

const NOT_SENT = ['queued', 'skipped', 'canceled', 'failed'] as const;

/** Whom a text from this number is from, or the child it is about. Undefined when nobody at the gym is known by it, or several are. */
async function whoWrites(tx: Tx, orgId: string, phone: string, countryCode: string): Promise<string | undefined> {
  const [link] = await tx
    .select({ personId: conversationNumbers.personId })
    .from(conversationNumbers)
    .where(and(eq(conversationNumbers.orgId, orgId), eq(conversationNumbers.phone, phone)));
  const owners = (await ownersOf(tx, orgId, phone, countryCode)).map((o) => o.id);
  const known = new Set(link ? [...owners, link.personId] : owners);

  // Several people can share a number, and a guardian's is also the one for their children. An answer goes where the question was asked.
  const [asked] = await tx
    .select({ personId: conversations.personId })
    .from(messages)
    .innerJoin(conversationMessages, eq(conversationMessages.messageId, messages.id))
    .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channel, 'sms'),
        eq(messages.recipient, phone),
        gt(messages.createdAt, ANSWERS_WITHIN),
        notInArray(messages.status, [...NOT_SENT]),
        isNotNull(conversations.personId),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (asked?.personId && (known.has(asked.personId) || (await guardiansOf(tx, orgId, asked.personId)).some((g) => known.has(g.id)))) return asked.personId;
  return link?.personId ?? (owners.length === 1 ? owners[0] : undefined);
}

/** The conversation this number writes in, locked. Undefined when too many strangers write at once. */
async function conversationWith(tx: Tx, orgId: string, phone: string, countryCode: string): Promise<ConversationRow | undefined> {
  // Staff may be saying whose number it is at this moment.
  await lockNumber(tx, orgId, phone);
  for (;;) {
    const personId = await whoWrites(tx, orgId, phone, countryCode);
    if (!personId) break;
    if (await lockPerson(tx, orgId, personId)) return openConversation(tx, orgId, { personId });
    // They have just deleted their account, and the number is nobody's now.
  }
  const theirs = and(eq(conversations.orgId, orgId), isNotNull(conversations.phone));
  const [before] = await tx.select({ id: conversations.id }).from(conversations).where(and(theirs, eq(conversations.phone, phone)));
  if (!before) {
    const [recent] = await tx.select({ n: sql<number>`count(*)::int` }).from(conversations).where(and(theirs, sql`${conversations.createdAt} > now() - interval '1 hour'`));
    if (recent!.n >= MAX_STRANGERS_PER_HOUR) return undefined;
  }
  return openConversation(tx, orgId, { phone });
}

const received = (tx: Tx, orgId: string, conversation: ConversationRow | undefined, entry: Pick<EntryRow, 'channel' | 'body'>, from: string, needsAnswer: boolean) =>
  emit(tx, orgId, 'message.received', {
    personId: conversation?.personId ?? null,
    channel: entry.channel,
    from,
    body: entry.body.slice(0, MAX_TEXT),
    conversationId: conversation?.id ?? null,
    needsAnswer,
  });

/** Keep a message from the other side, unless there have been too many. */
async function take(tx: Tx, conversation: ConversationRow, entry: Omit<Parameters<typeof addEntry>[2], 'fromGym'>, needsAnswer: boolean): Promise<void> {
  if (await isFlooded(tx, conversation)) {
    await tx.update(conversations).set({ dropped: sql`${conversations.dropped} + 1` }).where(eq(conversations.id, conversation.id));
    return;
  }
  const row = await addEntry(tx, conversation, { ...entry, fromGym: false }, { needsAnswer });
  if (row) await received(tx, conversation.orgId, conversation, row, row.address ?? '', needsAnswer);
}

/** The words that can only mean "no more texts". People also write "Cancel" or "End" when they mean something else, and "Yes" to a question. */
const ONLY_A_KEYWORD = /^(stop|stopall|unsubscribe|start|unstop)$/i;

/** A text to a gym's number. A STOP or START has been acted on already. */
export async function takeText(tx: Tx, orgId: string, text: InboundSms, countryCode: string): Promise<void> {
  const body = tidy(text.body, MAX_TEXT);
  const entry = {
    channel: 'sms' as const,
    body,
    address: text.from,
    attachments: text.attachments ?? 0,
    note: text.keyword === 'stop' ? 'This word stops all texts to the number until it sends START.' : text.keyword === 'start' ? 'This word allows texts to the number again.' : null,
  };
  if (text.keyword && ONLY_A_KEYWORD.test(body)) {
    // Not a conversation: a campaign can bring in hundreds of these. In one that there is, staff should see why texts stopped.
    await lockNumber(tx, orgId, text.from);
    const writer = await whoWrites(tx, orgId, text.from, countryCode);
    const those = writer ? [writer] : (await ownersOf(tx, orgId, text.from, countryCode)).map((o) => o.id);
    const [there] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.orgId, orgId), or(eq(conversations.phone, text.from), inArray(conversations.personId, those))))
      // One that staff have only opened has no message yet.
      .orderBy(sql`${conversations.lastMessageAt} desc nulls last`)
      .limit(1);
    if (!there) return received(tx, orgId, undefined, entry, text.from, false);
    // They may be deleting their account just now.
    if (there.personId && !(await lockPerson(tx, orgId, there.personId))) return received(tx, orgId, undefined, entry, text.from, false);
    return take(tx, await openConversation(tx, orgId, there.personId ? { personId: there.personId } : { phone: text.from }), entry, false);
  }
  const conversation = await conversationWith(tx, orgId, text.from, countryCode);
  if (conversation) await take(tx, conversation, entry, true);
}

/**
 * Which gym a text to the server's shared number is for: the only one that has texted this person from it lately, or the
 * only one on the server. Between two nobody can tell, and a guess would show one gym what was written to the other.
 */
export async function gymMeant(tx: Tx, from: string): Promise<string | undefined> {
  const texted = await tx
    .selectDistinct({ orgId: messages.orgId })
    .from(messages)
    .where(
      and(
        eq(messages.channel, 'sms'),
        eq(messages.recipient, from),
        isNull(messages.senderOrgId),
        isNotNull(messages.orgId),
        gt(messages.createdAt, SHARED_WITHIN),
        notInArray(messages.status, [...NOT_SENT]),
      ),
    )
    .limit(2);
  const found = texted.length ? texted : await tx.select({ orgId: orgs.id }).from(orgs).limit(2);
  return found.length === 1 ? found[0]!.orgId! : undefined;
}

const REPLY_TO = /^reply\+([0-9a-f]{32})@/;

export const replyAddress = (token: string, domain: string): string => `reply+${token}@${domain}`;

/** The conversation whose secret address an email was sent to. `scope` is the gym whose account took it in, which can only reach its own. */
export async function conversationMeant(db: Db, email: InboundEmail, scope: string | null): Promise<ConversationRow | undefined> {
  for (const address of email.to) {
    const token = REPLY_TO.exec(address)?.[1];
    if (!token) continue;
    const [found] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.replyToken, token), scope === null ? undefined : eq(conversations.orgId, scope)));
    if (found) return found;
  }
  return undefined;
}

export async function takeEmail(tx: Tx, meant: ConversationRow, email: InboundEmail, content: InboundEmailText): Promise<void> {
  // It may have become part of another one since, and then its address is gone with it.
  const [conversation] = await tx.select().from(conversations).where(eq(conversations.id, meant.id)).for('update');
  if (!conversation) return;
  const notes = [content.problem, content.automatic ? 'Sent automatically by their email program.' : undefined].filter(Boolean);
  await take(
    tx,
    conversation,
    {
      channel: 'email',
      subject: tidy(email.subject, 250).replace(/\s+/g, ' ') || null,
      body: tidy(content.text ?? '', MAX_EMAIL),
      address: tidy(email.from, 320),
      attachments: email.attachments,
      note: notes.join(' ') || null,
    },
    // An out-of-office notice is no answer, and must not bring a conversation back that is done.
    !content.automatic,
  );
}
