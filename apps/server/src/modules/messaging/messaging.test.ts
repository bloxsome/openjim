import { randomBytes, randomUUID } from 'node:crypto';
import { ResendEmailProvider } from '@openjim/email-resend';
import { FakeEmailProvider, type DeliveryEvent, type MessagingWebhookRequest, type SmsEvent } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, refusal, registerOwner, startHarness, unique, type Actor, type Harness } from '../../test/harness.js';
import { afterQuietHours, toE164 } from './address.js';
import type { Outgoing } from './messenger.js';
import { SKIP } from './objections.js';

/** An email account each gym connects with its own key. */
class OwnEmail extends FakeEmailProvider {
  override readonly id = 'own-email';
  readonly credentialFields = [{ key: 'apiKey', label: 'API key', secret: true }];
  async verifyCredentials(c: Record<string, string>) {
    if (c.apiKey !== 'good') throw new Error('This key was not accepted');
  }
}

let h: Harness;
let own: OwnEmail;
beforeAll(async () => {
  own = new OwnEmail('own-secret');
  h = await startHarness({
    messagingProviders: [own, new ResendEmailProvider({ credentials: async () => undefined })],
    env: { SECRETS_KEY: randomBytes(32).toString('base64'), PUBLIC_API_URL: 'https://api.gym.example' },
  });
});
afterAll(() => h.close());

