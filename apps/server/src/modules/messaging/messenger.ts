import { randomUUID } from 'node:crypto';
import {
  type DeliveryEvent,
  type EmailProvider,
  type MessagingAccountRef,
  type MessagingRegistry,
  type SendResult,
  type SmsEvent,
  type SmsProvider,
} from '@openjim/provider-kit';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { Config } from '../../config.js';
import type { Database, Db, Tx } from '../../db/client.js';
import {
  automations,
  broadcasts,
  messageConsents,
  messages,
  inboundTexts,
  messageSuppressions,
  messageTemplates,
  orgMessagingSettings,
  orgs,
  people,
} from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { guardiansOf, isChild, nameOf } from '../families/relations.js';
import { orgTimezone } from '../timezone.js';
import { afterQuietHours, toE164 } from './address.js';
import { SYSTEM_TEMPLATES, type SystemTemplate } from './catalogue.js';
import { renderHtml, renderSubject, renderText, saysNothing, type MergeData } from './render.js';

export type MessageRow = typeof messages.$inferSelect;
export type SettingsRow = typeof orgMessagingSettings.$inferSelect;
export type Channel = MessageRow['channel'];
export type Category = MessageRow['category'];
export type ConsentSource = (typeof messageConsents.$inferInsert)['source'];

export interface MessengerDeps {
  db: Database;
  messaging: MessagingRegistry;
  config: Config;
  log: { info(obj: object, msg: string): void; error(obj: object, msg: string): void };
}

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
  /** Whom it is about, when that is somebody else. The message says so. */
  aboutPersonId?: string;
  to?: { address: string; name?: string };
  data?: MergeData;
  /** The same key never produces a second message in this organization. */
  key: string;
  sendAfter?: Date;
  sentByUserId?: string;
  /** The automation run this is a step of. */
  automation?: { id: string; runId: string };
}

/** Why a message was not sent. Shown to staff as they are. */
export const SKIP = {
  noEmail: 'No email address on file',
  noPhone: 'No usable phone number on file',
  noConsent: 'Has not agreed to marketing messages on this channel',
  optedOut: 'Has turned off text messages',
  bounce: 'An earlier message to this address bounced',
  complaint: 'Reported an earlier message as spam',
  stop: 'Replied STOP',
  manual: 'Blocked by staff',
  noProvider: 'No provider is set up for this channel',
  noMarketing: 'Marketing needs the gym to connect its own account for this channel',
  dailyLimit: 'The gym has reached what it may send through this server in 24 hours. Connect its own account to send more',
  shared: 'Shares this address with someone else who gets the message',
  onlyLink: 'Has no account, and the message only links to the member page',
  child: 'A child in a family. Guardians get messages of their own',
  noPostalAddress: 'Marketing email needs the gym’s postal address in the messaging settings',
} as const;

export const CALLED_OFF = { broadcast: 'The broadcast was canceled', automation: 'The automation was paused', deleted: 'The automation was deleted' } as const;

const MAX_ATTEMPTS = 5;
const RETRY_MINUTES = [1, 5, 30, 120];
/** A send that has not finished after this long belonged to a process that died. */
const STALE_CLAIM_MS = 5 * 60_000;
/** Providers forget idempotency keys (Resend after about a day), so an older interrupted send is not repeated. */
const REPEAT_WINDOW_MS = 12 * 3_600_000;
const CONCURRENCY = 5;

interface OrgContext {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  settings: SettingsRow;
}

type Sender<P> = { provider: P; account: MessagingAccountRef; from: string; fromName: string; replyTo?: string };

export type Messenger = ReturnType<typeof createMessenger>;

