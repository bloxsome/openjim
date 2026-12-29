import { randomUUID } from 'node:crypto';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.js';
import { broadcasts, messages, messageTemplates, people } from '../../db/schema.js';
import { guardiansOf, isChild, nameOf } from '../families/relations.js';
import { toE164 } from './address.js';
import { SYSTEM_TEMPLATES, wordingOf, type SystemTemplate } from './catalogue.js';
import { deliverDue, handleEvent } from './delivery.js';
import { accepts, objection, objections, preferences, setConsent, sharedBlocks, SKIP } from './objections.js';
import { renderHtml, renderSubject, renderText, saysNothing, type MergeData } from './render.js';
import { orgContext, senderFor, webhookUrl, type MessengerDeps, type OrgContext } from './sender.js';

export type MessageRow = typeof messages.$inferSelect;
export type Channel = MessageRow['channel'];
export type Category = MessageRow['category'];

export interface MessageContent {
  channel: Channel;
  category: Category;
  subject?: string | null;
  body: string;
}

export interface Outgoing {
  /** A built-in template by key, one of the gym's own by id, or text written for this message. */
  template: { key: string } | { id: string } | MessageContent;
  /**
   * Whom it is for. Their address on the channel is looked up unless `to` is given. A child has none of its own:
   * what is for a child goes to a guardian, by the guardian's address and preferences.
   */
  personId?: string;
  /** Whom it is about, when that is somebody else. The message says so, unless it goes to an address (`to`): then its own words do. */
  aboutPersonId?: string;
  to?: { address: string; name?: string };
  data?: MergeData;
  /** The same key never produces a second message in this organization. */
  key: string;
  /** What a request asked for, to tell a repeated one from another with the same id. */
  requestHash?: string;
  sendAfter?: Date;
  sentByUserId?: string;
  /** The automation run this is a step of. */
  automation?: { id: string; runId: string };
}

type Wording = { content: MessageContent; builtIn: SystemTemplate | undefined };

/** A template by key or id as this gym has it. Undefined when it is switched off. */
async function loadTemplate(tx: Tx | Db, orgId: string, ref: { key: string } | { id: string }): Promise<Wording | undefined> {
  const [row] = await tx
    .select()
    .from(messageTemplates)
    .where(and(eq(messageTemplates.orgId, orgId), 'key' in ref ? eq(messageTemplates.key, ref.key) : eq(messageTemplates.id, ref.id)));
  if ('id' in ref) {
    if (!row) throw new Error(`No message template ${ref.id}`);
    return { content: row, builtIn: undefined };
  }
  const builtIn = SYSTEM_TEMPLATES.get(ref.key);
  if (!builtIn) throw new Error(`No built-in message template "${ref.key}"`);
  const enabled = builtIn.locked === true || (row?.enabled ?? builtIn.enabledByDefault);
  if (!enabled) return;
  const content: MessageContent = {
    channel: builtIn.channel,
    category: builtIn.category,
    ...wordingOf(builtIn, row),
  };
  return { content, builtIn };
}

type Addressee = Pick<typeof people.$inferSelect, 'id' | 'userId' | 'firstName' | 'lastName' | 'email' | 'phone'>;
const noAddress = (channel: Channel) => (channel === 'email' ? SKIP.noEmail : SKIP.noPhone);

/** What is on file for someone on a channel, as it was typed. */
const contactOn = (channel: Channel, person: { email: string | null; phone: string | null } | undefined) => (channel === 'email' ? person?.email : person?.phone);

function addressOn(channel: Channel, org: OrgContext, raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  return channel === 'email' ? raw.trim().toLowerCase() || undefined : toE164(raw, org.settings.countryCode);
}

/**
 * Decide for a group what a broadcast does with each of them. The preview of an audience and the send both ask here, so they
 * cannot disagree. `taken` holds the addresses this broadcast already uses, and is added to: a family that shares one phone
 * gets the text once.
 */
