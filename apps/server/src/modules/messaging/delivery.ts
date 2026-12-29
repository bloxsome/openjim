import type { EmailEvent, InboundEmail, InboundSms, MessagingAccountRef, SendResult, SmsEvent } from '@openjim/provider-kit';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { Database, Db, Tx } from '../../db/client.js';
import { automations, broadcasts, conversationMessages, conversations, inboundTexts, messageConsents, messages, messageSuppressions } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { conversationMeant, gymMeant, replyAddress, takeEmail, takeText } from '../inbox/inbound.js';
import { afterQuietHours } from './address.js';
import type { Channel, MessageRow } from './messenger.js';
import { CALLED_OFF, objection, SKIP } from './objections.js';
import { LOOK_AGAIN_MS } from './push.js';
import { orgContext, providerOn, replyDomain, senderFor, webhookUrl, type MessengerDeps, type OrgContext, type Sender, type SendingDeps } from './sender.js';

const MAX_ATTEMPTS = 5;
const RETRY_MINUTES = [1, 5, 30, 120];
/** A send that has not finished after this long belonged to a process that died. */
const STALE_CLAIM_MS = 5 * 60_000;
/** Providers forget idempotency keys (Resend after about a day), so an older interrupted send is not repeated. */
const REPEAT_WINDOW_MS = 12 * 3_600_000;
const CONCURRENCY = 5;

/** An email or a text, not a notification. */
type Written = MessageRow & { channel: Channel };
const isWritten = (m: MessageRow): m is Written => m.channel !== 'push';

/** The last message to someone whose account is gone by then: nothing else says where to write to, so this must not either. */
const isFarewell = (m: MessageRow) => m.orgId === null && m.templateKey === 'account.deleted';
const erased = (m: MessageRow) => ({ ...(m.sensitive ? { bodyText: '', bodyHtml: null } : {}), ...(isFarewell(m) ? { recipient: '', recipientName: null } : {}) });
/** What a provider says about a message can quote the address. It is not kept once the address is gone, which it can be before the answer comes. */
const saidOf = (detail: string | null) => sql<string | null>`case when ${messages.recipient} = '' then null else ${detail}::text end`;

/** Record a final outcome, erase anything secret and tell the rest of the system. */
export async function finish(db: Database, m: MessageRow, set: { status: 'skipped' | 'failed' | 'canceled'; detail: string }, now: Date): Promise<void> {
  await db.system.transaction(async (tx) => {
    const [row] = await tx
      .update(messages)
      .set({ status: set.status, detail: isFarewell(m) ? null : saidOf(set.detail), finishedAt: now, ...erased(m) })
      .where(and(eq(messages.id, m.id), eq(messages.status, 'sending')))
      .returning();
    if (row?.orgId && set.status === 'failed') {
      await emit(tx, row.orgId, 'message.failed', { messageId: row.id, personId: row.personId, channel: row.channel, status: row.status, detail: row.detail });
    }
  });
}

type Reason = 'bounce' | 'complaint' | 'stop';

async function suppress(tx: Tx | Db, orgId: string | null, channel: Channel, address: string, reason: Reason): Promise<void> {
  await tx.insert(messageSuppressions).values({ orgId, channel, address, reason }).onConflictDoNothing();
}

/** Write to the address of a gym's message no more, unless it belonged to someone who has deleted their account since. */
async function suppressRecipient(db: Database, messageId: string, reason: Reason): Promise<void> {
  await db.system.transaction(async (tx) => {
    const [m] = await tx.select().from(messages).where(eq(messages.id, messageId)).for('update');
    if (m?.orgId && m.recipient && isWritten(m)) await suppress(tx, m.orgId, m.channel, m.recipient, reason);
  });
}

export async function retryOrFail(db: Database, m: MessageRow, message: string, now: Date): Promise<void> {
  if (m.attempts >= MAX_ATTEMPTS) return finish(db, m, { status: 'failed', detail: message }, now);
  const wait = RETRY_MINUTES[m.attempts - 1] ?? RETRY_MINUTES.at(-1)!;
  await db.system
    .update(messages)
    .set({ status: 'queued', detail: saidOf(message), sendAfter: new Date(now.getTime() + wait * 60_000), claimedAt: null })
    .where(and(eq(messages.id, m.id), eq(messages.status, 'sending')));
}

