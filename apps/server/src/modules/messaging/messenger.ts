import { randomUUID } from 'node:crypto';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.js';
import { broadcasts, messages, messageTemplates, people } from '../../db/schema.js';
import { guardiansOf, isChild, nameOf } from '../families/relations.js';
import { toE164 } from './address.js';
import { NOTIFICATIONS, SYSTEM_TEMPLATES, wordingOf, type SystemTemplate } from './catalogue.js';
import { deliverDue, finish, handleEvent, putOff, retryOrFail } from './delivery.js';
import { accepts, objection, objections, preferences, setConsent, sharedBlocks, SKIP } from './objections.js';
import { createPusher, type NotificationFacts } from './push.js';
import { renderHtml, renderSubject, renderText, saysNothing, type MergeData } from './render.js';
import { orgContext, replyDomain, senderFor, webhookUrl, type MessengerDeps, type OrgContext, type SendingDeps } from './sender.js';

export type MessageRow = typeof messages.$inferSelect;
/** What a gym or its staff write on. Notifications on phones are in push.ts. */
export type Channel = Exclude<MessageRow['channel'], 'push'>;
export type Category = MessageRow['category'];

export interface MessageContent {
  channel: MessageRow['channel'];
  category: Category;
  subject?: string | null;
  body: string;
}