async function screen(deps: MessengerDeps, tx: Tx, org: OrgContext, channel: Channel, group: Addressee[], taken: Set<string>) {
  const listed = group.map((person) => ({ person, personId: person.id, recipient: addressOn(channel, org, contactOn(channel, person)) }));
  const reachable = listed.filter((l): l is typeof l & { recipient: string } => l.recipient !== undefined);
  const found = await objections(deps, tx, org, { channel, category: 'marketing' }, reachable);
  const reasons = new Map(reachable.map((l, i) => [l.personId, found[i]]));
  const children = new Set((await tx.select({ id: people.id }).from(people).where(and(sql`${people.id} = any(${sql.param(group.map((p) => p.id))}::uuid[])`, isChild))).map((c) => c.id));
  return listed.map(({ person, recipient }) => {
    let reason = children.has(person.id) ? SKIP.child : recipient ? reasons.get(person.id) : noAddress(channel);
    if (recipient && !reason) {
      if (taken.has(recipient)) reason = SKIP.shared;
      taken.add(recipient);
    }
    return { person, recipient, reason };
  });
}

type Web = Pick<MessengerDeps, 'config'>;

const memberPage = ({ config }: Web) => `${config.publicWebUrl}/member`;

const commonData = (deps: Web, org: OrgContext, person: { firstName: string; lastName: string } | undefined, name?: string): MergeData => ({
  person: person
    ? { firstName: person.firstName, lastName: person.lastName, fullName: nameOf(person) }
    : { firstName: name?.split(' ')[0] ?? 'there', lastName: name?.split(' ').slice(1).join(' ') ?? '', fullName: name ?? '' },
  gym: { name: org.name, url: memberPage(deps) },
});

/** Data for someone without an account: a link to the member page would only ask them to sign in. */
const withoutMemberPage = (deps: Web, data: MergeData): MergeData => {
  const linksToIt = data['link']?.['url']?.startsWith(memberPage(deps));
  return { ...data, gym: { ...data['gym'], url: '' }, ...(linksToIt ? { link: { ...data['link'], url: '' } } : {}) };
};

/** The finished text of a message, as the recipient will see it. */
function compose({ config }: Web, org: OrgContext, wording: MessageContent, data: MergeData, messageId: string) {
  const content = data['about'] ? { ...wording, subject: `{{about.firstName}}: ${wording.subject ?? ''}`, body: `About {{about.fullName}}:${wording.channel === 'sms' ? ' ' : '\n\n'}${wording.body}` } : wording;
  const marketing = content.category === 'marketing';
  if (content.channel === 'sms') {
    const text = renderText(content.body, data);
    return { subject: null, text: marketing ? `${text}\nReply STOP to opt out` : text, html: null };
  }
  const unsubscribeUrl = marketing ? `${config.publicWebUrl}/unsubscribe?m=${messageId}` : undefined;
  const footer = [`Sent by ${org.name}`, org.settings.postalAddress ?? ''];
  return {
    subject: renderSubject(content.subject ?? '', data),
    text: [renderText(content.body, data), '--', ...footer.filter(Boolean), ...(unsubscribeUrl ? [`Unsubscribe: ${unsubscribeUrl}`] : [])].join('\n\n'),
    html: renderHtml(content.body, data, { heading: org.settings.senderName ?? org.name, footer, ...(unsubscribeUrl ? { unsubscribeUrl } : {}) }),
  };
}

/**
 * What both ways of queuing write of a message: its finished text, and whether it goes out. One that may not be sent, or
 * would say nothing without the link it lost, is kept as skipped with the reason.
 */
function drafted(deps: Web, org: OrgContext, content: MessageContent, data: MergeData, refused: string | undefined) {
  const id = randomUUID();
  const { subject, text, html } = compose(deps, org, content, data, id);
  const reason = refused ?? (saysNothing(content.body, data) ? SKIP.onlyLink : undefined);
  return {
    id,
    channel: content.channel,
    category: content.category,
    subject,
    bodyText: text,
    bodyHtml: html,
    status: reason ? ('skipped' as const) : ('queued' as const),
    detail: reason ?? null,
    finishedAt: reason ? new Date() : null,
  };
}

