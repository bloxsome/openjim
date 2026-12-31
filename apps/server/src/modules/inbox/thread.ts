import type { api } from '@openjim/contracts';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { conversationMessages, conversationNumbers, conversations, messages, orgMembers, people, roles, users } from '../../db/schema.js';
import { guardiansOf, nameOf } from '../families/relations.js';
import { afterQuietHours } from '../messaging/address.js';
import { SYSTEM_TEMPLATES } from '../messaging/catalogue.js';
import type { Messenger } from '../messaging/messenger.js';
import type { OrgContext } from '../messaging/sender.js';
import { ownersOf, type ConversationRow } from './conversations.js';

/** What staff see of the inbox. */

type Summary = z.infer<typeof api.ConversationSummary>;
type Thread = z.infer<typeof api.Thread>;
type ThreadItem = z.infer<typeof api.ThreadItem>;
type ReplyChannel = z.infer<typeof api.ReplyChannel>;
type PersonRow = typeof people.$inferSelect;

const PAGE = 50;
const EXCERPT = 120;

/** Staff who may answer, or all who may read. */
export async function inboxStaff(tx: Tx, orgId: string, permission: 'inbox.read' | 'inbox.reply'): Promise<Array<{ userId: string; name: string }>> {
  return tx
    .select({ userId: users.id, name: users.name })
    .from(orgMembers)
    .innerJoin(roles, eq(roles.id, orgMembers.roleId))
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(and(eq(orgMembers.orgId, orgId), or(eq(roles.isOwner, true), sql`${permission} = any(${roles.permissions})`)))
    .orderBy(asc(users.name), asc(users.id));
}

const written = isNotNull(conversations.lastMessageAt);

export async function countUnread(tx: Tx): Promise<number> {
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(conversations).where(and(written, isNotNull(conversations.unreadSince)));
  return row!.n;
}

function matching(q: string): SQL | undefined {
  // Escape LIKE wildcards so a search for "50%" or "a_b" matches those characters literally.
  const like = (value: string) => `%${value.replace(/[\\%_]/g, '\\$&')}%`;
  const digits = q.replace(/\D/g, '');
  const pattern = like(q);
  return or(
    sql`${people.firstName} || ' ' || ${people.lastName} ilike ${pattern}`,
    ilike(people.email, pattern),
    // A number however it is written, once there is enough of it to mean something.
    ...(digits.length >= 4 && !/\p{L}/u.test(q)
      ? [sql`regexp_replace(coalesce(${people.phone}, ${conversations.phone}), '\\D', '', 'g') like ${like(digits.replace(/^0+/, ''))}`]
      : []),
    sql`exists (select 1 from ${conversationMessages} e where e.conversation_id = ${conversations.id} and (e.body ilike ${pattern} or e.subject ilike ${pattern}))`,
  );
}

const summaryQuery = (tx: Tx) =>
  tx
    .select({
      conversation: conversations,
      person: { id: people.id, firstName: people.firstName, lastName: people.lastName, status: people.status },
      assigned: { userId: users.id, name: users.name },
      last: sql<{ fromGym: boolean; channel: 'email' | 'sms' | 'app'; body: string; subject: string | null } | null>`(
        select json_build_object('fromGym', e.from_gym, 'channel', e.channel, 'body', left(e.body, 1000), 'subject', e.subject)
        from conversation_messages e where e.conversation_id = ${conversations.id} order by e.created_at desc, e.id desc limit 1)`,
    })
    .from(conversations)
    .leftJoin(people, eq(people.id, conversations.personId))
    .leftJoin(users, eq(users.id, conversations.assignedUserId))
    .$dynamic();

const toSummary = ({ conversation: c, person, assigned, last }: Awaited<ReturnType<typeof summaryQuery>>[number]): Summary => ({
  id: c.id,
  person: person && { id: person.id, name: nameOf(person), status: person.status },
  phone: c.phone,
  status: c.status,
  unread: c.unreadSince !== null,
  assignedTo: assigned,
  lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
  last: last && {
    fromGym: last.fromGym,
    channel: last.channel,
    excerpt: (withoutQuote(last.body) || last.subject || '').replace(/\s+/g, ' ').slice(0, EXCERPT).toWellFormed(),
  },
});

export async function listConversations(tx: Tx, query: z.infer<typeof api.ListConversationsQuery>, userId: string): Promise<Summary[]> {
  const { status, unread, assigned, q, limit, offset } = query;
  const rows = await summaryQuery(tx)
    .where(
      and(
        written,
        status === 'all' ? undefined : eq(conversations.status, status),
        unread ? isNotNull(conversations.unreadSince) : undefined,
        assigned === 'none' ? isNull(conversations.assignedUserId) : assigned ? eq(conversations.assignedUserId, assigned === 'me' ? userId : assigned) : undefined,
        q ? matching(q) : undefined,
      ),
    )
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
    .limit(limit)
    .offset(offset);
  return rows.map(toSummary);
}