export function createMessenger(deps: MessengerDeps) {
  const { db, messaging, config, log } = deps;
  const system = config.systemSender;

  const defaultSettings = (orgId: string): SettingsRow => ({
    orgId, emailProvider: null, smsProvider: null, emailFrom: null, senderName: null, replyTo: null, postalAddress: null,
    quietStart: '21:00', quietEnd: '08:00', countryCode: '1', updatedAt: new Date(),
  });

  async function orgContext(tx: Tx | Db, orgId: string): Promise<OrgContext> {
    const [row] = await tx
      .select({ id: orgs.id, name: orgs.name, slug: orgs.slug, settings: orgMessagingSettings })
      .from(orgs)
      .leftJoin(orgMessagingSettings, eq(orgMessagingSettings.orgId, orgs.id))
      .where(eq(orgs.id, orgId));
    if (!row) throw new Error(`No organization ${orgId}`);
    return { ...row, settings: row.settings ?? defaultSettings(orgId), timezone: await orgTimezone(tx, orgId) };
  }

  /** Which account a gym's messages go out through; undefined when there is none. */
  function senderFor(channel: 'email', org: OrgContext): Sender<EmailProvider> | undefined;
  function senderFor(channel: 'sms', org: OrgContext): Sender<SmsProvider> | undefined;
  function senderFor(channel: Channel, org: OrgContext): Sender<EmailProvider | SmsProvider> | undefined;
  function senderFor(channel: Channel, org: OrgContext): Sender<EmailProvider | SmsProvider> | undefined {
    const { settings } = org;
    const own = channel === 'email' ? settings.emailProvider : settings.smsProvider;
    // A gym that may send nothing through the server is as good as without a sender.
    if (!own && system.dailyLimit === 0) return undefined;
    const id = own ?? (channel === 'email' ? system.emailProvider : system.smsProvider);
    const provider = id ? (channel === 'email' ? messaging.email(id) : messaging.sms(id)) : undefined;
    const from = own ? settings.emailFrom : system.emailFrom;
    if (!provider || (channel === 'email' && !from)) return undefined;
    return {
      provider,
      account: { orgId: own ? org.id : null },
      from: from ?? '',
      fromName: settings.senderName ?? org.name,
      ...(settings.replyTo ? { replyTo: settings.replyTo } : {}),
    };
  }

  /** A template by key or id as this gym has it. Undefined when it is switched off. */
  async function loadTemplate(tx: Tx | Db, orgId: string, ref: { key: string } | { id: string }) {
    const [row] = await tx
      .select()
      .from(messageTemplates)
      .where(and(eq(messageTemplates.orgId, orgId), 'key' in ref ? eq(messageTemplates.key, ref.key) : eq(messageTemplates.id, ref.id)));
    if ('id' in ref) {
      if (!row) throw new Error(`No message template ${ref.id}`);
      return { content: row as MessageContent, builtIn: undefined };
    }
    const builtIn = SYSTEM_TEMPLATES.get(ref.key);
    if (!builtIn) throw new Error(`No built-in message template "${ref.key}"`);
    const enabled = builtIn.locked || (row?.enabled ?? builtIn.enabledByDefault);
    if (!enabled) return undefined;
    const content: MessageContent = {
      channel: builtIn.channel,
      category: builtIn.category,
      subject: row?.subject ?? builtIn.subject ?? null,
      body: row?.body ?? builtIn.body,
    };
    return { content, builtIn };
  }

  /**
   * Which of these people currently accept a kind of message. Marketing is opt-in; the rest is opt-out, and email about
   * someone's own account always goes.
   */
  async function accepting(tx: Tx | Db, orgId: string, personIds: string[], channel: Channel, category: Category): Promise<Set<string>> {
    if (channel === 'email' && category === 'transactional') return new Set(personIds);
    const latest = await tx
      .selectDistinctOn([messageConsents.personId], { personId: messageConsents.personId, granted: messageConsents.granted })
      .from(messageConsents)
      .where(
        and(
          eq(messageConsents.orgId, orgId),
          sql`${messageConsents.personId} = any(${sql.param(personIds)}::uuid[])`,
          eq(messageConsents.channel, channel),
          eq(messageConsents.category, category),
        ),
      )
      .orderBy(messageConsents.personId, desc(messageConsents.id));
    const answers = new Map(latest.map((c) => [c.personId, c.granted]));
    return new Set(personIds.filter((id) => answers.get(id) ?? category === 'transactional'));
  }

  const accepts = async (tx: Tx | Db, orgId: string, personId: string, channel: Channel, category: Category): Promise<boolean> =>
    (await accepting(tx, orgId, [personId], channel, category)).has(personId);

  type Kind = { channel: Channel; category: Category };

  /** For each recipient, why a message of this kind may not be sent to them right now, if it may not. */
  async function objections(
    tx: Tx | Db,
    org: OrgContext,
    { channel, category }: Kind,
    to: Array<{ personId: string | null; recipient: string }>,
  ): Promise<Array<string | undefined>> {
    const sender = senderFor(channel, org);
    const everyone = !sender
      ? SKIP.noProvider
      : category === 'marketing' && sender.account.orgId === null && !system.allowsMarketing
        ? SKIP.noMarketing
        : category === 'marketing' && channel === 'email' && !org.settings.postalAddress
          ? SKIP.noPostalAddress
          : undefined;
    if (!sender || everyone) return to.map(() => everyone);
    const rows = await tx
      .select({ address: messageSuppressions.address, reason: messageSuppressions.reason })
      .from(messageSuppressions)
      .where(
        and(
          // Within a gym's own transaction row security hides the installation-wide rows; the check before sending sees them.
          sender.account.orgId === null
            ? or(eq(messageSuppressions.orgId, org.id), isNull(messageSuppressions.orgId))
            : eq(messageSuppressions.orgId, org.id),
          eq(messageSuppressions.channel, channel),
          sql`${messageSuppressions.address} = any(${sql.param(to.map((t) => t.recipient))}::text[])`,
        ),
      );
    const blocked = new Map(rows.map((r) => [r.address, r.reason]));
    const accepted = await accepting(tx, org.id, to.flatMap((t) => t.personId ?? []), channel, category);
    return to.map(({ personId, recipient }) => {
      if (category === 'marketing' && !personId) return SKIP.noConsent;
      const reason = blocked.get(recipient);
      if (reason) return SKIP[reason];
      if (personId && !accepted.has(personId)) return category === 'marketing' ? SKIP.noConsent : SKIP.optedOut;
      return undefined;
    });
  }

  /** Why this may not be sent to this address right now, if it may not. Asked when queuing and again just before sending. */
  const objection = async (tx: Tx | Db, org: OrgContext, m: Kind & { personId: string | null; recipient: string }) => (await objections(tx, org, m, [m]))[0];

  type Addressee = Pick<typeof people.$inferSelect, 'id' | 'userId' | 'firstName' | 'lastName' | 'email' | 'phone'>;
  const noAddress = (channel: Channel) => (channel === 'email' ? SKIP.noEmail : SKIP.noPhone);

  function addressOn(channel: Channel, org: OrgContext, raw: string | null | undefined): string | undefined {
    if (!raw) return undefined;
    return channel === 'email' ? raw.trim().toLowerCase() || undefined : toE164(raw, org.settings.countryCode);
  }

  /**
   * Decide for a group what a broadcast does with each of them. The preview of an audience and the send both ask here, so they
   * cannot disagree. `taken` holds the addresses this broadcast already uses, and is added to: a family that shares one phone
   * gets the text once.
   */
  async function screen(tx: Tx, org: OrgContext, channel: Channel, group: Addressee[], taken: Set<string>) {
    const listed = group.map((person) => ({ person, personId: person.id, recipient: addressOn(channel, org, channel === 'email' ? person.email : person.phone) }));
    const reachable = listed.filter((l): l is typeof l & { recipient: string } => l.recipient !== undefined);
    const found = await objections(tx, org, { channel, category: 'marketing' }, reachable);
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

  /**
   * Which of these addresses are blocked on the installation's shared sender. A gym's own transaction cannot see those blocks,
   * so an audience preview asks separately for what the check before sending would find.
   */
  async function sharedBlocks(org: OrgContext, channel: Channel, addresses: string[]): Promise<Map<string, string>> {
    if (!addresses.length || senderFor(channel, org)?.account.orgId !== null) return new Map();
    const rows = await db.system
      .select({ address: messageSuppressions.address, reason: messageSuppressions.reason })
      .from(messageSuppressions)
      .where(
        and(
          isNull(messageSuppressions.orgId),
          eq(messageSuppressions.channel, channel),
          sql`${messageSuppressions.address} = any(${sql.param(addresses)}::text[])`,
        ),
      );
    return new Map(rows.map((r) => [r.address, SKIP[r.reason]]));
  }

  const memberPage = `${config.publicWebUrl}/member`;

  const commonData = (org: OrgContext, person: { firstName: string; lastName: string } | undefined, name: string | undefined): MergeData => ({
    person: person
      ? { firstName: person.firstName, lastName: person.lastName, fullName: nameOf(person) }
      : { firstName: name?.split(' ')[0] ?? 'there', lastName: name?.split(' ').slice(1).join(' ') ?? '', fullName: name ?? '' },
    gym: { name: org.name, url: memberPage },
  });

  /** Data for someone without an account: a link to the member page would only ask them to sign in. */
  const withoutMemberPage = (data: MergeData): MergeData => {
    const linksToIt = data['link']?.['url']?.startsWith(memberPage);
    return { ...data, gym: { ...data['gym'], url: '' }, ...(linksToIt ? { link: { ...data['link'], url: '' } } : {}) };
  };

  /** The finished text of a message, as the recipient will see it. */
  function compose(org: OrgContext, wording: MessageContent, data: MergeData, messageId: string) {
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
   * Write a message to the queue inside the caller's transaction. Returns the
   * row (status `queued`, or `skipped` with the reason), the earlier row when
   * the key was used before, or undefined when the gym switched the template off.
   */
  async function enqueue(tx: Tx, orgId: string, m: Outgoing): Promise<MessageRow | undefined> {
    const [earlier] = await tx.select().from(messages).where(and(eq(messages.orgId, orgId), eq(messages.idempotencyKey, m.key)));
    if (earlier) return earlier;

    const org = await orgContext(tx, orgId);
    let content: MessageContent;
    let builtIn: SystemTemplate | undefined;
    if ('body' in m.template) content = m.template;
    else {
      const loaded = await loadTemplate(tx, orgId, m.template);
      if (!loaded) return undefined;
      ({ content, builtIn } = loaded);
    }
    const load = async (id: string) => (await tx.select().from(people).where(and(eq(people.orgId, orgId), eq(people.id, id))))[0];
    const addressed = m.personId ? await load(m.personId) : undefined;
    if (m.personId && !addressed) throw new Error(`No person ${m.personId}`);
    const guardians = addressed && !m.to ? await guardiansOf(tx, orgId, addressed.id) : [];
    const person = guardians.find((g) => addressOn(content.channel, org, content.channel === 'email' ? g.email : g.phone)) ?? guardians[0] ?? addressed;
    const aboutId = m.aboutPersonId ?? m.personId;
    const about = aboutId && !m.to && aboutId !== person?.id ? await load(aboutId) : undefined;

    const raw = m.to?.address ?? (content.channel === 'email' ? person?.email : person?.phone);
    const recipient = addressOn(content.channel, org, raw);
    const id = randomUUID();
    const all = { ...m.data, ...commonData(org, person, m.to?.name), ...(about ? { about: { firstName: about.firstName, fullName: nameOf(about) } } : {}) };
    // Staff are written to by name and address alone; an address without a name was given at the till.
    const signsIn = person ? person.userId !== null : m.to?.name !== undefined;
    const data = signsIn ? all : withoutMemberPage(all);
    const { subject, text, html } = compose(org, content, data, id);
    const refused = recipient
      ? await objection(tx, org, { channel: content.channel, category: content.category, personId: person?.id ?? null, recipient })
      : noAddress(content.channel);
    const reason = refused ?? (saysNothing(content.body, data) ? SKIP.onlyLink : undefined);

    const [row] = await tx
      .insert(messages)
      .values({
        id,
        orgId,
        personId: person?.id ?? null,
        channel: content.channel,
        category: content.category,
        templateKey: builtIn?.key ?? null,
        templateId: 'id' in m.template ? m.template.id : null,
        recipient: recipient ?? raw ?? '',
        recipientName: m.to?.name ?? (person ? nameOf(person) : null),
        subject,
        bodyText: text,
        bodyHtml: html,
        sensitive: builtIn?.sensitive ?? false,
        urgent: builtIn?.urgent ?? false,
        status: reason ? 'skipped' : 'queued',
        detail: reason ?? null,
        finishedAt: reason ? new Date() : null,
        idempotencyKey: m.key,
        ...(m.sendAfter ? { sendAfter: m.sendAfter } : {}),
        sentByUserId: m.sentByUserId ?? null,
        automationId: m.automation?.id ?? null,
        automationRunId: m.automation?.runId ?? null,
      })
      .onConflictDoNothing({ target: [messages.orgId, messages.idempotencyKey] })
      .returning();
    if (row) return row;
    const [raced] = await tx.select().from(messages).where(and(eq(messages.orgId, orgId), eq(messages.idempotencyKey, m.key)));
    return raced;
  }

  /** Write a broadcast's messages for one batch of people. Someone who already has theirs does not get another. */
  async function enqueueBroadcast(tx: Tx, broadcast: typeof broadcasts.$inferSelect, group: Addressee[]): Promise<void> {
    const org = await orgContext(tx, broadcast.orgId);
    const { channel } = broadcast;
    const earlier = await tx
      .select({ recipient: messages.recipient })
      .from(messages)
      .where(
        and(
          eq(messages.broadcastId, broadcast.id),
          sql`${messages.recipient} = any(${sql.param(group.map((p) => addressOn(channel, org, channel === 'email' ? p.email : p.phone) ?? ''))}::text[])`,
          ne(messages.status, 'skipped'),
        ),
      );
    const screened = await screen(tx, org, channel, group, new Set(earlier.map((e) => e.recipient)));
    const content: MessageContent = { channel, category: 'marketing', subject: broadcast.subject, body: broadcast.body };
    await tx
      .insert(messages)
      .values(
        screened.map(({ person, recipient, reason }) => {
          const id = randomUUID();
          const common = commonData(org, person, undefined);
          const data = person.userId ? common : withoutMemberPage(common);
          const { subject, text, html } = compose(org, content, data, id);
          const skipped = reason ?? (saysNothing(content.body, data) ? SKIP.onlyLink : undefined);
          return {
            id,
            orgId: org.id,
            personId: person.id,
            channel,
            category: content.category,
            recipient: recipient ?? (channel === 'email' ? person.email : person.phone) ?? '',
            recipientName: nameOf(person),
            subject,
            bodyText: text,
            bodyHtml: html,
            status: skipped ? ('skipped' as const) : ('queued' as const),
            detail: skipped ?? null,
            finishedAt: skipped ? new Date() : null,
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
    m: { key: string; userId: string; to: { address: string; name: string }; data: MergeData; idempotencyKey: string; viaOrgId?: string },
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

  // Delivery ----------------------------------------------------------------

  const erased = (m: MessageRow) => (m.sensitive ? { bodyText: '', bodyHtml: null } : {});

  /** Record a final outcome, erase anything secret and tell the rest of the system. */
  async function finish(m: MessageRow, set: { status: 'skipped' | 'failed' | 'canceled'; detail: string }, now: Date): Promise<void> {
    await db.system.transaction(async (tx) => {
      const [row] = await tx
        .update(messages)
        .set({ ...set, finishedAt: now, ...erased(m) })
        .where(and(eq(messages.id, m.id), eq(messages.status, 'sending')))
        .returning();
      if (row?.orgId && set.status === 'failed') {
        await emit(tx, row.orgId, 'message.failed', { messageId: row.id, personId: row.personId, channel: row.channel, status: row.status, detail: row.detail });
      }
    });
  }

  async function suppress(orgId: string | null, channel: Channel, address: string, reason: 'bounce' | 'complaint' | 'stop', tx: Tx | Db = db.system): Promise<void> {
    await tx.insert(messageSuppressions).values({ orgId, channel, address, reason }).onConflictDoNothing();
  }

  async function retryOrFail(m: MessageRow, message: string, now: Date): Promise<void> {
    if (m.attempts >= MAX_ATTEMPTS) return finish(m, { status: 'failed', detail: message }, now);
    const wait = RETRY_MINUTES[m.attempts - 1] ?? RETRY_MINUTES.at(-1)!;
    await db.system
      .update(messages)
      .set({ status: 'queued', detail: message, sendAfter: new Date(now.getTime() + wait * 60_000), claimedAt: null })
      .where(and(eq(messages.id, m.id), eq(messages.status, 'sending')));
  }

  /**
   * Why a message has been called off by what created it. Canceling a broadcast or pausing an automation cancels its queued
   * messages, but one being sent at that moment can come back to the queue (a retry, quiet hours).
   */
  async function calledOff(m: MessageRow): Promise<string | undefined> {
    if (m.broadcastId) {
      const [b] = await db.system.select({ status: broadcasts.status }).from(broadcasts).where(eq(broadcasts.id, m.broadcastId));
      if (b?.status === 'canceled') return CALLED_OFF.broadcast;
    }
    if (m.automationId) {
      const [a] = await db.system.select({ status: automations.status }).from(automations).where(eq(automations.id, m.automationId));
      if (a?.status === 'paused') return CALLED_OFF.automation;
    } else if (m.idempotencyKey.startsWith('automation:')) return CALLED_OFF.deleted;
    return undefined;
  }

  /**
   * Note on the message which account it goes out through, which is what counts it for the gym's daily limit on the server's
   * own. False when the gym has used that up. One at a time for each gym, so that two workers cannot both take the last place.
   */
  async function takePlace(m: MessageRow, providerId: string, account: MessagingAccountRef, now: Date): Promise<boolean> {
    const set = { provider: providerId, senderOrgId: account.orgId };
    const { orgId } = m;
    const limit = system.dailyLimit;
    if (limit === null || orgId === null || account.orgId !== null) {
      await db.system.update(messages).set(set).where(eq(messages.id, m.id));
      return true;
    }
    return db.system.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`daily-limit:${orgId}`}, 0))`);
      const sent = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.orgId, orgId),
            eq(messages.channel, m.channel),
            ne(messages.id, m.id),
            isNull(messages.senderOrgId),
            isNotNull(messages.provider),
            gt(messages.claimedAt, new Date(now.getTime() - 24 * 3_600_000)),
          ),
        )
        .limit(limit);
      if (sent.length >= limit) return false;
      await tx.update(messages).set(set).where(eq(messages.id, m.id));
      return true;
    });
  }

  async function deliverOne(m: MessageRow, now: Date): Promise<void> {
    let sender: Sender<EmailProvider | SmsProvider> | undefined;
    if (m.orgId === null) {
      const via = m.senderOrgId ? senderFor('email', await orgContext(db.system, m.senderOrgId)) : undefined;
      const provider = system.emailProvider ? messaging.email(system.emailProvider) : undefined;
      sender = via ?? (provider && system.emailFrom ? { provider, account: { orgId: null }, from: system.emailFrom, fromName: 'OpenJim' } : undefined);
      if (!sender) return finish(m, { status: 'failed', detail: SKIP.noProvider }, now);
    } else {
      const off = await calledOff(m);
      if (off) return finish(m, { status: 'canceled', detail: off }, now);
      // Consent, blocks and settings may have changed since the message was queued.
      const org = await orgContext(db.system, m.orgId);
      const reason = await objection(db.system, org, m);
      if (reason) return finish(m, { status: 'skipped', detail: reason }, now);
      if (m.channel === 'sms' && !m.urgent) {
        const resume = afterQuietHours(now, org.timezone, org.settings.quietStart, org.settings.quietEnd);
        if (resume > now) {
          await db.system.update(messages).set({ status: 'queued', sendAfter: resume, claimedAt: null, attempts: m.attempts - 1 }).where(eq(messages.id, m.id));
          return;
        }
      }
      sender = senderFor(m.channel, org)!;
    }

    const { provider, account } = sender;
    // Written first: a delivery report can arrive before the provider's own answer does.
    if (!(await takePlace(m, provider.id, account, now))) return finish(m, { status: 'skipped', detail: SKIP.dailyLimit }, now);
    let result: SendResult;
    try {
      result =
        provider.channel === 'email'
          ? await provider.send(account, {
              messageId: m.id,
              from: { address: sender.from, name: sender.fromName },
              ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
              to: { address: m.recipient, ...(m.recipientName ? { name: m.recipientName } : {}) },
              subject: m.subject ?? '',
              text: m.bodyText,
              html: m.bodyHtml ?? '',
              ...(m.category === 'marketing'
                ? {
                    headers: {
                      'List-Unsubscribe': `<${config.publicApiUrl}/v1/public/unsubscribe/${m.id}>`,
                      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                    },
                  }
                : {}),
            })
          : await provider.send(account, { messageId: m.id, to: m.recipient, body: m.bodyText, webhookUrl: webhookUrl(provider, account) });
    } catch (err) {
      log.error({ err, messageId: m.id, provider: provider.id }, 'message send did not finish');
      if (provider.capabilities.idempotentSends) return retryOrFail(m, 'The provider did not answer', now);
      return finish(m, { status: 'failed', detail: 'The provider did not answer, so it may or may not have been sent. Not repeated, to avoid sending twice.' }, now);
    }

    if (result.status === 'rejected') {
      if (m.orgId && (result.reason === 'invalid_recipient' || result.reason === 'recipient_suppressed')) {
        // A number the SMS provider blocks has replied STOP; recording it as that lets START undo it.
        await suppress(m.orgId, m.channel, m.recipient, m.channel === 'sms' && result.reason === 'recipient_suppressed' ? 'stop' : 'bounce');
      }
      return result.retryable ? retryOrFail(m, result.message, now) : finish(m, { status: 'failed', detail: result.message }, now);
    }

    const { providerMessageId } = result;
    await db.system.transaction(async (tx) => {
      const [row] = await tx
        .update(messages)
        .set({
          // A delivery report may already have moved it past "sent".
          status: sql`case when ${messages.status} = 'sending' then 'sent' else ${messages.status} end`,
          providerMessageId,
          sentAt: now,
          detail: sql`case when ${messages.status} = 'sending' then null else ${messages.detail} end`,
          ...erased(m),
        })
        .where(eq(messages.id, m.id))
        .returning();
      if (row?.orgId) await emit(tx, row.orgId, 'message.sent', { messageId: row.id, personId: row.personId, channel: row.channel });
    });
  }

  /**
   * Send what is due. Rows are claimed with SKIP LOCKED, so several workers
   * can run this at once. Returns how many were handled. `onlyOrg` narrows it
   * to one organization (null: account messages), for tests.
   */
  async function deliverDue(now = new Date(), limit = 50, onlyOrg?: string | null): Promise<number> {
    const scope = onlyOrg === undefined ? undefined : onlyOrg === null ? isNull(messages.orgId) : eq(messages.orgId, onlyOrg);

    const stale = await db.system
      .select()
      .from(messages)
      .where(and(eq(messages.status, 'sending'), lt(messages.claimedAt, new Date(now.getTime() - STALE_CLAIM_MS)), scope))
      .limit(limit);
    for (const m of stale) {
      const provider = m.provider ? (m.channel === 'email' ? messaging.email(m.provider) : messaging.sms(m.provider)) : undefined;
      // No provider recorded means it stopped before the send began.
      const recent = now.getTime() - m.claimedAt!.getTime() < REPEAT_WINDOW_MS;
      if (!m.provider || (recent && provider?.capabilities.idempotentSends)) await retryOrFail(m, 'Interrupted while sending', now);
      else await finish(m, { status: 'failed', detail: 'Interrupted while sending, so it may or may not have been sent. Not repeated, to avoid sending twice.' }, now);
    }

    const claimed = await db.system.transaction(async (tx) => {
      const due = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.status, 'queued'), lte(messages.sendAfter, now), scope))
        // Receipts and invites before a large marketing send.
        .orderBy(desc(messages.category), asc(messages.sendAfter))
        .limit(limit)
        .for('update', { skipLocked: true });
      if (!due.length) return [];
      return tx
        .update(messages)
        .set({ status: 'sending', claimedAt: now, provider: null, attempts: sql`${messages.attempts} + 1` })
        .where(inArray(messages.id, due.map((d) => d.id)))
        .returning();
    });

    const queue = [...claimed];
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
        for (let m = queue.shift(); m; m = queue.shift()) {
          try {
            await deliverOne(m, now);
          } catch (err) {
            // Left as "sending": the stale-claim rule above decides whether repeating is safe.
            log.error({ err, messageId: m.id }, 'message delivery failed');
          }
        }
      }),
    );
    return claimed.length;
  }

  // Reports from providers --------------------------------------------------

  const webhookUrl = (provider: { id: string; channel: Channel }, account: MessagingAccountRef) =>
    `${config.publicApiUrl}/v1/webhooks/${provider.channel}/${provider.id}${account.orgId ? `/${account.orgId}` : ''}`;

  /** Apply a verified provider event. `scope` is the account whose signature it carried: it can only touch messages sent through that account. */
  async function handleEvent(channel: Channel, providerId: string, event: DeliveryEvent | SmsEvent, scope: string | null): Promise<void> {
    if (event.type === 'inbound') return handleInbound(providerId, event, scope);
    const ours = event.messageId && /^[0-9a-f-]{36}$/i.test(event.messageId) ? eq(messages.id, event.messageId) : undefined;
    const handled = await db.system.transaction(async (tx) => {
      const [m] = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.provider, providerId),
            eq(messages.channel, channel),
            scope === null ? isNull(messages.senderOrgId) : eq(messages.senderOrgId, scope),
            or(eq(messages.providerMessageId, event.providerMessageId), ours),
          ),
        )
        .for('update');
      if (!m) return undefined;
      // Reports can repeat or arrive out of order. Later facts win: a complaint follows a delivery, never the reverse.
      const from: Record<typeof event.type, MessageRow['status'][]> = {
        // "failed" can mean only that the provider never answered; a delivery report settles it.
        delivered: ['sending', 'sent', 'failed'],
        bounced: ['sending', 'sent', 'delivered'],
        failed: ['sending', 'sent'],
        complained: ['sending', 'sent', 'delivered'],
      };
      if (!from[event.type].includes(m.status)) return undefined;
      const detail = 'detail' in event ? (event.detail ?? null) : null;
      await tx
        .update(messages)
        .set({ status: event.type, detail, finishedAt: new Date(), providerMessageId: event.providerMessageId })
        .where(eq(messages.id, m.id));
      if (m.orgId) {
        const base = { messageId: m.id, personId: m.personId, channel: m.channel };
        if (event.type === 'delivered') await emit(tx, m.orgId, 'message.delivered', base);
        else if (event.type !== 'complained') await emit(tx, m.orgId, 'message.failed', { ...base, status: event.type, detail });
        if (event.type === 'complained' && m.personId) {
          await tx.insert(messageConsents).values({ orgId: m.orgId, personId: m.personId, channel: m.channel, category: 'marketing', granted: false, source: 'complaint' });
        }
      }
      return m;
    });
    if (!handled?.orgId) return;
    if (event.type === 'bounced' && event.permanent) await suppress(handled.orgId, channel, handled.recipient, 'bounce');
    if (event.type === 'complained') await suppress(handled.orgId, channel, handled.recipient, 'complaint');
  }

  async function handleInbound(providerId: string, event: Extract<SmsEvent, { type: 'inbound' }>, scope: string | null): Promise<void> {
    await db.system.transaction(async (tx) => {
      // Providers report a text again when our answer got lost. A late START must not undo the STOP that followed it.
      const [first] = await tx.insert(inboundTexts).values({ orgId: scope, provider: providerId, providerMessageId: event.providerMessageId }).onConflictDoNothing().returning();
      if (!first) return;
      if (event.keyword === 'stop') await suppress(scope, 'sms', event.from, 'stop', tx);
      if (event.keyword === 'start') {
        await tx
          .delete(messageSuppressions)
          .where(
            and(
              scope === null ? isNull(messageSuppressions.orgId) : eq(messageSuppressions.orgId, scope),
              eq(messageSuppressions.channel, 'sms'),
              eq(messageSuppressions.address, event.from),
              eq(messageSuppressions.reason, 'stop'),
            ),
          );
      }
      // A reply to the shared number cannot be attributed to one gym.
      if (scope === null) return;
      const [last] = await tx
        .select({ personId: messages.personId })
        .from(messages)
        .where(and(eq(messages.orgId, scope), eq(messages.channel, 'sms'), eq(messages.recipient, event.from)))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      await emit(tx, scope, 'message.received', { personId: last?.personId ?? null, channel: 'sms', from: event.from, body: event.body.slice(0, 2000) });
    });
  }

  // Consent -----------------------------------------------------------------

  async function setConsent(
    tx: Tx,
    orgId: string,
    personId: string,
    changes: Array<{ channel: Channel; category: Category; granted: boolean }>,
    source: ConsentSource,
    { byUserId = null, messageId = null }: { byUserId?: string | null; messageId?: string | null } = {},
  ): Promise<void> {
    for (const change of changes) {
      if ((await accepts(tx, orgId, personId, change.channel, change.category)) === change.granted) continue;
      await tx.insert(messageConsents).values({ orgId, personId, ...change, source, byUserId, messageId });
    }
  }

  async function preferences(tx: Tx, orgId: string, personId: string) {
    return {
      marketingEmail: await accepts(tx, orgId, personId, 'email', 'marketing'),
      marketingSms: await accepts(tx, orgId, personId, 'sms', 'marketing'),
      serviceSms: await accepts(tx, orgId, personId, 'sms', 'transactional'),
    };
  }

  return {
    orgContext, senderFor, loadTemplate, commonData, compose, objection, screen, sharedBlocks, enqueue, enqueueBroadcast, enqueueAccount,
    deliverDue, handleEvent, webhookUrl, accepts, setConsent, preferences,
  };
}