const call = (actor: Actor, method: string, path: string, payload?: object) =>
  h.app.inject({ method: method as 'GET', url: `/v1${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });

async function addPerson(owner: Actor, fields: object = {}) {
  const res = await call(owner, 'POST', `/orgs/${owner.orgId}/people`, { firstName: 'Pat', lastName: 'Person', email: `pat-${unique()}@example.com`, phone: '(555) 010-1234', ...fields });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; email: string };
}

const queue = (orgId: string, m: Partial<Outgoing> & Pick<Outgoing, 'template'>) =>
  h.db.withOrg(orgId, (tx) => h.messenger.enqueue(tx, orgId, { key: randomUUID(), ...m }));
const message = async (id: string) => (await h.db.pool.query('select * from messages where id = $1', [id])).rows[0];
const MARKETING = { channel: 'email' as const, category: 'marketing' as const, subject: 'Offer', body: 'Hi {{person.firstName}}' };
const NOTE = { channel: 'email' as const, category: 'transactional' as const, subject: 'Note', body: 'Hi {{person.firstName}}' };
const TEXT = { channel: 'sms' as const, category: 'transactional' as const, body: 'Hello' };

/** Deliver a signed provider webhook over HTTP. */
const webhook = (path: string, signed: MessagingWebhookRequest) =>
  h.app.inject({
    method: 'POST',
    url: `/v1/webhooks/${path}`,
    headers: { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) },
    payload: signed.rawBody,
  });

describe('sending', () => {
  it('sends the same request once and records what happened', async () => {
    const owner = await registerOwner(h);
    const person = await addPerson(owner);
    const requestId = randomUUID();
    const send = () => call(owner, 'POST', `/orgs/${owner.orgId}/people/${person.id}/messages`, { requestId, message: { channel: 'email', subject: 'Hello {{person.firstName}}', body: 'From {{gym.name}}' } });
    const first = await send();
    expect(first.statusCode).toBe(202);
    expect((await send()).json().id).toBe(first.json().id);

    // Two workers at once still send it once.
    await Promise.all([h.deliverMessages(owner.orgId), h.deliverMessages(owner.orgId)]);
    const sent = h.email.sent.filter((s) => s.input.to.address === person.email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.input).toMatchObject({ subject: 'Hello Pat', from: { name: 'Iron Works' } });
    const detail = (await call(owner, 'GET', `/orgs/${owner.orgId}/messages/${first.json().id}`)).json();
    expect(detail).toMatchObject({ status: 'sent', personId: person.id });
    expect(detail.bodyText).toContain('From Iron Works');
    const events = await h.db.pool.query("select type from outbox_events where org_id = $1 and type like 'message.%'", [owner.orgId]);
    expect(events.rows).toEqual([{ type: 'message.sent' }]);
  });

  it('says so when a request is repeated with something else in it', async () => {
    const owner = await registerOwner(h);
    const person = await addPerson(owner);
    const base = `/orgs/${owner.orgId}`;
    const text = { channel: 'email', subject: 'Hello', body: 'Dear {{person.firstName}}' };
    for (const own of [false, true]) {
      const { id: templateId } = (await call(owner, 'POST', `${base}/message-templates`, { name: 'Tip', category: 'transactional', ...text })).json();
      const [sent, instead] = own ? [{ templateId }, { message: text }] : [{ message: text }, { templateId }];
      const requestId = randomUUID();
      const send = (body: object) => call(owner, 'POST', `${base}/people/${person.id}/messages`, { requestId, ...body });
      const { id } = (await send(sent)).json();
      for (const other of [{ message: { ...text, body: 'Bye' } }, { message: { ...text, subject: 'Bye' } }, instead]) {
        expect(await refusal(send(other))).toEqual([409, 'already_sent']);
      }
      // What it says was settled then, whatever has become of the person and the template.
      await call(owner, 'PATCH', `${base}/people/${person.id}`, { firstName: 'Kim' });
      await call(owner, 'DELETE', `${base}/message-templates/${templateId}`);
      await h.deliverMessages(owner.orgId);
      expect((await send(sent)).json()).toMatchObject({ id, status: 'sent' });
    }
  });

  it('links to the member page only for people who can sign in there', async () => {
    const owner = await registerOwner(h);
    const member = await addMemberWithAccount(h, owner.orgId);
    const prospect = await addPerson(owner, { phone: '+12125550188' });
    const body = 'You are in.\n\n[Manage my bookings]({{gym.url}})\n\nIf you cannot make it, cancel at {{gym.url}}';
    const page = 'http://localhost:3000/member';
    const text = async (personId: string, m: Partial<Outgoing> = {}) => (await queue(owner.orgId, { template: { ...NOTE, body }, personId, ...m }))!.bodyText.split('\n\n--')[0];
    expect(await text(member.personId)).toBe(`You are in.\n\nManage my bookings: ${page}\n\nIf you cannot make it, cancel at ${page}`);
    expect(await text(prospect.id)).toBe('You are in.');
    expect(await text(prospect.id, { template: { ...TEXT, body: `{{gym.name}}: ${body}` } })).toBe('Iron Works: You are in.');

    // Built-in messages link to it by another field, which can also be a link that works without an account.
    const failed = (url: string) => ({ template: { key: 'billing.payment_failed' }, data: { invoice: { amount: '$5', description: 'a towel', nextStep: '' }, link: { url } } });
    expect(await text(prospect.id, failed(page))).not.toMatch(/http|Open my account/);
    expect(await text(prospect.id, failed('http://localhost:3000/booking/abc'))).toContain('Open my account: http://localhost:3000/booking/abc');
    expect(await text(member.personId, failed(page))).toContain(`Open my account: ${page}`);

    const nothing = await queue(owner.orgId, { template: { ...TEXT, body: 'Book at {{gym.url}}' }, personId: prospect.id });
    expect(nothing).toMatchObject({ status: 'skipped', detail: SKIP.onlyLink });
  });

  it('sends marketing only with consent, a postal address and a working unsubscribe', async () => {
    const owner = await registerOwner(h);
    const person = await addPerson(owner);
    expect(await queue(owner.orgId, { template: MARKETING, personId: person.id })).toMatchObject({ status: 'skipped', detail: SKIP.noPostalAddress });
    await call(owner, 'PATCH', `/orgs/${owner.orgId}/messaging`, { postalAddress: '1 Main St' });
    expect(await queue(owner.orgId, { template: MARKETING, personId: person.id })).toMatchObject({ status: 'skipped', detail: SKIP.noConsent });
    expect(await queue(owner.orgId, { template: NOTE, personId: person.id })).toMatchObject({ status: 'queued' });

    const prefs = await call(owner, 'PATCH', `/orgs/${owner.orgId}/people/${person.id}/messaging`, { marketingEmail: true });
    expect(prefs.json()).toEqual({ marketingEmail: true, marketingSms: false, serviceSms: true, blocked: [] });
    const allowed = (await queue(owner.orgId, { template: MARKETING, personId: person.id }))!;
    const later = (await queue(owner.orgId, { template: MARKETING, personId: person.id, sendAfter: new Date(Date.now() + 3_600_000) }))!;
    await h.deliverMessages(owner.orgId);
    const sent = h.email.sent.find((s) => s.input.messageId === allowed.id)!;
    expect(sent.input.text).toContain('1 Main St');
    expect(sent.input.html).toContain(`/unsubscribe?m=${allowed.id}`);
    expect(sent.input.headers!['List-Unsubscribe']).toBe(`<https://api.gym.example/v1/public/unsubscribe/${allowed.id}>`);

    // Opening the link changes nothing (mail scanners open links); the one-click form post does.
    const url = `/v1/public/unsubscribe/${allowed.id}`;
    expect((await h.app.inject({ url })).json()).toEqual({ orgName: 'Iron Works', brandColor: null, channel: 'email', subscribed: true });
    const posted = await h.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    expect(posted.json()).toMatchObject({ subscribed: false });
    const { rows: consents } = await h.db.pool.query("select message_id from message_consents where person_id = $1 and source = 'unsubscribe_link'", [person.id]);
    expect(consents).toEqual([{ message_id: allowed.id }]);
    // Already queued, but the person has since said no.
    await h.deliverMessages(owner.orgId, new Date(Date.now() + 7_200_000));
    expect(await message(later.id)).toMatchObject({ status: 'skipped', detail: SKIP.noConsent });
    expect((await h.app.inject({ url: `/v1/public/unsubscribe/${randomUUID()}` })).statusCode).toBe(404);
  });

  it('retries what the provider may accept later, gives up on what it will not, and never repeats an uncertain text', async () => {
    const owner = await registerOwner(h);
    const start = Date.now() + 1000;
    const busy = (await queue(owner.orgId, { template: NOTE, to: { address: 'busy@example.com' } }))!;
    const reject = (await queue(owner.orgId, { template: NOTE, to: { address: 'reject@example.com' } }))!;
    const lostEmail = (await queue(owner.orgId, { template: NOTE, to: { address: 'lost@example.com' } }))!;
    await h.db.pool.query("insert into org_messaging_settings (org_id, quiet_start, quiet_end) values ($1, '00:00', '00:00')", [owner.orgId]);
    const lostText = (await queue(owner.orgId, { template: TEXT, to: { address: '+15550000003' } }))!;
    await h.deliverMessages(owner.orgId, new Date(start));
    expect(await message(busy.id)).toMatchObject({ status: 'queued', attempts: 1 });
    expect(await message(lostEmail.id)).toMatchObject({ status: 'queued' });
    expect(await message(reject.id)).toMatchObject({ status: 'failed' });
    expect((await message(lostText.id)).detail).toContain('may or may not have been sent');
    expect(await h.deliverMessages(owner.orgId, new Date(start + 30_000))).toBe(0);
    for (const minutes of [2, 10, 60, 300]) await h.deliverMessages(owner.orgId, new Date(start + minutes * 60_000));
    expect(await message(busy.id)).toMatchObject({ status: 'failed', attempts: 5, detail: 'Too many messages' });
    // The refused address is not tried again.
    expect(await queue(owner.orgId, { template: NOTE, to: { address: 'Reject@example.com' } })).toMatchObject({ status: 'skipped', detail: SKIP.bounce });
  });

  it('picks up a send a crashed worker left behind, only when repeating is safe', async () => {
    const owner = await registerOwner(h);
    const email = (await queue(owner.orgId, { template: NOTE, to: { address: `crash-${unique()}@example.com` } }))!;
    const text = (await queue(owner.orgId, { template: TEXT, to: { address: '+15550107777' } }))!;
    await h.db.pool.query("update messages set status = 'sending', attempts = 1, claimed_at = now() - interval '10 minutes', provider = 'fake-' || channel where id in ($1, $2)", [email.id, text.id]);
    await h.deliverMessages(owner.orgId);
    await h.deliverMessages(owner.orgId, new Date(Date.now() + 120_000));
    expect(await message(email.id)).toMatchObject({ status: 'sent' });
    expect(await message(text.id)).toMatchObject({ status: 'failed' });
  });
});