/** An email answer usually carries what it answers under it, which the conversation shows already. */
export function withoutQuote(body: string): string {
  const lines = body.split('\n');
  const outlook = lines.findIndex((line) => /^-{3,} ?original message ?-{3,}$/i.test(line.trim()));
  if (outlook > 0) return lines.slice(0, outlook).join('\n').trimEnd();
  const quoted = (line: string) => line.startsWith('>');
  let start = lines.length;
  while (start > 0 && (quoted(lines[start - 1]!) || !lines[start - 1]!.trim())) start -= 1;
  // Somebody who answers between the lines is quoting on purpose.
  if (!lines.slice(start).some(quoted) || lines.slice(0, start).some(quoted)) return body;
  // "On Tuesday, Iron Works wrote:", in any language and perhaps over several lines.
  if (lines[start - 1]?.trimEnd().endsWith(':')) while (start > 0 && lines[start - 1]!.trim()) start -= 1;
  return lines.slice(0, start).join('\n').trimEnd() || body;
}

interface ThreadOptions {
  before?: string | undefined;
  /** Whether to list what OpenJim sent on its own, which is part of the message log. */
  withLog: boolean;
}

/** The newest messages of a conversation, or those before one that is shown. */
export async function readThread(tx: Tx, c: ConversationRow, { before, withLog }: ThreadOptions): Promise<Thread> {
  const { rows } = await tx.execute<{ id: string; automatic: boolean }>(sql`
    with items as (
      select id, created_at, false as automatic from conversation_messages where conversation_id = ${c.id}
      union all
      select m.id, m.created_at, true from messages m
      where ${withLog} and m.person_id = ${c.personId} and not exists (select 1 from conversation_messages e where e.message_id = m.id)
        -- That an answer in the app was announced by email says nothing its own "read" does not.
        and m.template_key is distinct from 'inbox.answer'
        -- A notification goes along with an email about the same thing, which is listed.
        and m.channel <> 'push'
    )
    select id, automatic from items
    where ${before ? sql`(created_at, id) < (select created_at, id from items where id = ${before})` : sql`true`}
    order by created_at desc, id desc limit ${PAGE + 1}`);
  const page = rows.slice(0, PAGE);
  const idsOf = (automatic: boolean) => page.filter((r) => r.automatic === automatic).map((r) => r.id);

  const entries = await tx
    .select({
      entry: conversationMessages,
      message: messages,
      staff: users.name,
      writer: { firstName: people.firstName, lastName: people.lastName },
      read: sql<boolean>`(${conversations.memberUnreadSince} is null or ${conversationMessages.createdAt} < ${conversations.memberUnreadSince})`,
    })
    .from(conversationMessages)
    .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
    .leftJoin(messages, eq(messages.id, conversationMessages.messageId))
    .leftJoin(users, eq(users.id, conversationMessages.authorUserId))
    .leftJoin(people, eq(people.id, conversationMessages.authorPersonId))
    .where(inArray(conversationMessages.id, idsOf(false)));
  const automatic = await tx.select().from(messages).where(inArray(messages.id, idsOf(true)));
  const theirs = entries.some(({ entry: e }) => !e.fromGym && e.channel === 'email') ? await emailsOf(tx, c) : new Set<string>();

  const delivery = (m: typeof messages.$inferSelect) => ({ messageId: m.id, status: m.status, detail: m.detail, sendAfter: m.sendAfter.toISOString() });
  const items = new Map<string, ThreadItem>();
  for (const { entry: e, message, staff, writer, read } of entries) {
    items.set(e.id, {
      id: e.id,
      kind: 'message',
      fromGym: e.fromGym,
      channel: e.channel,
      at: e.createdAt.toISOString(),
      by: staff ?? (writer && nameOf(writer)),
      subject: e.subject,
      body: e.fromGym ? e.body : withoutQuote(e.body),
      address: e.address,
      otherAddress: !e.fromGym && e.channel === 'email' && !theirs.has(e.address ?? ''),
      attachments: e.attachments,
      note: e.note,
      delivery: message && delivery(message),
      read: e.fromGym && e.channel === 'app' ? read : null,
    });
  }
  for (const m of automatic) {
    items.set(m.id, {
      id: m.id,
      kind: 'automatic',
      fromGym: true,
      channel: m.channel as 'email' | 'sms',
      at: m.createdAt.toISOString(),
      by: null,
      subject: (m.templateKey && SYSTEM_TEMPLATES.get(m.templateKey)?.name) || m.subject || m.bodyText.slice(0, EXCERPT).toWellFormed(),
      body: null,
      address: m.recipient,
      otherAddress: false,
      attachments: 0,
      note: null,
      delivery: delivery(m),
      read: null,
    });
  }
  return { items: page.map((r) => items.get(r.id)!).toReversed(), more: rows.length > PAGE };
}