export interface Outgoing {
  /** A built-in template by key, one of the gym's own by id, or text written for this message. */
  template: { key: string } | { id: string } | (MessageContent & { channel: Channel });
  /**
   * Whom it is for. Their address on the channel is looked up unless `to` is given. A child has none of its own:
   * what is for a child goes to a guardian, by the guardian's address and preferences.
   */
  personId?: string;
  /** Whom it is about, when that is somebody else. The message says so, unless it goes to an address (`to`): then its own words do. */
  aboutPersonId?: string;
  /** `userId` is for someone on the staff, whose phone hears of it too. */
  to?: { address: string; name?: string; userId?: string };
  data?: MergeData;
  /** The same key never produces a second message in this organization. */
  key: string;
  /** What a request asked for, to tell a repeated one from another with the same id. */
  requestHash?: string;
  sendAfter?: Date;
  sentByUserId?: string;
  /** Not held by quiet hours: staff were told and chose to send it now. */
  urgent?: boolean;
  /** The automation run this is a step of. */
  automation?: { id: string; runId: string };
  /** For the notification that goes along with it, if this email has one. */
  push?: NotificationFacts;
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
  if (wording.channel === 'push') {
    // The first name alone, as others can read a locked phone.
    const title = `${data['about'] ? '{{about.firstName}}: ' : ''}${wording.subject ?? ''}`;
    return { subject: renderSubject(title, data), text: renderSubject(wording.body, data), html: null };
  }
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

/** Who gets what is for this person on a channel: they do, or for a child the first guardian who has an address there. */
async function addressee(tx: Tx, org: OrgContext, channel: Channel, person: typeof people.$inferSelect) {
  const guardians = await guardiansOf(tx, org.id, person.id);
  return guardians.find((g) => addressOn(channel, org, contactOn(channel, g))) ?? guardians[0] ?? person;
}

/** Where something written to a person or number would go on a channel, and why it cannot, if so. */
async function reach(deps: MessengerDeps, tx: Tx, org: OrgContext, channel: Channel, who: { person: typeof people.$inferSelect } | { phone: string }) {
  const person = 'person' in who ? await addressee(tx, org, channel, who.person) : undefined;
  const raw = person ? contactOn(channel, person) : channel === 'sms' && 'phone' in who ? who.phone : undefined;
  const address = addressOn(channel, org, raw);
  const reason = address ? await objection(deps, tx, org, { channel, category: 'transactional', personId: person?.id ?? null, recipient: address }) : noAddress(channel);
  return { to: person ? nameOf(person) : null, address: address ?? null, reason: reason ?? null };
}

/** Who gets a message, and whom it says it is about when that is somebody else. */
async function addresseesOf(tx: Tx, org: OrgContext, channel: Channel, m: Outgoing) {
  const load = async (id: string) => (await tx.select().from(people).where(and(eq(people.orgId, org.id), eq(people.id, id))))[0];
  const addressed = m.personId ? await load(m.personId) : undefined;
  if (m.personId && !addressed) throw new Error(`No person ${m.personId}`);
  const person = addressed && !m.to ? await addressee(tx, org, channel, addressed) : addressed;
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
async function enqueue(deps: SendingDeps, tx: Tx, orgId: string, m: Outgoing): Promise<MessageRow | undefined> {
  // First, as it has a key of its own and goes out even when the gym has switched the email off.
  await deps.push.queueBeside(tx, orgId, m);
  const [earlier] = await tx.select().from(messages).where(byKey(orgId, m.key));
  if (earlier) return earlier;

  const wording = 'body' in m.template ? { content: m.template, builtIn: undefined } : await loadTemplate(tx, orgId, m.template);
  if (!wording) return undefined;
  const org = await orgContext(tx, orgId);
  const { content, builtIn } = wording;
  const { channel, category } = content;
  if (channel === 'push') throw new Error('A notification goes out with its email, or by notify');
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

  const draft = drafted(deps, org, content, data, refused);
  const sparedBy =
    draft.status === 'queued' && builtIn?.sparedBy ? await deps.push.sparing(tx, orgId, { key: builtIn.key, sparedBy: builtIn.sparedBy }, m, person?.userId, new Date()) : undefined;

  const [row] = await tx
    .insert(messages)
    .values({
      ...draft,
      orgId,
      personId: person?.id ?? null,
      aboutPersonId: aboutId,
      templateKey: builtIn?.key ?? null,
      templateId: 'id' in m.template ? m.template.id : null,
      recipient: recipient ?? raw ?? '',
      recipientName: m.to?.name ?? (person ? nameOf(person) : null),
      sensitive: builtIn?.sensitive ?? false,
      urgent: m.urgent ?? builtIn?.urgent ?? false,
      idempotencyKey: m.key,
      requestHash: m.requestHash ?? null,
      ...(m.sendAfter ? { sendAfter: m.sendAfter } : {}),
      sentByUserId: m.sentByUserId ?? null,
      sparedBy: sparedBy ?? null,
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

/** Whether anything goes out for this key: the email, or the notification that goes along with it. */
async function sends({ push }: SendingDeps, tx: Tx, orgId: string, key: string): Promise<boolean> {
  if (await loadTemplate(tx, orgId, { key })) return true;
  const notification = push.provider() && NOTIFICATIONS.get(key);
  return notification !== undefined && (await loadTemplate(tx, orgId, { key: notification.key })) !== undefined;
}

export type Messenger = ReturnType<typeof createMessenger>;

/** Everything that queues, sends and accounts for messages, for one set of providers and one database. */
export function createMessenger(given: MessengerDeps) {
  const push = createPusher({
    ...given,
    loadTemplate,
    commonData: (org, person, name) => commonData(given, org, person, name),
    compose: (org, content, data) => compose(given, org, content, data, ''),
    finish: (m, set, now) => finish(given.db, m, set, now),
    retryOrFail: (m, detail, now) => retryOrFail(given.db, m, detail, now),
    putOff: (m, until) => putOff(given.db, m, until),
  });
  const deps: SendingDeps = { ...given, push };
  const bound =
    <A extends unknown[], R>(fn: (deps: SendingDeps, ...args: A) => R) =>
    (...args: A): R =>
      fn(deps, ...args);
  return {
    push,
    orgContext,
    senderFor: bound(senderFor),
    replyDomain: bound(replyDomain),
    reach: bound(reach),
    loadTemplate,
    sends: bound(sends),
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