describe('texts', () => {
  it('waits for morning at the gym, unless the message is urgent', async () => {
    const owner = await registerOwner(h);
    await h.db.pool.query("insert into locations (org_id, name, timezone) values ($1, 'Main', 'America/New_York')", [owner.orgId]);
    const person = await addPerson(owner);
    const text = (await queue(owner.orgId, { template: TEXT, personId: person.id }))!;
    expect(text.recipient).toBe('+15550101234');
    await h.db.pool.query("insert into message_templates (org_id, key, name, channel, category, body, enabled) values ($1, 'booking.class_canceled_sms', 'x', 'sms', 'transactional', 'Canceled', true)", [owner.orgId]);
    const urgent = (await queue(owner.orgId, { template: { key: 'booking.class_canceled_sms' }, personId: person.id }))!;
    const tonight = new Date('2030-01-16T04:00:00Z'); // 23:00 on the 15th in New York
    await h.deliverMessages(owner.orgId, tonight);
    expect((await message(urgent.id)).status).toBe('sent');
    expect(await message(text.id)).toMatchObject({ status: 'queued', attempts: 0, send_after: new Date('2030-01-16T13:00:00Z') });
    await h.deliverMessages(owner.orgId, new Date('2030-01-16T13:00:00Z'));
    expect((await message(text.id)).status).toBe('sent');
  });

  it('honors STOP and START', async () => {
    const owner = await registerOwner(h);
    // Its own number: a STOP to the shared number applies to every gym on it.
    const phone = `+1555${String(Date.now()).slice(-7)}`;
    const person = await addPerson(owner, { phone });
    const inbound = (keyword: 'stop' | 'start'): SmsEvent[] => [{ type: 'inbound', providerMessageId: randomUUID(), from: phone, to: '+15559990000', body: keyword, keyword }];
    expect((await webhook('sms/fake-sms', h.sms.signWebhook(inbound('stop')))).statusCode).toBe(204);
    const blocked = (await queue(owner.orgId, { template: TEXT, personId: person.id }))!;
    await h.deliverMessages(owner.orgId);
    expect(await message(blocked.id)).toMatchObject({ status: 'skipped', detail: SKIP.stop });
    await webhook('sms/fake-sms', h.sms.signWebhook(inbound('start')));
    const again = (await queue(owner.orgId, { template: { ...TEXT, body: 'Noon' }, personId: person.id }))!;
    await h.deliverMessages(owner.orgId, new Date('2030-06-01T12:00:00Z'));
    expect((await message(again.id)).status).toBe('sent');
  });

  it('understands how people write phone numbers', () => {
    expect(toE164('555.010.1234', '1')).toBe('+15550101234');
    expect(toE164('1 (555) 010-1234', '1')).toBe('+15550101234');
    expect(toE164('07700 900123', '44')).toBe('+447700900123');
    expect(toE164('0044 7700 900123', '1')).toBe('+447700900123');
    for (const bad of ['', '12345', 'call me', '555-010-1234 ext 5']) expect(toE164(bad, '1')).toBeUndefined();
  });

  it('computes the end of quiet hours', () => {
    const at = (iso: string, start = '21:00', end = '08:00') => afterQuietHours(new Date(iso), 'UTC', start, end).toISOString();
    expect(at('2030-01-01T12:00:00.000Z')).toBe('2030-01-01T12:00:00.000Z');
    expect(at('2030-01-01T21:00:00.000Z')).toBe('2030-01-02T08:00:00.000Z');
    expect(at('2030-01-01T07:59:00.000Z')).toBe('2030-01-01T08:00:00.000Z');
    expect(at('2030-01-01T13:00:00.000Z', '12:00', '14:00')).toBe('2030-01-01T14:00:00.000Z');
    expect(at('2030-01-01T23:00:00.000Z', '09:00', '09:00')).toBe('2030-01-01T23:00:00.000Z');
  });
});