/** Addresses an email from this person can be expected to come from: theirs, their guardians’, and those staff wrote to. */
async function emailsOf(tx: Tx, c: ConversationRow): Promise<Set<string>> {
  const written = await tx
    .selectDistinct({ address: conversationMessages.address })
    .from(conversationMessages)
    .where(and(eq(conversationMessages.conversationId, c.id), eq(conversationMessages.fromGym, true), eq(conversationMessages.channel, 'email')));
  const guardians = c.personId ? await guardiansOf(tx, c.orgId, c.personId) : [];
  const [person] = c.personId ? await tx.select({ email: people.email }).from(people).where(eq(people.id, c.personId)) : [];
  return new Set([person?.email, ...guardians.map((g) => g.email), ...written.map((w) => w.address)].flatMap((a) => (a ? [a.trim().toLowerCase()] : [])));
}

/** The ways to answer, each with who gets it and, if it cannot be used, why. */
export async function replyChannels(tx: Tx, messenger: Messenger, org: OrgContext, c: ConversationRow, person: PersonRow | undefined): Promise<ReplyChannel[]> {
  const who = person ? { person } : { phone: c.phone! };
  const readers = person ? await guardiansOf(tx, c.orgId, person.id) : [];
  const reader = readers.length ? readers.find((g) => g.userId) : person?.userId ? person : undefined;
  const app = !org.settings.memberMessages
    ? 'Messages in the app are switched off in the settings'
    : !person
      ? 'Nobody at the gym is known by this number yet'
      : reader
        ? null
        : `${nameOf(readers[0] ?? person)} has no account for the app`;
  return [
    { channel: 'app', to: reader ? nameOf(reader) : null, address: null, reason: app },
    { channel: 'sms', ...(await messenger.reach(tx, org, 'sms', who)) },
    { channel: 'email', ...(await messenger.reach(tx, org, 'email', who)) },
  ];
}

/** When the gym's quiet hours end, if they are running. */
export function quietUntil({ timezone, settings }: OrgContext, now = new Date()): Date | null {
  const resume = afterQuietHours(now, timezone, settings.quietStart, settings.quietEnd);
  return resume > now ? resume : null;
}

export async function emailSubject(tx: Tx, c: ConversationRow, gymName: string, person: PersonRow | undefined): Promise<string> {
  const [last] = await tx
    .select({ subject: conversationMessages.subject })
    .from(conversationMessages)
    .where(and(eq(conversationMessages.conversationId, c.id), eq(conversationMessages.channel, 'email'), isNotNull(conversationMessages.subject)))
    .orderBy(desc(conversationMessages.createdAt))
    .limit(1);
  if (!last?.subject) return `A message from ${gymName}`;
  // It may be the sender's own, who has no business with merge fields.
  let subject = last.subject.replace(/\{\{|\}\}/g, '').trim();
  // What goes to a guardian gets the child's name in front each time it is sent, and email programs add their "Re:".
  const added = ['re:', ...(person?.firstName ? [`${person.firstName.toLowerCase()}:`] : [])];
  for (let found; (found = added.find((a) => subject.toLowerCase().startsWith(a))); ) subject = subject.slice(found.length).trim();
  return subject ? `Re: ${subject}`.slice(0, 250).toWellFormed() : `A message from ${gymName}`;
}

/** Whom a conversation is with, unless it is a number nobody has been found for. */
export const personOf = async (tx: Tx, c: ConversationRow): Promise<PersonRow | undefined> =>
  c.personId ? (await tx.select().from(people).where(eq(people.id, c.personId)))[0] : undefined;

export async function readConversation(tx: Tx, messenger: Messenger, org: OrgContext, c: ConversationRow, opts: ThreadOptions): Promise<z.infer<typeof api.Conversation>> {
  const person = await personOf(tx, c);
  const [row] = await summaryQuery(tx).where(eq(conversations.id, c.id));
  const linked = c.personId ? await tx.select({ phone: conversationNumbers.phone }).from(conversationNumbers).where(eq(conversationNumbers.personId, c.personId)).orderBy(conversationNumbers.phone) : [];
  const texted = await tx
    .selectDistinct({ phone: conversationMessages.address })
    .from(conversationMessages)
    .where(and(eq(conversationMessages.conversationId, c.id), eq(conversationMessages.channel, 'sms'), eq(conversationMessages.fromGym, false)))
    .limit(5);
  const sharedNumbers = [];
  for (const { phone } of texted) {
    const others = (await ownersOf(tx, c.orgId, phone!, org.settings.countryCode)).filter((o) => o.id !== c.personId);
    if (others.length) sharedNumbers.push({ phone: phone!, people: others.map((o) => ({ id: o.id, name: nameOf(o) })) });
  }
  const [latest] = await tx
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, c.id))
    .orderBy(desc(conversationMessages.createdAt), desc(conversationMessages.id))
    .limit(1);
  return {
    ...toSummary(row!),
    channels: await replyChannels(tx, messenger, org, c, person),
    quietUntil: quietUntil(org)?.toISOString() ?? null,
    emailSubject: await emailSubject(tx, c, org.name, person),
    sharedNumbers,
    linkedNumbers: linked.map((l) => l.phone),
    dropped: c.dropped,
    latestId: latest?.id ?? null,
    thread: await readThread(tx, c, opts),
  };
}