/** Who gets a message, and whom it says it is about when that is somebody else. */
async function addresseesOf(tx: Tx, org: OrgContext, channel: Channel, m: Outgoing) {
  const load = async (id: string) => (await tx.select().from(people).where(and(eq(people.orgId, org.id), eq(people.id, id))))[0];
  const addressed = m.personId ? await load(m.personId) : undefined;
  if (m.personId && !addressed) throw new Error(`No person ${m.personId}`);
  const guardians = addressed && !m.to ? await guardiansOf(tx, org.id, addressed.id) : [];
  const person = guardians.find((g) => addressOn(channel, org, contactOn(channel, g))) ?? guardians[0] ?? addressed;
  const aboutId = m.aboutPersonId ?? m.personId;
  if (!aboutId || aboutId === person?.id) return { person, aboutId: null };
  if (m.to) return { person, aboutId };
  // Locked, so that whoever deletes their account now waits, and then finds this message.
  const [about] = await tx.select().from(people).where(and(eq(people.orgId, org.id), eq(people.id, aboutId))).for('key share');
  return { person, aboutId, about };
}

const byKey = (orgId: string, key: string) => and(eq(messages.orgId, orgId), eq(messages.idempotencyKey, key));

/**
 * Write a message to the queue inside the caller's transaction. Returns the
 * row (status `queued`, or `skipped` with the reason), the earlier row when
 * the key was used before, or undefined when the gym switched the template off or the person has deleted their account.
 */
async function enqueue(deps: MessengerDeps, tx: Tx, orgId: string, m: Outgoing): Promise<MessageRow | undefined> {
  const [earlier] = await tx.select().from(messages).where(byKey(orgId, m.key));
  if (earlier) return earlier;

  const org = await orgContext(tx, orgId);
  const wording = 'body' in m.template ? { content: m.template, builtIn: undefined } : await loadTemplate(tx, orgId, m.template);
  if (!wording) return undefined;
  const { content, builtIn } = wording;
  const { channel, category } = content;
  const { person, aboutId, about } = await addresseesOf(tx, org, channel, m);
  // News of what happened before, such as a refund, can come after they have gone.
  if (person?.deletedAt) return undefined;

  const raw = m.to?.address ?? contactOn(channel, person);
  const recipient = addressOn(channel, org, raw);
  const all = { ...m.data, ...commonData(deps, org, person, m.to?.name), ...(about ? { about: { firstName: about.firstName, fullName: nameOf(about) } } : {}) };
  // Staff are written to by name and address alone; an address without a name was given at the till.
  const signsIn = person ? person.userId !== null : m.to?.name !== undefined;
  const data = signsIn ? all : withoutMemberPage(deps, all);
  const refused = recipient ? await objection(deps, tx, org, { channel, category, personId: person?.id ?? null, recipient }) : noAddress(channel);

  const [row] = await tx
    .insert(messages)
    .values({
      ...drafted(deps, org, content, data, refused),
      orgId,
      personId: person?.id ?? null,
      aboutPersonId: aboutId,
      templateKey: builtIn?.key ?? null,
      templateId: 'id' in m.template ? m.template.id : null,
      recipient: recipient ?? raw ?? '',
      recipientName: m.to?.name ?? (person ? nameOf(person) : null),
      sensitive: builtIn?.sensitive ?? false,
      urgent: builtIn?.urgent ?? false,
      idempotencyKey: m.key,
      requestHash: m.requestHash ?? null,
      ...(m.sendAfter ? { sendAfter: m.sendAfter } : {}),
      sentByUserId: m.sentByUserId ?? null,
      automationId: m.automation?.id ?? null,
      automationRunId: m.automation?.runId ?? null,
    })
    .onConflictDoNothing({ target: [messages.orgId, messages.idempotencyKey] })
    .returning();
  if (row) return row;
  const [raced] = await tx.select().from(messages).where(byKey(orgId, m.key));
  return raced;
}