describe('delivery reports', () => {
  async function sentNote(owner: Actor) {
    const person = await addPerson(owner);
    const m = (await queue(owner.orgId, { template: NOTE, personId: person.id }))!;
    await h.deliverMessages(owner.orgId);
    return { person, id: m.id, providerMessageId: (await message(m.id)).provider_message_id as string };
  }

  it('does not use an address again after a hard bounce', async () => {
    const owner = await registerOwner(h);
    const { person, id, providerMessageId } = await sentNote(owner);
    const report = (events: DeliveryEvent[]) => webhook('email/fake-email', h.email.signWebhook(events));
    await report([{ type: 'delivered', providerMessageId }]);
    expect((await message(id)).status).toBe('delivered');
    await report([{ type: 'bounced', permanent: true, detail: 'No such mailbox', providerMessageId }]);
    await report([{ type: 'delivered', providerMessageId }]); // late and out of order
    expect(await message(id)).toMatchObject({ status: 'bounced', detail: 'No such mailbox' });
    expect(await queue(owner.orgId, { template: NOTE, personId: person.id })).toMatchObject({ status: 'skipped', detail: SKIP.bounce });
    const view = (await call(owner, 'GET', `/orgs/${owner.orgId}/people/${person.id}/messaging`)).json();
    expect(view.blocked).toEqual([{ channel: 'email', address: person.email, reason: 'bounce' }]);
  });

  it('rejects unsigned reports and ones signed for another account', async () => {
    const owner = await registerOwner(h);
    const { id, providerMessageId } = await sentNote(owner);
    const signed = h.email.signWebhook([{ type: 'complained', providerMessageId }]);
    expect((await webhook('email/fake-email', { ...signed, headers: {} })).statusCode).toBe(400);
    // Correctly signed, but on a gym's address: it may only touch what that gym's own account sent.
    expect((await webhook(`email/fake-email/${owner.orgId}`, signed)).statusCode).toBe(204);
    expect((await message(id)).status).toBe('sent');
  });
});

describe('replies and complaints', () => {
  it('stops marketing to someone who reports a message as spam, and says why', async () => {
    const owner = await registerOwner(h);
    const person = await addPerson(owner);
    const prefs = `/orgs/${owner.orgId}/people/${person.id}/messaging`;
    expect((await call(owner, 'PATCH', prefs, { marketingEmail: true })).statusCode).toBe(200);
    const m = (await queue(owner.orgId, { template: NOTE, personId: person.id }))!;
    await h.deliverMessages(owner.orgId);
    const { provider_message_id: providerMessageId } = await message(m.id);
    const report = h.email.signWebhook([{ type: 'complained', providerMessageId }]);
    await webhook('email/fake-email', report);
    await webhook('email/fake-email', report);
    expect((await message(m.id)).status).toBe('complained');
    const { rows } = await h.db.pool.query("select granted from message_consents where person_id = $1 and source = 'complaint'", [person.id]);
    expect(rows).toEqual([{ granted: false }]);
    expect((await call(owner, 'GET', `/orgs/${owner.orgId}/people/${person.id}/messaging`)).json()).toMatchObject({
      marketingEmail: false,
      blocked: [{ channel: 'email', address: person.email, reason: 'complaint' }],
    });
    // Not even a receipt: the next complaint would hurt every other member's mail.
    expect(await queue(owner.orgId, { template: NOTE, personId: person.id })).toMatchObject({ status: 'skipped', detail: SKIP.complaint });
  });

  it('attributes a text to the gym whose number it was sent to, and to the person it last wrote to there', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const phone = `+1555${String(Date.now()).slice(-7)}`;
    const person = await addPerson(owner, { phone });
    await queue(owner.orgId, { template: TEXT, personId: person.id });
    const reply = (from: string, body: string) =>
      webhook(`sms/fake-sms/${owner.orgId}`, h.sms.signWebhook([{ type: 'inbound', providerMessageId: randomUUID(), from, to: '+15559990000', body }]));
    await reply(phone, 'Is the 6 pm class on?');
    await reply('+15550009999', 'x'.repeat(3000));
    // The shared number: nobody can tell which gym it was meant for.
    await webhook('sms/fake-sms', h.sms.signWebhook([{ type: 'inbound', providerMessageId: randomUUID(), from: phone, to: '+15559990000', body: 'Hello?' }]));
    const received = async (orgId: string) =>
      (await h.db.pool.query("select payload from outbox_events where org_id = $1 and type = 'message.received' order by occurred_at", [orgId])).rows.map((r) => r.payload);
    expect(await received(owner.orgId)).toEqual([
      { personId: person.id, channel: 'sms', from: phone, body: 'Is the 6 pm class on?', conversationId: expect.any(String), needsAnswer: true },
      { personId: null, channel: 'sms', from: '+15550009999', body: 'x'.repeat(2000), conversationId: expect.any(String), needsAnswer: true },
    ]);
    expect(await received(other.orgId)).toEqual([]);
  });

  it('takes a text that is reported twice once', async () => {
    const owner = await registerOwner(h);
    const phone = `+1555${String(Date.now()).slice(-7)}`;
    const text = (body: string, keyword?: 'stop' | 'start') =>
      h.sms.signWebhook([{ type: 'inbound', providerMessageId: randomUUID(), from: phone, to: '+15559990000', body, ...(keyword ? { keyword } : {}) }]);
    const [start, stop] = [text('START', 'start'), text('STOP', 'stop')];
    const at = `sms/fake-sms/${owner.orgId}`;
    await Promise.all([webhook(at, start), webhook(at, start)]);
    await webhook(at, stop);
    // Late, it would otherwise undo the STOP that came after it.
    expect((await webhook(at, start)).statusCode).toBe(204);
    const { rows } = await h.db.pool.query("select payload->>'body' as body from outbox_events where org_id = $1 and type = 'message.received' order by occurred_at", [owner.orgId]);
    expect(rows).toEqual([{ body: 'START' }, { body: 'STOP' }]);
    expect((await h.db.pool.query('select reason from message_suppressions where org_id = $1 and address = $2', [owner.orgId, phone])).rows).toEqual([{ reason: 'stop' }]);
  });

  it('sends a browser that opens the unsubscribe header’s address to the page for it', async () => {
    const id = randomUUID();
    const res = await h.app.inject({ url: `/v1/public/unsubscribe/${id}`, headers: { accept: 'text/html,*/*' } });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`http://localhost:3000/unsubscribe?m=${id}`);
  });
});