/** Put a claimed message back until later. That does not count as an attempt. */
export async function putOff(db: Database, m: MessageRow, until: Date): Promise<void> {
  await db.system
    .update(messages)
    .set({ status: 'queued', sendAfter: until, claimedAt: null, attempts: m.attempts - 1 })
    .where(and(eq(messages.id, m.id), eq(messages.status, 'sending')));
}

/**
 * Why a message has been called off by what created it. Canceling a broadcast or pausing an automation cancels its queued
 * messages, but one being sent at that moment can come back to the queue (a retry, quiet hours).
 */
async function calledOff(db: Database, m: MessageRow): Promise<string | undefined> {
  // Erased while it was being sent.
  if (!m.recipient) return CALLED_OFF.account;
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

/** The account a message about someone's own account goes out through. Without one the message has failed. */
async function accountSender(deps: MessengerDeps, m: MessageRow, now: Date): Promise<Sender | undefined> {
  const { db, messaging, config } = deps;
  const system = config.systemSender;
  const via = m.senderOrgId ? senderFor(deps, 'email', await orgContext(db.system, m.senderOrgId)) : undefined;
  const provider = system.emailProvider ? messaging.email(system.emailProvider) : undefined;
  const sender = via ?? (provider && system.emailFrom ? { provider, account: { orgId: null }, from: system.emailFrom, fromName: 'OpenJim' } : undefined);
  if (!sender) await finish(db, m, { status: 'failed', detail: SKIP.noProvider }, now);
  return sender;
}

/** Where answers to an email go that staff wrote to one person: into their conversation, if the gym takes email in. */
async function inboxAddress(deps: MessengerDeps, m: MessageRow, org: OrgContext): Promise<string | undefined> {
  const domain = m.channel === 'email' ? replyDomain(deps, org) : undefined;
  if (!domain) return undefined;
  const [found] = await deps.db.system
    .select({ token: conversations.replyToken })
    .from(conversationMessages)
    .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
    .where(eq(conversationMessages.messageId, m.id));
  return found && replyAddress(found.token, domain);
}

/** The account a gym's message goes out through now. Undefined when it does not: it was called off, may not be sent, or waits. */
async function gymSender(deps: SendingDeps, m: Written, orgId: string, now: Date): Promise<Sender | undefined> {
  const { db } = deps;
  const off = await calledOff(db, m);
  if (off) {
    await finish(db, m, { status: 'canceled', detail: off }, now);
    return;
  }
  // Consent, blocks and settings may have changed since the message was queued.
  const org = await orgContext(db.system, orgId);
  const reason = await objection(deps, db.system, org, m);
  if (reason) {
    await finish(db, m, { status: 'skipped', detail: reason }, now);
    return;
  }
  if (m.channel === 'sms' && !m.urgent) {
    const resume = afterQuietHours(now, org.timezone, org.settings.quietStart, org.settings.quietEnd);
    if (resume > now) {
      await putOff(db, m, resume);
      return;
    }
  }
  if (m.sparedBy) {
    const verdict = await deps.push.verdict(m, now);
    if (verdict === 'spared') await finish(db, m, { status: 'skipped', detail: SKIP.spared }, now);
    if (verdict === 'wait') await putOff(db, m, new Date(now.getTime() + LOOK_AGAIN_MS));
    if (verdict !== 'send') return;
  }
  const sender = senderFor(deps, m.channel, org)!;
  const replyTo = await inboxAddress(deps, m, org);
  return { ...sender, ...(replyTo ? { replyTo } : {}) };
}

function sendThrough(deps: MessengerDeps, { provider, account, from, fromName, replyTo }: Sender, m: MessageRow): Promise<SendResult> {
  if (provider.channel === 'sms') return provider.send(account, { messageId: m.id, to: m.recipient, body: m.bodyText, webhookUrl: webhookUrl(deps, provider, account) });
  return provider.send(account, {
    messageId: m.id,
    from: { address: from, name: fromName },
    ...(replyTo ? { replyTo } : {}),
    to: { address: m.recipient, ...(m.recipientName ? { name: m.recipientName } : {}) },
    subject: m.subject ?? '',
    text: m.bodyText,
    html: m.bodyHtml ?? '',
    ...(m.category === 'marketing'
      ? {
          headers: {
            'List-Unsubscribe': `<${deps.config.publicApiUrl}/v1/public/unsubscribe/${m.id}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        }
      : {}),
  });
}

/**
 * Note on the message which account it goes out through, which is what counts it for the gym's daily limit on the server's
 * own. False when the gym has used that up. One at a time for each gym, so that two workers cannot both take the last place.
 */
async function takePlace({ db, config }: MessengerDeps, m: MessageRow, providerId: string, account: MessagingAccountRef, now: Date): Promise<boolean> {
  const set = { provider: providerId, senderOrgId: account.orgId };
  const { orgId } = m;
  const limit = config.systemSender.dailyLimit;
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

async function deliverOne(deps: SendingDeps, m: Written, now: Date): Promise<void> {
  const { db, log } = deps;
  const sender = m.orgId === null ? await accountSender(deps, m, now) : await gymSender(deps, m, m.orgId, now);
  if (!sender) return;

  const { provider, account } = sender;
  // Written first: a delivery report can arrive before the provider's own answer does.
  if (!(await takePlace(deps, m, provider.id, account, now))) return finish(db, m, { status: 'skipped', detail: SKIP.dailyLimit }, now);
  let result: SendResult;
  try {
    result = await sendThrough(deps, sender, m);
  } catch (err) {
    log.error({ err, messageId: m.id, provider: provider.id }, 'message send did not finish');
    if (provider.capabilities.idempotentSends) return retryOrFail(db, m, 'The provider did not answer', now);
    return finish(db, m, { status: 'failed', detail: 'The provider did not answer, so it may or may not have been sent. Not repeated, to avoid sending twice.' }, now);
  }

  if (result.status === 'rejected') {
    if (m.orgId && (result.reason === 'invalid_recipient' || result.reason === 'recipient_suppressed')) {
      // A number the SMS provider blocks has replied STOP; recording it as that lets START undo it.
      await suppressRecipient(db, m.id, m.channel === 'sms' && result.reason === 'recipient_suppressed' ? 'stop' : 'bounce');
    }
    return result.retryable ? retryOrFail(db, m, result.message, now) : finish(db, m, { status: 'failed', detail: result.message }, now);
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
export async function deliverDue(deps: SendingDeps, now = new Date(), limit = 50, onlyOrg?: string | null): Promise<number> {
  const { db, messaging, log } = deps;
  const scope = onlyOrg === undefined ? undefined : onlyOrg === null ? isNull(messages.orgId) : eq(messages.orgId, onlyOrg);

  const stale = await db.system
    .select()
    .from(messages)
    .where(and(eq(messages.status, 'sending'), lt(messages.claimedAt, new Date(now.getTime() - STALE_CLAIM_MS)), scope))
    .limit(limit);
  for (const m of stale) {
    const provider = m.provider && isWritten(m) ? providerOn(messaging, m.channel, m.provider) : undefined;
    // No provider recorded means it stopped before the send began.
    const recent = now.getTime() - m.claimedAt!.getTime() < REPEAT_WINDOW_MS;
    if (!m.provider || (recent && provider?.capabilities.idempotentSends)) await retryOrFail(db, m, 'Interrupted while sending', now);
    else await finish(db, m, { status: 'failed', detail: 'Interrupted while sending, so it may or may not have been sent. Not repeated, to avoid sending twice.' }, now);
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

  const queue = claimed.filter(isWritten);
  await Promise.all([
    deps.push.deliver(claimed.filter((m) => !isWritten(m)), now),
    ...Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      for (let m = queue.shift(); m; m = queue.shift()) {
        try {
          await deliverOne(deps, m, now);
        } catch (err) {
          // Left as "sending": the stale-claim rule above decides whether repeating is safe.
          log.error({ err, messageId: m.id }, 'message delivery failed');
        }
      }
    }),
  ]);
  return claimed.length;
}

async function handleText({ db, log }: MessengerDeps, providerId: string, event: InboundSms, scope: string | null): Promise<void> {
  await db.system.transaction(async (tx) => {
    // Providers report a text again when our answer got lost. A late START must not undo the STOP that followed it.
    const [first] = await tx.insert(inboundTexts).values({ orgId: scope, provider: providerId, providerMessageId: event.providerMessageId }).onConflictDoNothing().returning();
    if (!first) return;
    if (event.keyword === 'stop') await suppress(tx, scope, 'sms', event.from, 'stop');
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
    const orgId = scope ?? (await gymMeant(tx, event.from));
    // Its words are kept nowhere: they may be meant for a gym that did not text this person lately.
    if (!orgId) return log.info({ provider: providerId }, 'a text to the shared number could be for several gyms');
    await takeText(tx, orgId, event, (await orgContext(tx, orgId)).settings.countryCode);
  });
}

async function handleEmail({ db, messaging }: MessengerDeps, providerId: string, event: InboundEmail, scope: string | null): Promise<void> {
  const same = and(
    scope === null ? isNull(inboundTexts.orgId) : eq(inboundTexts.orgId, scope),
    eq(inboundTexts.provider, providerId),
    eq(inboundTexts.providerMessageId, event.providerMessageId),
  );
  const conversation = await conversationMeant(db.system, event, scope);
  // Asked for only now: anybody can send email to the domain, and most of what they send is nothing to a gym.
  if (!conversation || (await db.system.select({ id: inboundTexts.id }).from(inboundTexts).where(same)).length) return;
  const content = await messaging.email(providerId)!.readInbound!({ orgId: scope }, event.providerMessageId);
  await db.system.transaction(async (tx) => {
    const [first] = await tx.insert(inboundTexts).values({ orgId: scope, provider: providerId, providerMessageId: event.providerMessageId }).onConflictDoNothing().returning();
    if (first) await takeEmail(tx, conversation, event, content);
  });
}

/** Apply a verified provider event. `scope` is the account whose signature it carried: it can only touch messages sent through that account. */
export async function handleEvent(deps: MessengerDeps, channel: Channel, providerId: string, event: EmailEvent | SmsEvent, scope: string | null): Promise<void> {
  if (event.type === 'inbound') return 'subject' in event ? handleEmail(deps, providerId, event, scope) : handleText(deps, providerId, event, scope);
  const { db } = deps;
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
    if (!m) return;
    // Reports can repeat or arrive out of order. Later facts win: a complaint follows a delivery, never the reverse.
    const from: Record<typeof event.type, MessageRow['status'][]> = {
      // "failed" can mean only that the provider never answered; a delivery report settles it.
      delivered: ['sending', 'sent', 'failed'],
      bounced: ['sending', 'sent', 'delivered'],
      failed: ['sending', 'sent'],
      complained: ['sending', 'sent', 'delivered'],
    };
    if (!from[event.type].includes(m.status)) return;
    const detail = m.recipient && 'detail' in event ? (event.detail ?? null) : null;
    await tx
      .update(messages)
      .set({ status: event.type, detail, finishedAt: new Date(), providerMessageId: event.providerMessageId })
      .where(eq(messages.id, m.id));
    if (m.orgId) {
      const base = { messageId: m.id, personId: m.personId, channel: m.channel };
      if (event.type === 'delivered') await emit(tx, m.orgId, 'message.delivered', base);
      else if (event.type !== 'complained') await emit(tx, m.orgId, 'message.failed', { ...base, status: event.type, detail });
      if (event.type === 'complained' && m.personId && m.recipient) {
        await tx.insert(messageConsents).values({ orgId: m.orgId, personId: m.personId, channel, category: 'marketing', granted: false, source: 'complaint' });
      }
    }
    return m;
  });
  if (!handled?.orgId) return;
  if (event.type === 'bounced' && event.permanent) await suppressRecipient(db, handled.id, 'bounce');
  if (event.type === 'complained') await suppressRecipient(db, handled.id, 'complaint');
}