/** Write a broadcast's messages for one batch of people. Someone who already has theirs does not get another. */
async function enqueueBroadcast(deps: MessengerDeps, tx: Tx, broadcast: typeof broadcasts.$inferSelect, group: Addressee[]): Promise<void> {
  const org = await orgContext(tx, broadcast.orgId);
  const { channel } = broadcast;
  const earlier = await tx
    .select({ recipient: messages.recipient })
    .from(messages)
    .where(
      and(
        eq(messages.broadcastId, broadcast.id),
        sql`${messages.recipient} = any(${sql.param(group.map((p) => addressOn(channel, org, contactOn(channel, p)) ?? ''))}::text[])`,
        ne(messages.status, 'skipped'),
      ),
    );
  const screened = await screen(deps, tx, org, channel, group, new Set(earlier.map((e) => e.recipient)));
  const content: MessageContent = { channel, category: 'marketing', subject: broadcast.subject, body: broadcast.body };
  await tx
    .insert(messages)
    .values(
      screened.map(({ person, recipient, reason }) => {
        const common = commonData(deps, org, person);
        const data = person.userId ? common : withoutMemberPage(deps, common);
        return {
          ...drafted(deps, org, content, data, reason),
          orgId: org.id,
          personId: person.id,
          recipient: recipient ?? contactOn(channel, person) ?? '',
          recipientName: nameOf(person),
          idempotencyKey: `broadcast:${broadcast.id}:${person.id}`,
          sentByUserId: broadcast.createdByUserId,
          broadcastId: broadcast.id,
        };
      }),
    )
    .onConflictDoNothing({ target: [messages.orgId, messages.idempotencyKey] });
}

/**
 * Queue a message about someone's account (password reset, email
 * confirmation). It has no organization, so no gym can see it. `viaOrgId`
 * sends it through that gym's own provider, for installations without a
 * sender of their own; the caller decides when that is safe.
 */
async function enqueueAccount(
  tx: Tx | Db,
  m: { key: string; userId: string | null; to: { address: string; name: string }; data: MergeData; idempotencyKey: string; viaOrgId?: string },
): Promise<void> {
  const template = SYSTEM_TEMPLATES.get(m.key);
  if (!template?.account) throw new Error(`"${m.key}" is not an account message`);
  const data: MergeData = { ...m.data, person: { firstName: m.to.name.split(' ')[0] } };
  await tx
    .insert(messages)
    .values({
      orgId: null,
      userId: m.userId,
      senderOrgId: m.viaOrgId ?? null,
      channel: 'email',
      category: 'transactional',
      templateKey: template.key,
      recipient: m.to.address.trim().toLowerCase(),
      recipientName: m.to.name,
      subject: renderSubject(template.subject!, data),
      bodyText: renderText(template.body, data),
      bodyHtml: renderHtml(template.body, data, { heading: 'OpenJim', footer: [] }),
      sensitive: true,
      urgent: true,
      idempotencyKey: m.idempotencyKey,
    })
    .onConflictDoNothing({ target: [messages.orgId, messages.idempotencyKey] });
}

export type Messenger = ReturnType<typeof createMessenger>;

/** Everything that queues, sends and accounts for messages, for one set of providers and one database. */
export function createMessenger(deps: MessengerDeps) {
  const bound =
    <A extends unknown[], R>(fn: (deps: MessengerDeps, ...args: A) => R) =>
    (...args: A): R =>
      fn(deps, ...args);
  return {
    orgContext,
    senderFor: bound(senderFor),
    loadTemplate,
    commonData: bound(commonData),
    compose: bound(compose),
    screen: bound(screen),
    sharedBlocks: bound(sharedBlocks),
    enqueue: bound(enqueue),
    enqueueBroadcast: bound(enqueueBroadcast),
    enqueueAccount,
    deliverDue: bound(deliverDue),
    handleEvent: bound(handleEvent),
    webhookUrl: bound(webhookUrl),
    accepts,
    setConsent,
    preferences,
  };
}