describe('settings, templates and access', () => {
  it('shows how the gym sends and what it could connect, to those who may see it', async () => {
    const owner = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    const desk = await addStaff(h, owner, 'Front desk');
    const path = `/orgs/${owner.orgId}/messaging`;
    expect((await call(desk, 'GET', path)).json()).toMatchObject({
      email: { provider: null, ready: true, marketingReady: false, marketingDetail: SKIP.noPostalAddress, webhookUrl: null },
      sms: { ready: true, marketingReady: true },
    });
    expect((await call(coach, 'GET', path)).statusCode).toBe(403);
    expect((await call(desk, 'GET', `${path}/providers`)).statusCode).toBe(403);
    const providers = async () => (await call(owner, 'GET', `${path}/providers`)).json() as Array<{ id: string }>;
    expect((await providers()).find((p) => p.id === 'own-email')).toMatchObject({ channel: 'email', connected: false, connectable: true, credentialFields: [{ key: 'apiKey' }] });

    await call(owner, 'PATCH', path, { emailFrom: 'hello@ironworks.example' });
    await call(owner, 'PUT', `${path}/providers/email`, { provider: 'own-email', credentials: { apiKey: 'good' } });
    const listed = await providers();
    expect(listed.find((p) => p.id === 'own-email')).toMatchObject({ connected: true });
    expect(JSON.stringify(listed)).not.toContain('good');
    expect((await call(owner, 'PATCH', path, { emailFrom: null })).statusCode).toBe(400);
    await call(owner, 'PUT', `${path}/providers/email`, { provider: null });
    expect((await call(owner, 'PATCH', path, { emailFrom: null })).json().email).toMatchObject({ provider: null, ready: true });
  });

  it('refuses texts and test messages that could not arrive', async () => {
    const owner = await registerOwner(h);
    const refusal = async (path: string, payload: object) => {
      const res = await call(owner, 'POST', `/orgs/${owner.orgId}${path}`, payload);
      expect(res.statusCode).toBe(400);
      return res.json().error.message as string;
    };
    expect(await refusal('/messaging/test', { channel: 'sms', category: 'transactional', body: 'Hi' })).toBe('Enter the phone number to send the test to');
    expect(await refusal('/messaging/test', { channel: 'sms', category: 'transactional', body: 'Hi', to: '12345' })).toBe('That does not look like a phone number');
    expect(await refusal('/messaging/test', { channel: 'email', category: 'transactional', subject: 'Hi', body: 'Hi', to: 'mia@' })).toBe('That does not look like an email address');
    expect(await refusal('/messaging/preview', { channel: 'email', category: 'marketing', subject: ' ', body: 'Hi' })).toBe('An email needs a subject');
    expect(await refusal('/messaging/preview', { channel: 'sms', category: 'marketing', body: 'x'.repeat(1001) })).toContain('at most 1000');
    const person = await addPerson(owner);
    expect(await refusal(`/people/${person.id}/messages`, { requestId: randomUUID() })).toBe('Send either templateId or message');
    const sent = await call(owner, 'POST', `/orgs/${owner.orgId}/messaging/test`, { channel: 'sms', category: 'marketing', body: 'Hi', to: '(555) 010-9876' });
    expect(sent.json()).toMatchObject({ status: 'queued', channel: 'sms', recipient: '+15550109876' });
  });

  it('writes to someone with one of the gym’s own templates, never another gym’s', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const template = (await call(owner, 'POST', `/orgs/${owner.orgId}/message-templates`, { name: 'Welcome', ...NOTE })).json();
    const [mine, theirs] = [await addPerson(owner), await addPerson(other)];
    const send = (actor: Actor, personId: string) => call(actor, 'POST', `/orgs/${actor.orgId}/people/${personId}/messages`, { requestId: randomUUID(), templateId: template.id });
    expect((await send(owner, mine.id)).json()).toMatchObject({ status: 'queued', subject: 'Note', recipient: mine.email });
    expect((await send(other, theirs.id)).statusCode).toBe(404);
    expect((await send(owner, theirs.id)).statusCode).toBe(404);
    const path = `/orgs/${other.orgId}/message-templates/${template.id}`;
    expect((await call(other, 'PATCH', path, { body: 'Mine' })).statusCode).toBe(404);
    expect((await call(other, 'DELETE', path)).statusCode).toBe(404);
  });

  it('filters the log by channel, status and person', async () => {
    const owner = await registerOwner(h);
    const [ann, bob] = [await addPerson(owner), await addPerson(owner, { email: undefined })];
    const email = (await queue(owner.orgId, { template: NOTE, personId: ann.id }))!;
    const text = (await queue(owner.orgId, { template: TEXT, personId: bob.id }))!;
    const skipped = (await queue(owner.orgId, { template: NOTE, personId: bob.id }))!; // No email address.
    const ids = async (query: string) => (await call(owner, 'GET', `/orgs/${owner.orgId}/messages?${query}`)).json().map((m: { id: string }) => m.id);
    expect(await ids('channel=sms')).toEqual([text.id]);
    expect(await ids('status=skipped')).toEqual([skipped.id]);
    expect(await ids(`personId=${ann.id}`)).toEqual([email.id]);
    expect(await ids('limit=1&offset=1')).toEqual([text.id]);
  });

  it('connects a gym’s own email account and sends through it', async () => {
    const owner = await registerOwner(h);
    const path = `/orgs/${owner.orgId}/messaging`;
    const put = (payload: object) => call(owner, 'PUT', `${path}/providers/email`, payload);
    expect((await put({ provider: 'own-email', credentials: { apiKey: 'good' } })).json().error.message).toContain('"from" address');
    await call(owner, 'PATCH', path, { emailFrom: 'hello@ironworks.example', senderName: 'The Iron Works', replyTo: 'desk@ironworks.example' });
    expect((await put({ provider: 'own-email', credentials: { apiKey: 'bad' } })).json().error.message).toBe('This key was not accepted');
    expect((await put({ provider: 'fake-sms' })).statusCode).toBe(400);
    const connected = await put({ provider: 'own-email', credentials: { apiKey: 'good' } });
    expect(connected.json().email).toMatchObject({ provider: 'own-email', ready: true, webhookUrl: `https://api.gym.example/v1/webhooks/email/own-email/${owner.orgId}` });

    const person = await addPerson(owner);
    const m = (await queue(owner.orgId, { template: NOTE, personId: person.id }))!;
    await h.deliverMessages(owner.orgId);
    expect(own.sent.at(-1)).toMatchObject({
      account: { orgId: owner.orgId },
      input: { messageId: m.id, from: { address: 'hello@ironworks.example', name: 'The Iron Works' }, replyTo: 'desk@ironworks.example' },
    });
    // A report that overtakes the provider's own answer still finds its message by our id.
    await webhook(`email/own-email/${owner.orgId}`, own.signWebhook([{ type: 'delivered', providerMessageId: 'unknown', messageId: m.id }]));
    expect((await message(m.id)).status).toBe('delivered');
  });

  it('lets only an owner connect, replace or remove the email account', async () => {
    const owner = await registerOwner(h);
    const admin = await addStaff(h, owner, 'Admin');
    const path = `/orgs/${owner.orgId}/messaging`;
    // Sender details and texts stay with whoever manages messages.
    expect((await call(admin, 'PATCH', path, { emailFrom: 'hello@ironworks.example' })).statusCode).toBe(200);
    expect((await call(admin, 'PUT', `${path}/providers/sms`, { provider: 'fake-sms' })).statusCode).toBe(200);
    const put = (who: Actor, payload: object) => call(who, 'PUT', `${path}/providers/email`, payload);
    const connect = { provider: 'own-email', credentials: { apiKey: 'good' } };
    const refused = await put(admin, connect);
    expect([refused.statusCode, refused.json().error.message]).toEqual([403, expect.stringContaining('Only an owner')]);
    const keys = async () => (await h.db.pool.query('select sealed from payment_provider_credentials where org_id = $1', [owner.orgId])).rows;
    expect(await keys()).toEqual([]);

    expect((await put(owner, connect)).statusCode).toBe(200);
    const stored = await keys();
    expect((await put(admin, connect)).statusCode).toBe(403);
    expect((await put(admin, { provider: null })).statusCode).toBe(403);
    expect(await keys()).toEqual(stored);
    expect((await call(admin, 'GET', path)).json().email.provider).toBe('own-email');
  });

  it('lets a gym rewrite, switch off and restore built-in messages, but not break the ones people need to get in', async () => {
    const owner = await registerOwner(h);
    const path = `/orgs/${owner.orgId}/message-templates`;
    const list = (await call(owner, 'GET', path)).json() as Array<{ key: string }>;
    expect(list.some((t) => t.key === 'billing.receipt')).toBe(true);
    expect(list.some((t) => t.key.startsWith('account.'))).toBe(false);
    const patch = (key: string, payload: object) => call(owner, 'PATCH', `${path}/${key}`, payload);
    expect((await patch('billing.receipt', { subject: 'Thanks {{nope.field}}' })).json().error.message).toContain('{{nope.field}}');
    expect((await patch('billing.receipt', { subject: 'Thanks!' })).json()).toMatchObject({ customized: true, enabled: true });
    const person = await addPerson(owner);
    expect(await queue(owner.orgId, { template: { key: 'billing.receipt' }, personId: person.id })).toMatchObject({ subject: 'Thanks!' });
    await patch('billing.receipt', { enabled: false });
    expect(await queue(owner.orgId, { template: { key: 'billing.receipt' }, personId: person.id })).toBeUndefined();
    expect((await patch('staff.invite', { enabled: false })).statusCode).toBe(400);
    expect((await patch('staff.invite', { body: 'Welcome!' })).statusCode).toBe(400);
    expect((await patch('account.password_reset', { body: 'x' })).statusCode).toBe(404);
    expect((await call(owner, 'DELETE', `${path}/billing.receipt`)).statusCode).toBe(204);
    const restored = (await call(owner, 'GET', path)).json().find((t: { key: string }) => t.key === 'billing.receipt');
    expect(restored).toMatchObject({ customized: false, enabled: false });
    await patch('billing.receipt', { enabled: true });
    expect(await queue(owner.orgId, { template: { key: 'billing.receipt' }, personId: person.id })).toMatchObject({ status: 'queued' });
  });

  it('keeps private links whole: refuses a text that does not, and does not use a stored one', async () => {
    const owner = await registerOwner(h);
    const path = `/orgs/${owner.orgId}`;
    const patch = (key: string, payload: object) => call(owner, 'PATCH', `${path}/message-templates/${key}`, payload);
    const inside = '[Open](https://other.example/?u={{link.url}})';
    for (const key of ['staff.invite', 'person.invite', 'lead.trial_booked', 'appointment.confirmed', 'appointment.reminder_sms']) {
      const res = await patch(key, { body: inside });
      expect([res.statusCode, res.json().error.message], key).toEqual([400, expect.stringContaining('must stand on its own')]);
    }
    expect((await patch('staff.invite', { subject: 'Join: {{link.url}}' })).json().error.message).toContain('cannot be in the subject');
    expect((await patch('report.summary', { subject: '{{summary.figures}}' })).json().error.message).toContain('cannot be in the subject');
    const content = { channel: 'email', category: 'transactional', subject: 'Join', body: inside, templateKey: 'staff.invite' };
    for (const route of ['preview', 'test']) expect((await call(owner, 'POST', `${path}/messaging/${route}`, content)).statusCode, route).toBe(400);
    expect((await patch('staff.invite', { subject: 'Come in', body: 'Open {{link.url}}.' })).json()).toMatchObject({ subject: 'Come in', customized: true });

    // Saved before there was this rule.
    const store = (key: string, subject: string | null, body: string) =>
      h.db.pool.query(
        `insert into message_templates (org_id, key, name, channel, category, subject, body) values ($1, $2, $2, $3, 'transactional', $4, $5)
         on conflict (org_id, key) do update set subject = $4, body = $5`,
        [owner.orgId, key, subject === null ? 'sms' : 'email', subject, body],
      );
    const url = 'https://gym.example/secret-token';
    const sent = async (key: string, address = `new-${unique()}@example.com`) =>
      (await queue(owner.orgId, { template: { key }, to: { address, name: 'New Coach' }, data: { link: { url } } }))!;
    for (const [subject, body] of [['Come in', inside], ['Come in: {{link.url}}', 'Open {{link.url}}.']] as const) {
      await store('staff.invite', subject, body);
      const m = await sent('staff.invite');
      expect(m.subject).toBe('Join Iron Works on OpenJim');
      expect(m.bodyHtml).toContain(`href="${url}"`);
      expect(m.bodyHtml! + m.bodyText).not.toContain('other.example');
    }
    const listed = (await call(owner, 'GET', `${path}/message-templates`)).json() as Array<{ key: string }>;
    expect(listed.find((t) => t.key === 'staff.invite')).toMatchObject({ customized: false, subject: 'Join {{gym.name}} on OpenJim' });
    await store('appointment.reminder_sms', null, 'https://other.example/?u={{link.url}}');
    await patch('appointment.reminder_sms', { enabled: true });
    const text = await sent('appointment.reminder_sms', '+15550102233');
    expect(text.bodyText).toContain(url);
    expect(text.bodyText).not.toContain('other.example');
  });

  it('keeps sign-in links out of the message log', async () => {
    const owner = await registerOwner(h);
    const m = (await queue(owner.orgId, { template: { key: 'staff.invite' }, to: { address: `new-${unique()}@example.com`, name: 'New Coach' }, data: { link: { url: 'https://gym.example/secret-token' } } }))!;
    const read = async () => (await call(owner, 'GET', `/orgs/${owner.orgId}/messages/${m.id}`)).json();
    expect(await read()).toMatchObject({ bodyText: null, bodyHtml: null });
    await h.deliverMessages(owner.orgId);
    expect(h.email.sent.find((s) => s.input.messageId === m.id)!.input.html).toContain('secret-token');
    expect(JSON.stringify(await message(m.id))).not.toContain('secret-token');
  });

  it('previews and test-sends', async () => {
    const owner = await registerOwner(h);
    const path = `/orgs/${owner.orgId}/messaging`;
    const preview = await call(owner, 'POST', `${path}/preview`, { channel: 'sms', category: 'marketing', body: 'Hi {{person.firstName}}' });
    expect(preview.json()).toEqual({ subject: null, text: 'Hi Mia\nReply STOP to opt out', html: null, smsSegments: 1 });
    const builtIn = await call(owner, 'POST', `${path}/preview`, { channel: 'sms', category: 'transactional', body: '{{plan.name}} {{hold.dates}} {{link.url}}', templateKey: 'hold.confirmed' });
    expect(builtIn.json().text).toBe('Unlimited from March 3 until March 17 https://example.com');
    const test = await call(owner, 'POST', `${path}/test`, { channel: 'email', category: 'marketing', subject: 'Sale', body: 'Hi' });
    expect(test.json()).toMatchObject({ status: 'queued', recipient: owner.email, subject: '[Test] Sale' });
  });

  it('checks permissions, keeps gyms apart and lets members set their own preferences', async () => {
    const owner = await registerOwner(h);
    const other = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    const desk = await addStaff(h, owner, 'Front desk');
    const member = await addMemberWithAccount(h, owner.orgId);
    const m = (await queue(owner.orgId, { template: NOTE, personId: member.personId }))!;
    expect((await call(coach, 'GET', `/orgs/${owner.orgId}/messages`)).statusCode).toBe(403);
    expect((await call(desk, 'GET', `/orgs/${owner.orgId}/messages`)).json().map((x: { id: string }) => x.id)).toContain(m.id);
    expect((await call(desk, 'PATCH', `/orgs/${owner.orgId}/messaging`, { replyTo: null })).statusCode).toBe(403);
    expect((await call(other, 'GET', `/orgs/${other.orgId}/messages/${m.id}`)).statusCode).toBe(404);
    expect((await call(desk, 'POST', `/orgs/${owner.orgId}/messages/${m.id}/cancel`)).json().status).toBe('canceled');
    expect((await call(desk, 'POST', `/orgs/${owner.orgId}/messages/${m.id}/cancel`)).statusCode).toBe(409);

    const mine = `/my/orgs/${owner.orgId}/message-preferences`;
    expect((await call(member, 'GET', mine)).json()).toEqual({ marketingEmail: false, marketingSms: false, serviceSms: true });
    expect((await call(member, 'PATCH', mine, { serviceSms: false, marketingEmail: true })).json()).toEqual({ marketingEmail: true, marketingSms: false, serviceSms: false });
    const log = await h.db.pool.query('select source, granted from message_consents where person_id = $1 order by channel', [member.personId]);
    expect(log.rows).toEqual([{ source: 'member', granted: true }, { source: 'member', granted: false }]);
  });
});

