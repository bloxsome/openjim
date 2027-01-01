import { randomUUID } from 'node:crypto';
import { PUSH_KINDS, PUSH_SCREENS, type PushKind, type PushLink, type PushScreen } from '@openjim/contracts';
import type { PushInput, PushProvider, PushRejection, PushResult } from '@openjim/provider-kit';
import { and, asc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.js';
import { messages, orgMembers, people, pushDevices, pushPreferences, pushReceipts, sessions, users } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { guardiansOf, isGuardianOf, nameOf } from '../families/relations.js';
import { isRead } from '../inbox/conversations.js';
import { afterQuietHours } from './address.js';
import { NOTIFICATIONS } from './catalogue.js';
import type { MessageContent, MessageRow, Outgoing } from './messenger.js';
import { CALLED_OFF } from './objections.js';
import type { MergeData } from './render.js';
import { orgContext, type MessengerDeps, type OrgContext } from './sender.js';

/** What a notification says beyond its text, where it goes along with an email. */
export interface NotificationFacts {
  /** What the screen it opens is about, e.g. the class. */
  id?: string;
  /** Worth nothing from then on, such as when the class begins. */
  until?: Date;
  /** Whose doing it was. They have just seen it, so their own phones stay quiet. */
  byUserId?: string | null;
}

/** A notification of its own, not one of the catalogue's beside an email. */
export interface Notification extends NotificationFacts {
  /** A member, or for a child its guardians; or someone on the staff. */
  to: { personId: string } | { userId: string };
  kind: PushKind;
  /** Others can read both on a locked phone. */
  title: string;
  body: string;
  opens: PushScreen;
  /** The same key never makes a second notification for the same account. */
  key: string;
  /** Quiet hours do not hold it. */
  urgent?: boolean;
  sentByUserId?: string;
}

export const PUSH_SKIP = {
  off: 'Has turned off these notifications',
  noPhone: 'Is no longer signed in to the app on any phone',
  noProvider: 'This server no longer sends notifications',
  gone: 'No longer belongs to the gym, or to the child it is about',
  late: 'It would have come too late',
  read: 'Nothing was left to read there',
} as const;

export const PUSH_RECIPIENT = 'OpenJim app';

/**
 * After how many minutes to ask what became of an accepted notification, counted from the answer before. Expo knows after
 * seconds or, when it is busy, half an hour, and forgets after a day. What is unknown by then stays "sent".
 */
const CHECK_MINUTES = [1, 2, 5, 7, 15, 60, 360, 900];
const RECEIPT_BATCH = 300;
/** How long a text waits to hear whether the notification arrived. */
const WAIT_MS = 20 * 60_000;

/** A restored backup, or a worker that stood still, can hold notifications that were due long ago. The email is where that can be read. */
const OLD_NEWS_MS = 12 * 3_600_000;

/** How long until a waiting text looks again. */
export const LOOK_AGAIN_MS = 60_000;

const UNKNOWN = 'so it may or may not have arrived. Not repeated, to avoid showing it twice.';

/** The key of the notifications beside an email, still without the account. An email's key begins with that of its template. */
export const keyBeside = (email: string, emailKey: string) => `${email}_push${emailKey.slice(email.length)}`;

type Person = typeof people.$inferSelect;
interface Addressee {
  userId: string;
  name: string;
  /** The member it is for, or null for staff. */
  person: Person | null;
  /** The child it is about. */
  childId?: string;
}

export interface PusherDeps extends MessengerDeps {
  compose(org: OrgContext, content: MessageContent, data: MergeData): { subject: string | null; text: string };
  commonData(org: OrgContext, person: Person | undefined, name?: string): MergeData;
  loadTemplate(tx: Tx | Db, orgId: string, ref: { key: string }): Promise<{ content: MessageContent } | undefined>;
  finish(m: MessageRow, set: { status: 'skipped' | 'failed' | 'canceled'; detail: string }, now: Date): Promise<void>;
  retryOrFail(m: MessageRow, detail: string, now: Date): Promise<void>;
  putOff(m: MessageRow, until: Date): Promise<void>;
}

export type Pusher = ReturnType<typeof createPusher>;

/** Notifications on phones. They share the queue and the log with email and texts; what differs is here. */
export function createPusher(deps: PusherDeps) {
  const { db, messaging, config, log, finish, retryOrFail, putOff } = deps;

  const provider = (): PushProvider | undefined => (config.systemSender.pushProvider ? messaging.push(config.systemSender.pushProvider) : undefined);

  // Queueing ----------------------------------------------------------------

  /** Who hears of something meant for this person: they themselves, or every guardian of a child, as any of them may be the one to act. */
  async function accountsOf(tx: Tx, orgId: string, personId: string): Promise<Addressee[]> {
    const guardians = await guardiansOf(tx, orgId, personId);
    // Locked, so that whoever deletes their account now waits, and then finds what is written here. One who has has no login.
    const ids = guardians.length ? guardians.map((g) => g.id) : [personId];
    const those = await tx.select().from(people).where(and(eq(people.orgId, orgId), inArray(people.id, ids))).orderBy(asc(people.id)).for('key share');
    return those.flatMap((person) => (person.userId ? [{ userId: person.userId, name: nameOf(person), person, ...(guardians.length ? { childId: personId } : {}) }] : []));
  }

  const reachable = async (tx: Tx, userId: string, service: string): Promise<boolean> =>
    (await tx.execute<{ yes: boolean }>(sql`select app_reachable_by_push(${userId}, ${service}) as yes`)).rows[0]!.yes;

  async function wants(tx: Tx | Db, orgId: string, userId: string, kind: PushKind): Promise<boolean> {
    const [row] = await tx
      .select({ enabled: pushPreferences.enabled })
      .from(pushPreferences)
      .where(and(eq(pushPreferences.orgId, orgId), eq(pushPreferences.userId, userId), eq(pushPreferences.kind, kind)));
    return row?.enabled ?? true;
  }

  /** Write one to the queue for one account, if it has a phone. Whether it goes out, now or before. */
  async function queue(
    tx: Tx,
    org: OrgContext,
    to: Addressee,
    n: NotificationFacts & { kind: PushKind; opens: PushScreen; subject: string; body: string; key: string; urgent: boolean; templateKey?: string; aboutPersonId?: string | undefined; sentByUserId?: string },
  ): Promise<boolean> {
    const service = provider()?.id;
    if (!service || to.userId === n.byUserId || !(await reachable(tx, to.userId, service))) return false;
    const needsId = (PUSH_SCREENS[n.opens.as] as Record<string, { id: boolean }>)[n.opens.to]!.id;
    if (needsId && !n.id) throw new Error(`A notification that opens "${n.opens.to}" has to say which`);
    const link = {
      for: to.userId,
      org: org.id,
      ...n.opens,
      ...(needsId ? { id: n.id } : {}),
      ...(n.opens.as === 'member' && to.childId ? { person: to.childId } : {}),
    } as PushLink;
    const refused = !(await wants(tx, org.id, to.userId, n.kind));
    await tx
      .insert(messages)
      .values({
        orgId: org.id,
        personId: to.person?.id ?? null,
        userId: to.userId,
        aboutPersonId: n.aboutPersonId ?? null,
        channel: 'push',
        category: 'transactional',
        templateKey: n.templateKey ?? null,
        recipient: PUSH_RECIPIENT,
        recipientName: to.name,
        subject: n.subject,
        bodyText: n.body,
        urgent: n.urgent,
        pushKind: n.kind,
        pushLink: link,
        relevantUntil: n.until ?? null,
        status: refused ? 'skipped' : 'queued',
        detail: refused ? PUSH_SKIP.off : null,
        finishedAt: refused ? new Date() : null,
        idempotencyKey: `${n.key}:${to.userId}`,
        sentByUserId: n.sentByUserId ?? null,
      })
      .onConflictDoNothing({ target: [messages.orgId, messages.idempotencyKey] });
    return !refused;
  }

  /**
   * The notification that goes along with an email. It comes on top: the email is what can be looked up later, and a phone
   * says nothing about whether anyone has looked at it. It goes out whether or not the gym sends the email.
   */
  async function queueBeside(tx: Tx, orgId: string, m: Outgoing): Promise<void> {
    const notification = 'key' in m.template ? NOTIFICATIONS.get(m.template.key) : undefined;
    if (!notification || !provider() || !m.key.startsWith(`${notification.beside.email}:`)) return;
    const { kind, opens, email } = notification.beside;
    let to: Addressee[];
    if (opens.as === 'staff') to = m.to?.userId ? [{ userId: m.to.userId, name: m.to.name ?? '', person: null }] : [];
    else to = m.personId ? await accountsOf(tx, orgId, m.personId) : [];
    if (!to.length) return;
    const template = await deps.loadTemplate(tx, orgId, { key: notification.key });
    if (!template) return;
    const org = await orgContext(tx, orgId);
    const aboutId = m.aboutPersonId ?? m.personId;
    const [found] = aboutId ? await tx.select().from(people).where(and(eq(people.orgId, orgId), eq(people.id, aboutId))).for('key share') : [];
    if (found?.deletedAt) return;
    const about = opens.as === 'member' ? found : undefined;
    for (const one of to) {
      const other = one.person && about && about.id !== one.person.id ? about : undefined;
      const childId = other && (one.childId ?? ((await isGuardianOf(tx, orgId, one.person!.id, other.id)) ? other.id : undefined));
      const data = { ...m.data, ...deps.commonData(org, one.person ?? undefined, one.name), ...(other ? { about: { firstName: other.firstName } } : {}) };
      const { subject, text } = deps.compose(org, template.content, data);
      await queue(tx, org, { ...one, ...(childId ? { childId } : {}) }, {
        ...m.push,
        kind, opens, subject: subject!, body: text,
        key: keyBeside(email, m.key),
        urgent: notification.urgent ?? false,
        templateKey: notification.key,
        aboutPersonId: aboutId === one.person?.id ? undefined : aboutId,
      });
    }
  }

  /** Send a notification by itself, inside the caller's transaction. Nothing happens for accounts without the app. Whether it goes to anyone. */
  async function notify(tx: Tx, orgId: string, { to, title, ...n }: Notification): Promise<boolean> {
    const org = await orgContext(tx, orgId);
    let those: Addressee[];
    if ('personId' in to) those = await accountsOf(tx, orgId, to.personId);
    else {
      const staff = await tx.select({ userId: users.id, name: users.name }).from(orgMembers).innerJoin(users, eq(users.id, orgMembers.userId)).where(eq(orgMembers.userId, to.userId));
      those = staff.map((s) => ({ ...s, person: null }));
    }
    let told = false;
    for (const one of those) told = (await queue(tx, org, one, { ...n, subject: title, urgent: n.urgent ?? false })) || told;
    return told;
  }

  /**
   * The messages that make a text superfluous once all of them have arrived: the email about the same thing and the
   * notification beside it, for the same person. Undefined if one of them is not on its way, or there is no time to find out.
   */
  async function sparing(tx: Tx, orgId: string, sms: { key: string; sparedBy: string }, m: Outgoing, account: string | null | undefined, now: Date): Promise<string[] | undefined> {
    if (!account || !provider() || (m.push?.until && m.push.until.getTime() - now.getTime() < 2 * WAIT_MS)) return undefined;
    const email = `${sms.sparedBy}${m.key.slice(sms.key.length)}`;
    const found = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), inArray(messages.idempotencyKey, [email, `${keyBeside(sms.sparedBy, email)}:${account}`]), inArray(messages.status, ['queued', 'sending', 'sent', 'delivered'])));
    return found.length === 2 ? found.map((f) => f.id) : undefined;
  }

  /** Whether a text can be left out, has to wait to find out, or goes. */
  async function verdict(m: MessageRow, now: Date): Promise<'spared' | 'wait' | 'send'> {
    const others = await db.system.select().from(messages).where(inArray(messages.id, m.sparedBy!));
    const arrived = (o: MessageRow) => o.status === 'delivered' || (o.channel === 'email' && o.status === 'sent');
    if (others.length === m.sparedBy!.length && others.every(arrived)) return 'spared';
    // One that has been refused once is not waited for. Quiet hours can have put all of them off, hence the latest time.
    const open = others.every((o) => arrived(o) || ['sending', 'sent'].includes(o.status) || (o.status === 'queued' && o.attempts === 0));
    const since = Math.max(m.createdAt.getTime(), ...others.map((o) => Math.max(o.sendAfter.getTime(), o.sentAt?.getTime() ?? 0)));
    return open && now.getTime() < since + WAIT_MS ? 'wait' : 'send';
  }

  // Delivery ----------------------------------------------------------------

  /** Whether the account may still see this: it can have left the staff, the gym or the family since. */
  async function stillTheirs(m: MessageRow): Promise<boolean> {
    const link = m.pushLink!;
    if (link.as === 'staff') return (await db.system.select({ id: orgMembers.userId }).from(orgMembers).where(and(eq(orgMembers.orgId, m.orgId!), eq(orgMembers.userId, m.userId!)))).length > 0;
    const [person] = await db.system.select({ id: people.id }).from(people).where(and(eq(people.orgId, m.orgId!), eq(people.id, m.personId!), eq(people.userId, m.userId!)));
    return person !== undefined && (!link.person || (await isGuardianOf(db.system, m.orgId!, person.id, link.person)));
  }

  type Device = typeof pushDevices.$inferSelect;

  /** The phones a claimed message goes to, or undefined when it has been dealt with. */
  async function prepare(m: MessageRow, service: PushProvider | undefined, now: Date): Promise<Device[] | undefined> {
    const skip = async (detail: string): Promise<undefined> => {
      await finish(m, { status: 'skipped', detail }, now);
      return undefined;
    };
    // Erased while it was being sent.
    if (!m.recipient) {
      await finish(m, { status: 'canceled', detail: CALLED_OFF.account }, now);
      return undefined;
    }
    if (!service) return skip(PUSH_SKIP.noProvider);
    if ((m.relevantUntil && m.relevantUntil <= now) || now.getTime() - m.sendAfter.getTime() > OLD_NEWS_MS) return skip(PUSH_SKIP.late);
    if (!(await stillTheirs(m))) return skip(PUSH_SKIP.gone);
    if (await isRead(db.system, m.orgId!, m.idempotencyKey)) return skip(PUSH_SKIP.read);
    if (!(await wants(db.system, m.orgId!, m.userId!, m.pushKind!))) return skip(PUSH_SKIP.off);
    if (!m.urgent) {
      const org = await orgContext(db.system, m.orgId!);
      const resume = afterQuietHours(now, org.timezone, org.settings.quietStart, org.settings.quietEnd);
      // What would be over by the morning goes at once.
      if (resume > now && !(m.relevantUntil && m.relevantUntil <= resume)) {
        await putOff(m, resume);
        return undefined;
      }
    }
    const devices = await db.system
      .select({ device: pushDevices })
      .from(pushDevices)
      .innerJoin(sessions, eq(sessions.id, pushDevices.sessionId))
      .where(and(eq(pushDevices.userId, m.userId!), eq(pushDevices.service, service.id), gt(sessions.expiresAt, now)));
    return devices.length ? devices.map((d) => d.device) : skip(PUSH_SKIP.noPhone);
  }

  /** Forget a phone the service says is gone, unless the app there has registered again since. */
  const forget = (tx: Tx | Db, deviceId: string, asOf: Date) => tx.delete(pushDevices).where(and(eq(pushDevices.id, deviceId), lte(pushDevices.refreshedAt, asOf)));

  const operatorsBusiness = (r: PushRejection) => r.reason === 'sender_not_ready' || r.reason === 'unauthorized';

  async function settle(m: MessageRow, service: PushProvider, sent: Array<{ device: Device; result: PushResult }>, asked: Date, now: Date): Promise<void> {
    for (const { device, result } of sent) if (result.status === 'rejected' && result.reason === 'device_gone') await forget(db.system, device.id, asked);
    const accepted = sent.flatMap(({ device, result }) => (result.status === 'accepted' ? [{ deviceId: device.id, receiptId: result.receiptId }] : []));
    if (accepted.length) {
      await db.system.transaction(async (tx) => {
        // Someone can sign out while it is being sent, and their phone is then no longer known.
        const known = new Set((await tx.select({ id: pushDevices.id }).from(pushDevices).where(inArray(pushDevices.id, accepted.map((a) => a.deviceId))).for('key share')).map((d) => d.id));
        await tx.insert(pushReceipts).values(
          accepted.map((a) => ({
            service: service.id, receiptId: a.receiptId, messageId: m.id, deviceId: known.has(a.deviceId) ? a.deviceId : null,
            sentAt: asked, checkAt: new Date(now.getTime() + CHECK_MINUTES[0]! * 60_000),
          })),
        );
        const [row] = await tx
          .update(messages)
          .set({ status: 'sent', sentAt: now, detail: null })
          .where(and(eq(messages.id, m.id), eq(messages.status, 'sending')))
          .returning();
        if (row) await emit(tx, row.orgId!, 'message.sent', { messageId: row.id, personId: row.personId, channel: row.channel });
      });
      return;
    }
    const lost = sent.find((s) => s.result.status === 'unknown')?.result as Extract<PushResult, { status: 'unknown' }> | undefined;
    if (lost) return finish(m, { status: 'failed', detail: `${lost.message}, ${UNKNOWN}` }, now);
    const refusals = sent.map((s) => s.result as PushRejection);
    const again = refusals.find((r) => r.retryable);
    if (again) return retryOrFail(m, again.message, now);
    const worst = refusals.find(operatorsBusiness) ?? refusals[0]!;
    if (operatorsBusiness(worst)) log.error({ messageId: m.id, provider: service.id, reason: worst.reason }, worst.message);
    await finish(m, { status: 'failed', detail: worst.message }, now);
  }

  /** Send claimed messages, those to all phones in one go, as the service wants. */
  async function deliver(claimed: MessageRow[], now: Date): Promise<void> {
    if (!claimed.length) return;
    const service = provider();
    const ready: Array<{ m: MessageRow; devices: Device[] }> = [];
    for (const m of claimed) {
      try {
        const devices = await prepare(m, service, now);
        if (devices) ready.push({ m, devices });
      } catch (err) {
        // Left as "sending" without a provider, so it is tried again as an interrupted one.
        log.error({ err, messageId: m.id }, 'message delivery failed');
      }
    }
    if (!ready.length) return;
    await db.system.update(messages).set({ provider: service!.id }).where(inArray(messages.id, ready.map((r) => r.m.id)));
    const asked = new Date();
    const results = await service!.send(ready.flatMap(({ m, devices }) => devices.map((d) => toInput(m, d.token))));
    let next = 0;
    for (const { m, devices } of ready) {
      const sent = devices.map((device) => ({ device, result: results[next++]! }));
      try {
        await settle(m, service!, sent, asked, now);
      } catch (err) {
        log.error({ err, messageId: m.id }, 'could not record a notification');
      }
    }
  }

  const toInput = (m: MessageRow, token: string): PushInput => ({
    messageId: m.id,
    token,
    title: m.subject!,
    body: m.bodyText,
    data: m.pushLink as Record<string, string>,
    urgent: m.urgent,
    ...(m.relevantUntil ? { expiresAt: m.relevantUntil } : {}),
  });

  /** Ask what became of accepted ones. Claimed with SKIP LOCKED and put off first, so several workers can do this and none is asked about twice. */
  async function checkReceipts(now = new Date(), onlyOrg?: string): Promise<number> {
    const service = provider();
    if (!service) return 0;
    const claimed = await db.system.transaction(async (tx) => {
      const due = await tx
        .select({ receiptId: pushReceipts.receiptId, checks: pushReceipts.checks })
        .from(pushReceipts)
        .where(
          and(
            eq(pushReceipts.service, service.id),
            lte(pushReceipts.checkAt, now),
            onlyOrg ? sql`exists (select 1 from ${messages} where ${messages.id} = ${pushReceipts.messageId} and ${messages.orgId} = ${onlyOrg})` : undefined,
          ),
        )
        .orderBy(asc(pushReceipts.checkAt))
        .limit(RECEIPT_BATCH)
        .for('update', { skipLocked: true });
      if (!due.length) return [];
      const minutes = sql`(${sql.param(`{${CHECK_MINUTES.join(',')}}`)}::int[])[least(${pushReceipts.checks} + 2, ${sql.raw(String(CHECK_MINUTES.length))})]`;
      return tx
        .update(pushReceipts)
        .set({ checks: sql`${pushReceipts.checks} + 1`, checkAt: sql`${now.toISOString()}::timestamptz + ${minutes} * interval '1 minute'` })
        .where(and(eq(pushReceipts.service, service.id), inArray(pushReceipts.receiptId, due.map((d) => d.receiptId))))
        .returning();
    });
    if (!claimed.length) return 0;
    const answers = await service.receipts(claimed.map((c) => c.receiptId));
    for (const c of claimed) {
      const answer = answers.get(c.receiptId);
      if (!answer && c.checks < CHECK_MINUTES.length) continue;
      if (answer?.status === 'rejected' && operatorsBusiness(answer)) log.error({ messageId: c.messageId, provider: service.id, reason: answer.reason }, answer.message);
      // By itself, and then the receipt before the message: whoever signs out or deletes their account locks them in this order.
      if (answer?.status === 'rejected' && answer.reason === 'device_gone' && c.deviceId) await forget(db.system, c.deviceId, c.sentAt);
      await db.system.transaction(async (tx) => {
        const [mine] = await tx.delete(pushReceipts).where(and(eq(pushReceipts.service, service.id), eq(pushReceipts.receiptId, c.receiptId))).returning();
        if (!mine || !answer) return;
        const [m] = await tx.select().from(messages).where(eq(messages.id, c.messageId)).for('update');
        if (m?.status !== 'sent') return;
        const base = { messageId: m.id, personId: m.personId, channel: m.channel };
        if (answer.status === 'delivered') {
          await tx.update(messages).set({ status: 'delivered', finishedAt: now }).where(eq(messages.id, m.id));
          await emit(tx, m.orgId!, 'message.delivered', base);
          return;
        }
        // One phone is enough, so it has failed only when none of them is left to hope for.
        const [other] = await tx.select({ id: pushReceipts.receiptId }).from(pushReceipts).where(eq(pushReceipts.messageId, m.id)).limit(1);
        if (other) return;
        await tx.update(messages).set({ status: 'failed', detail: answer.message, finishedAt: now }).where(eq(messages.id, m.id));
        await emit(tx, m.orgId!, 'message.failed', { ...base, status: 'failed', detail: answer.message });
      });
    }
    return claimed.length;
  }

  // Devices and preferences ---------------------------------------------------

  async function device(sessionId: string) {
    const service = provider()?.id ?? null;
    const [row] = service ? await db.system.select({ id: pushDevices.id }).from(pushDevices).where(and(eq(pushDevices.sessionId, sessionId), eq(pushDevices.service, service))) : [];
    return { service, registered: row !== undefined };
  }

  /** Remember the phone a session is on. Whoever was signed in there before no longer gets anything on it. False when the session has just ended. */
  function registerDevice(session: { id: string; userId: string }, d: Pick<Device, 'service' | 'token' | 'platform'>): Promise<boolean> {
    return db.system.transaction(async (tx) => {
      // The account first, as when it is deleted.
      const [account] = await tx.select({ id: users.id }).from(users).where(eq(users.id, session.userId)).for('key share');
      if (!account) return false;
      // Two calls of one session wait for each other here, and signing out at this moment for both.
      const [live] = await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, session.id)).for('update');
      if (!live) return false;
      await tx.delete(pushDevices).where(and(eq(pushDevices.sessionId, session.id), sql`(${pushDevices.service}, ${pushDevices.token}) <> (${d.service}, ${d.token})`));
      const values = { ...d, userId: session.userId, sessionId: session.id };
      await tx
        .insert(pushDevices)
        .values({ id: randomUUID(), ...values })
        .onConflictDoUpdate({ target: [pushDevices.service, pushDevices.token], set: { ...values, refreshedAt: sql`clock_timestamp()` } });
      return true;
    });
  }

  const removeDevice = async (sessionId: string) => void (await db.system.delete(pushDevices).where(eq(pushDevices.sessionId, sessionId)));

  async function preferences<S extends keyof typeof PUSH_KINDS>(tx: Tx, orgId: string, userId: string, side: S) {
    const rows = await tx.select().from(pushPreferences).where(and(eq(pushPreferences.orgId, orgId), eq(pushPreferences.userId, userId)));
    const chosen = new Map<string, boolean>(rows.map((r) => [r.kind, r.enabled]));
    return Object.fromEntries(Object.keys(PUSH_KINDS[side]).map((kind) => [kind, chosen.get(kind) ?? true])) as Record<keyof (typeof PUSH_KINDS)[S], boolean>;
  }

  async function setPreferences(tx: Tx, orgId: string, userId: string, changes: Partial<Record<PushKind, boolean | undefined>>): Promise<void> {
    for (const [kind, enabled] of Object.entries(changes) as Array<[PushKind, boolean | undefined]>) {
      if (enabled === undefined) continue;
      await tx
        .insert(pushPreferences)
        .values({ orgId, userId, kind, enabled })
        .onConflictDoUpdate({ target: [pushPreferences.orgId, pushPreferences.userId, pushPreferences.kind], set: { enabled, updatedAt: sql`now()` } });
    }
  }

  return { provider, queueBeside, notify, sparing, verdict, deliver, checkReceipts, device, registerDevice, removeDevice, preferences, setPreferences };
}