describe('the daily limit on the server’s sender', () => {
  const start = (SYSTEM_SENDER_DAILY_LIMIT: string) => startHarness({ env: { SYSTEM_SENDER_DAILY_LIMIT } });
  const note = (to: Harness, orgId: string, template: Outgoing['template'], address: string) =>
    to.db.withOrg(orgId, (tx) => to.messenger.enqueue(tx, orgId, { template, to: { address }, key: randomUUID() }));
  const statuses = async (of: Harness, orgId: string, channel: string) =>
    (await of.db.pool.query('select status, detail from messages where org_id = $1 and channel = $2 order by status', [orgId, channel])).rows as Array<{ status: string; detail: string | null }>;
  const SENT = { status: 'sent', detail: null };
  const OVER = { status: 'skipped', detail: SKIP.dailyLimit };

  it('counts each gym and channel by itself, also with two workers, and frees up after a day', async () => {
    const limited = await start('3');
    try {
      const [busy, quiet] = [await registerOwner(limited), await registerOwner(limited)];
      for (let i = 0; i < 6; i++) await note(limited, busy.orgId, NOTE, `busy-${i}@example.com`);
      await note(limited, busy.orgId, TEXT, '+15550107001');
      await note(limited, quiet.orgId, NOTE, 'quiet@example.com');
      const now = new Date(Date.now() + 1000);
      await Promise.all([limited.messenger.deliverDue(now, 3, busy.orgId), limited.messenger.deliverDue(now, 3, busy.orgId)]);
      await limited.deliverMessages(busy.orgId, now);
      await limited.deliverMessages(quiet.orgId, now);
      expect(await statuses(limited, busy.orgId, 'email')).toEqual([SENT, SENT, SENT, OVER, OVER, OVER]);
      expect(limited.email.sent.filter((s) => s.input.to.address.startsWith('busy-'))).toHaveLength(3);
      expect(await statuses(limited, quiet.orgId, 'email')).toEqual([SENT]);
      expect((await statuses(limited, busy.orgId, 'sms')).map((m) => m.detail)).not.toContain(SKIP.dailyLimit);

      // A password reset is not the gym's message.
      await limited.app.inject({ method: 'POST', url: '/v1/auth/forgot-password', payload: { email: (await limited.db.pool.query('select email from users where id = $1', [busy.userId])).rows[0].email } });
      await limited.deliverMessages(null);
      expect((await limited.db.pool.query("select status from messages where org_id is null and template_key = 'account.password_reset'")).rows).toEqual([{ status: 'sent' }]);

      await note(limited, busy.orgId, NOTE, 'tomorrow@example.com');
      await limited.deliverMessages(busy.orgId, new Date(now.getTime() + 24 * 3_600_000 + 1000));
      expect(await statuses(limited, busy.orgId, 'email')).toEqual([SENT, SENT, SENT, SENT, OVER, OVER, OVER]);
    } finally {
      await limited.close();
    }
  });

  it('leaves a gym without a sender when it is 0', async () => {
    const none = await start('0');
    try {
      const owner = await registerOwner(none);
      expect(await note(none, owner.orgId, NOTE, 'a@example.com')).toMatchObject({ status: 'skipped', detail: SKIP.noProvider });
      const settings = (await none.app.inject({ url: `/v1/orgs/${owner.orgId}/messaging`, headers: owner.headers })).json();
      expect([settings.email.ready, settings.sms.ready]).toEqual([false, false]);
    } finally {
      await none.close();
    }
  });

  it('does not count what goes through the gym’s own account', async () => {
    const own = new OwnEmail('own-secret');
    const limited = await startHarness({ messagingProviders: [own], env: { SYSTEM_SENDER_DAILY_LIMIT: '1', SECRETS_KEY: randomBytes(32).toString('base64') } });
    try {
      const owner = await registerOwner(limited);
      await limited.app.inject({ method: 'PATCH', url: `/v1/orgs/${owner.orgId}/messaging`, headers: owner.headers, payload: { emailFrom: 'hi@gym.example' } });
      const put = await limited.app.inject({ method: 'PUT', url: `/v1/orgs/${owner.orgId}/messaging/providers/email`, headers: owner.headers, payload: { provider: 'own-email', credentials: { apiKey: 'good' } } });
      expect(put.statusCode).toBe(200);
      for (let i = 0; i < 3; i++) await note(limited, owner.orgId, NOTE, `own-${i}@example.com`);
      await limited.deliverMessages(owner.orgId);
      expect(await statuses(limited, owner.orgId, 'email')).toEqual([SENT, SENT, SENT]);
    } finally {
      await limited.close();
    }
  });
});
