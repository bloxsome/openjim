import { randomUUID } from 'node:crypto';
import { MERGE_FIELDS, readPushLink } from '@openjim/contracts';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appointmentWorld } from '../../test/appointments.js';
import { coachingKit } from '../../test/coaching.js';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, unique, type Actor, type Harness } from '../../test/harness.js';
import { fieldsOf, SYSTEM_TEMPLATES } from './catalogue.js';
import { SKIP } from './objections.js';
import { PUSH_SKIP } from './push.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const MINUTE = 60_000;
const DAY = 86_400_000;
const rows = async (sql: string, params: unknown[] = []) => (await h.db.pool.query(sql, params)).rows;
const call = (actor: Actor, method: string, path: string, payload?: object, headers: object = {}) =>
  h.app.inject({ method: method as 'GET', url: `/v1${path}`, headers: { ...actor.headers, ...headers }, ...(payload ? { payload } : {}) });
async function ok(actor: Actor, method: string, path: string, payload?: object) {
  const res = await call(actor, method, path, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.body ? res.json() : null;
}

/** The word chooses what the fake service does with it; see FakePushProvider. */
const newToken = (word = 'phone') => `FakePush[${word}-${unique()}]`;
const register = (actor: Actor, token: string) => call(actor, 'PUT', '/me/device', { service: 'fake-push', token, platform: 'ios' });
async function phone(actor: Actor, word?: string): Promise<string> {
  const token = newToken(word);
  expect((await register(actor, token)).statusCode).toBe(200);
  return token;
}
async function signInAgain(m: Actor & { email: string }): Promise<Actor> {
  const res = await h.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: m.email, password: 'member long password' } });
  return { ...m, token: res.json().token, headers: { authorization: `Bearer ${res.json().token}` } };
}
const shown = (token: string) => h.push.sent.filter((s) => s.input.token === token).map((s) => s.input);
const pushes = (orgId: string) => rows("select * from messages where org_id = $1 and channel = 'push' order by created_at, recipient_name", [orgId]);

async function gym() {
  const owner = await registerOwner(h);
  const org = `/orgs/${owner.orgId}`;
  const location = await ok(owner, 'POST', `${org}/locations`, { name: 'Main floor', timezone: 'UTC' });
  // Tests run at any time of day; those about quiet hours set their own.
  await ok(owner, 'PATCH', `${org}/messaging`, { quietStart: '00:00', quietEnd: '00:00' });
  return { ...owner, org, locationId: location.id as string };
}
type Gym = Awaited<ReturnType<typeof gym>>;
const enable = (g: Gym, ...keys: string[]) => Promise.all(keys.map((key) => ok(g, 'PATCH', `${g.org}/message-templates/${key}`, { enabled: true })));

async function addClass(g: Gym, startsAt: Date, fields: object = {}) {
  return ok(g, 'POST', `${g.org}/class-sessions`, { locationId: g.locationId, name: 'Strength', startsAt: startsAt.toISOString(), durationMinutes: 60, capacity: 1, ...fields });
}
const giveMembership = async (g: Gym, personId: string) => {
  const plan = await ok(g, 'POST', `${g.org}/plans`, { name: `Unlimited ${unique()}`, kind: 'recurring', priceAmount: 100, intervalUnit: 'month' });
  await rows("insert into subscriptions (org_id, person_id, plan_id, status, price_amount, currency) values ($1, $2, $3, 'active', 0, 'USD')", [g.orgId, personId, plan.id]);
};
const book = (m: Actor, sessionId: string, about?: string) => call(m, 'POST', `/my/orgs/${m.orgId}/reservations`, { sessionId }, about ? { 'x-person-id': about } : {});

/** A class two members want: the first has the place, the second waits. `promote` gives the second the place. */
async function waiting(g: Gym, startsAt = new Date(Date.now() + 3 * DAY)) {
  const session = await addClass(g, startsAt);
  const [first, second] = [await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId)];
  for (const m of [first, second]) await giveMembership(g, m.personId);
  const { id } = (await book(first, session.id)).json();
  expect((await book(second, session.id)).json().status).toBe('waitlisted');
  const promote = async () => {
    await ok(first, 'DELETE', `/my/orgs/${g.orgId}/reservations/${id}`);
    await h.processEvents(g.orgId);
  };
  return { session, first, second, promote };
}

describe('phones', () => {
  it('belong to the session signed in on them, and to one account at a time', async () => {
    const g = await gym();
    const [mia, tom] = [await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId)];
    expect((await call(mia, 'GET', '/me/device')).json()).toEqual({ service: 'fake-push', registered: false });
    expect((await call(mia, 'PUT', '/me/device', { service: 'expo', token: 'ExponentPushToken[a]', platform: 'ios' })).statusCode).toBe(400);
    expect((await register(mia, 'nonsense')).statusCode).toBe(400);

    const token = await phone(mia);
    expect((await call(mia, 'GET', '/me/device')).json()).toEqual({ service: 'fake-push', registered: true });
    // A new token of the same phone takes the place of the old one.
    const renewed = await phone(mia);
    expect(await rows('select token from push_devices where user_id = $1', [mia.userId])).toEqual([{ token: renewed }]);

    // The phone is handed on without Mia signing out, e.g. after she deleted the app's data.
    expect((await register(tom, renewed)).statusCode).toBe(200);
    expect((await call(mia, 'GET', '/me/device')).json().registered).toBe(false);
    await h.db.withOrg(g.orgId, (tx) => h.messenger.push.notify(tx, g.orgId, { to: { personId: mia.personId }, kind: 'bookings', title: 'For Mia', body: 'x', opens: { as: 'member', to: 'bookings' }, key: 'a' }));
    await h.deliverMessages(g.orgId);
    expect([...shown(renewed), ...shown(token)]).toEqual([]);

    // Signing out, a new password and an account on another phone each end it.
    expect((await call(tom, 'POST', '/auth/logout')).statusCode).toBe(204);
    expect(await rows('select 1 from push_devices where user_id = any($1)', [[mia.userId, tom.userId]])).toEqual([]);
    const again = await phone(mia);
    await ok(mia, 'DELETE', '/me/device');
    expect((await call(mia, 'GET', '/me/device')).json().registered).toBe(false);
    expect((await register(mia, again)).statusCode).toBe(200);
  });

  it('do not mix up accounts when they register, change hands and sign out at once', async () => {
    const g = await gym();
    const members = await Promise.all([1, 2, 3, 4].map(() => addMemberWithAccount(h, g.orgId)));
    const token = newToken();
    const answers = await Promise.all(members.flatMap((m) => [register(m, token), register(m, newToken())]));
    expect(answers.map((a) => a.statusCode)).toEqual(answers.map(() => 200));
    expect((await rows('select user_id from push_devices where token = $1', [token])).length).toBeLessThanOrEqual(1);
    expect(await rows('select 1 from push_devices where user_id = any($1) group by session_id having count(*) > 1', [members.map((m) => m.userId)])).toEqual([]);

    await Promise.all(members.flatMap((m) => [register(m, newToken()), call(m, 'POST', '/auth/logout')]));
    expect(await rows('select 1 from push_devices where user_id = any($1)', [members.map((m) => m.userId)])).toEqual([]);
  });

  it('are nobody’s business at a gym, nor is that the account has one somewhere else', async () => {
    const [here, elsewhere] = [await gym(), await gym()];
    const mia = await addMemberWithAccount(h, here.orgId);
    const token = await phone(mia);
    await expect(h.db.withOrg(here.orgId, (tx) => tx.execute('select * from push_devices'))).rejects.toMatchObject({ cause: { message: expect.stringContaining('permission denied') } });
    const reachable = (orgId: string) => h.db.withOrg(orgId, async (tx) => (await tx.execute(`select app_reachable_by_push('${mia.userId}', 'fake-push') as yes`)).rows[0]);
    expect([await reachable(here.orgId), await reachable(elsewhere.orgId)]).toEqual([{ yes: true }, { yes: false }]);

    await h.db.withOrg(here.orgId, (tx) => h.messenger.push.notify(tx, here.orgId, { to: { personId: mia.personId }, kind: 'bookings', title: 'Hello', body: 'x', opens: { as: 'member', to: 'bookings' }, key: 'a' }));
    await h.deliverMessages(here.orgId);
    expect(shown(token)).toHaveLength(1);
    const log = await call(here, 'GET', `${here.org}/messages`);
    expect(log.json()).toMatchObject([{ channel: 'push', recipient: 'OpenJim app', recipientName: 'Mia Member', status: 'sent' }]);
    const one = await call(here, 'GET', `${here.org}/messages/${log.json()[0].id}`);
    for (const { body } of [log, one]) expect(body).not.toContain('FakePush');
  });
});

describe('a notification beside an email', () => {
  it('goes to every phone of the account once, opens the class, and is in the log', async () => {
    const g = await gym();
    const { session, second, promote } = await waiting(g);
    const tokens = [await phone(second), await phone(await signInAgain(second))];
    await promote();
    await Promise.all([h.deliverMessages(g.orgId), h.deliverMessages(g.orgId)]);
    for (const token of tokens) {
      const [input, ...more] = shown(token);
      expect(more).toEqual([]);
      expect(input).toMatchObject({ title: 'You are in: Strength', body: expect.stringMatching(/^A place opened up on /), urgent: true, expiresAt: new Date(session.startsAt) });
      expect(readPushLink(input!.data)).toEqual({ for: second.userId, org: g.orgId, as: 'member', to: 'class', id: session.id });
    }
    expect(h.email.sent.filter((s) => s.input.to.address === second.email)).toHaveLength(1);

    const list = () => call(g, 'GET', `${g.org}/messages?channel=push&personId=${second.personId}`).then((r) => r.json());
    expect(await list()).toMatchObject([{ status: 'sent', templateKey: 'booking.promoted_push', subject: 'You are in: Strength' }]);
    expect(await h.messenger.push.checkReceipts(new Date(), g.orgId)).toBe(0);
    await Promise.all([1, 2].map(() => h.messenger.push.checkReceipts(new Date(Date.now() + 2 * MINUTE), g.orgId)));
    expect(await list()).toMatchObject([{ status: 'delivered' }]);
    expect(await rows("select type from outbox_events where org_id = $1 and payload->>'channel' = 'push' order by type", [g.orgId])).toEqual([{ type: 'message.delivered' }, { type: 'message.sent' }]);
    expect(await rows('select 1 from push_receipts r join messages m on m.id = r.message_id where m.org_id = $1', [g.orgId])).toEqual([]);
  });

  it('is the gym’s to word and to switch off, apart from the email', async () => {
    const g = await gym();
    const path = `${g.org}/message-templates/booking.promoted_push`;
    const refused = async (body: object) => (await call(g, 'PATCH', path, body)).json().error?.message;
    expect(await refused({ subject: 'x'.repeat(81) })).toContain('80 characters');
    expect(await refused({ body: 'x'.repeat(241) })).toContain('240 characters');
    expect(await refused({ subject: ' ' })).toContain('needs a title');
    expect(await refused({ body: '{{person.fullName}} {{gym.url}}' })).toBe('Unknown merge fields: {{person.fullName}}, {{gym.url}}');
    await ok(g, 'PATCH', path, { subject: 'Come on in, {{person.firstName}}' });
    await ok(g, 'PATCH', `${g.org}/message-templates/booking.promoted`, { enabled: false });
    const preview = await ok(g, 'POST', `${g.org}/messaging/preview`, { channel: 'push', category: 'transactional', templateKey: 'booking.promoted_push', subject: 'Hi {{person.firstName}}', body: '{{class.name}}\n\nsoon' });
    expect(preview).toEqual({ subject: 'Hi Mia', text: 'Strength soon', html: null, smsSegments: null });
    expect((await call(g, 'POST', `${g.org}/messaging/test`, { channel: 'push', category: 'transactional', subject: 'a', body: 'b' })).statusCode).toBe(400);

    const a = await waiting(g);
    const token = await phone(a.second);
    await a.promote();
    await h.deliverMessages(g.orgId);
    expect(shown(token)).toMatchObject([{ title: 'Come on in, Mia' }]);
    expect(await rows("select 1 from messages where org_id = $1 and template_key = 'booking.promoted'", [g.orgId])).toEqual([]);

    await ok(g, 'PATCH', path, { enabled: false });
    const b = await waiting(g);
    await phone(b.second);
    await b.promote();
    expect(await pushes(g.orgId)).toHaveLength(1);
  });

  it('says nothing on a locked phone that others should not read', () => {
    const notifications = [...SYSTEM_TEMPLATES.values()].filter((t) => t.channel === 'push');
    expect(notifications.length).toBeGreaterThan(20);
    for (const t of notifications) {
      const samples = fieldsOf(t).map((f) => MERGE_FIELDS[f].sample);
      expect(samples.filter((s) => /\$|Sam Doe|Mia Member|Personal training|waiver|https?:/i.test(s)), t.key).toEqual([]);
      expect(`${t.subject} ${t.body}`, t.key).not.toMatch(/pay(ment|ing)?\b|paid|card|invoice/i);
      expect(SYSTEM_TEMPLATES.get(t.beside!.email)?.channel, t.key).toBe('email');
    }
  });
});

describe('texts about the same thing', () => {
  /** Someone with a phone number is told of a place, by email, notification and text. */
  async function told(word?: string, startsAt?: Date) {
    const g = await gym();
    await enable(g, 'booking.promoted_sms');
    const { second, promote } = await waiting(g, startsAt);
    await rows("update people set phone = '+12125550188' where id = $1", [second.personId]);
    if (word) await phone(second, word);
    const start = Date.now();
    await promote();
    const at = (minutes: number) => new Date(start + 1000 + minutes * MINUTE);
    const text = async () => (await rows("select status, detail from messages where org_id = $1 and channel = 'sms'", [g.orgId]))[0];
    const tick = async (minutes: number) => {
      await h.messenger.push.checkReceipts(at(minutes), g.orgId);
      await h.deliverMessages(g.orgId, at(minutes));
      return text();
    };
    return { g, tick };
  }

  it('are left out once both the email and the notification have arrived', async () => {
    const { tick } = await told('phone');
    expect(await tick(0)).toMatchObject({ status: 'queued' });
    expect(await tick(2)).toEqual({ status: 'skipped', detail: SKIP.spared });
  });

  it('go out when nothing is heard of the notification, when it fails, and when there is no phone or no time', async () => {
    const quiet = await told('quiet');
    for (const minutes of [0, 5, 19]) expect((await quiet.tick(minutes)).status).toBe('queued');
    expect((await quiet.tick(21)).status).toBe('sent');

    const stale = await told('stale');
    expect((await stale.tick(0)).status).toBe('queued');
    expect((await stale.tick(2)).status).toBe('sent');

    expect((await (await told()).tick(0)).status).toBe('sent');
    expect((await (await told('phone', new Date(Date.now() + 30 * MINUTE))).tick(0)).status).toBe('sent');
  });

  it('go out when the gym does not send the email, which a notification does not replace', async () => {
    const g = await gym();
    await enable(g, 'booking.promoted_sms');
    await ok(g, 'PATCH', `${g.org}/message-templates/booking.promoted`, { enabled: false });
    const { second, promote } = await waiting(g);
    await rows("update people set phone = '+12125550188' where id = $1", [second.personId]);
    await phone(second);
    await promote();
    await h.deliverMessages(g.orgId);
    expect(await rows("select channel, status from messages where org_id = $1 and person_id = $2 order by channel", [g.orgId, second.personId])).toEqual([
      { channel: 'push', status: 'sent' },
      { channel: 'sms', status: 'sent' },
    ]);
  });

  it('about a failed payment never wait for a notification, which does not say what it is about', async () => {
    const g = await gym();
    await enable(g, 'billing.payment_failed_sms');
    await ok(g, 'PUT', `${g.org}/payment-provider`, { provider: 'fake' });
    const m = await addMemberWithAccount(h, g.orgId);
    await rows("update people set phone = '+12125550188' where id = $1", [m.personId]);
    const token = await phone(m);
    const base = `${g.org}/people/${m.personId}`;
    const setup = await ok(g, 'POST', `${base}/payment-methods/setup`, {});
    const plan = await ok(g, 'POST', `${g.org}/plans`, { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month' });
    const method = async (id: string) => {
      h.fake.attachMethod({ providerCustomerId: setup.data.customerId }, id);
      return (await ok(g, 'POST', `${base}/payment-methods`, { providerMethodId: id })).id as string;
    };
    const sold = await ok(g, 'POST', `${base}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: await method(FAKE_METHODS.ok) } });
    await rows("update subscriptions set payment_method_id = $2, started_at = now() - interval '40 days', current_period_start = now() - interval '32 days', current_period_end = now() - interval '1 day' where id = $1", [sold.subscription.id, await method(FAKE_METHODS.decline)]);
    await h.runJob('billing.renewals');
    await h.processEvents(g.orgId);
    await h.deliverMessages(g.orgId);
    expect(shown(token)).toMatchObject([{ title: 'Iron Works needs you to check something', body: 'Open the app to see what to do.', data: { to: 'membership' } }]);
    expect(await rows("select channel, status from messages where org_id = $1 and template_key like 'billing.payment_failed%' order by channel", [g.orgId])).toEqual([
      { channel: 'email', status: 'sent' },
      { channel: 'push', status: 'sent' },
      { channel: 'sms', status: 'sent' },
    ]);
  });
});

describe('sending', () => {
  const news = (g: Gym, to: { personId: string } | { userId: string }, extra: object = {}) =>
    h.db.withOrg(g.orgId, (tx) =>
      h.messenger.push.notify(tx, g.orgId, { to, kind: 'bookings', title: 'News', body: 'Something', opens: { as: 'member', to: 'bookings' }, key: randomUUID(), ...extra }),
    );
  const outcome = async (g: Gym) => (await pushes(g.orgId)).map((m) => [m.status, m.detail]);

  it('forgets phones that are gone, unless they have registered again since', async () => {
    const g = await gym();
    const m = await addMemberWithAccount(h, g.orgId);
    const devices = () => rows('select token from push_devices where user_id = $1', [m.userId]);
    await phone(m, 'gone');
    await news(g, m);
    await h.deliverMessages(g.orgId);
    expect(await outcome(g)).toEqual([['failed', 'The app is no longer on this phone']]);
    expect(await devices()).toEqual([]);
    // Without a phone there is nothing to write.
    await news(g, m);
    expect(await outcome(g)).toHaveLength(1);

    const stale = await phone(m, 'stale');
    await news(g, m);
    await h.deliverMessages(g.orgId);
    expect((await outcome(g))[1]).toEqual(['sent', null]);
    expect((await register(m, stale)).statusCode).toBe(200);
    await h.messenger.push.checkReceipts(new Date(Date.now() + 2 * MINUTE), g.orgId);
    expect((await outcome(g))[1]).toEqual(['failed', 'The app is no longer on this phone']);
    expect(await devices()).toEqual([{ token: stale }]);
    await news(g, m);
    await h.deliverMessages(g.orgId);
    await h.messenger.push.checkReceipts(new Date(Date.now() + 2 * MINUTE), g.orgId);
    expect(await devices()).toEqual([]);
  });

  it('counts as arrived when one of several phones got it', async () => {
    const g = await gym();
    const m = await addMemberWithAccount(h, g.orgId);
    for (const word of ['gone', 'stale', 'phone']) await phone(await signInAgain(m), word);
    await news(g, m);
    await h.deliverMessages(g.orgId);
    await h.messenger.push.checkReceipts(new Date(Date.now() + 2 * MINUTE), g.orgId);
    expect(await outcome(g)).toEqual([['delivered', null]]);
    expect(await rows('select 1 from push_devices where user_id = $1', [m.userId])).toHaveLength(1);
  });

  it('retries what was refused for now, does not repeat what may have gone out, and stops asking in the end', async () => {
    const g = await gym();
    const [busy, lost, quiet] = [await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId)];
    await phone(busy, 'busy');
    await phone(lost, 'lost');
    await phone(quiet, 'quiet');
    const until = new Date(Date.now() + 10 * MINUTE);
    for (const m of [busy, lost, quiet]) await news(g, m, m === busy ? { until } : {});
    await h.deliverMessages(g.orgId);
    const all = await outcome(g);
    expect(all).toContainEqual(['queued', 'Too many notifications']);
    expect(all).toContainEqual(['failed', expect.stringContaining('may or may not have arrived')]);
    // By the next try it is too late.
    await h.deliverMessages(g.orgId, until);
    expect(await outcome(g)).toContainEqual(['skipped', PUSH_SKIP.late]);

    let asked = 0;
    for (let at = Date.now() + 2 * MINUTE; at < Date.now() + 3 * DAY; at += 16 * 60 * MINUTE) asked += await h.messenger.push.checkReceipts(new Date(at), g.orgId);
    expect(asked).toBeGreaterThan(3);
    for (let i = 0; i < 6; i++) await h.messenger.push.checkReceipts(new Date(Date.now() + (4 + i) * DAY), g.orgId);
    expect(await rows('select 1 from push_receipts r join messages m on m.id = r.message_id where m.org_id = $1', [g.orgId])).toEqual([]);
    expect(await outcome(g)).toContainEqual(['sent', null]);
  });

  it('is left out when it was due long ago, as after a restored backup', async () => {
    const g = await gym();
    const m = await addMemberWithAccount(h, g.orgId);
    const token = await phone(m);
    await news(g, m, { title: 'This morning' });
    await news(g, m, { title: 'Yesterday' });
    await rows("update messages set send_after = now() - case subject when 'Yesterday' then interval '20 hours' else interval '4 hours' end where org_id = $1", [g.orgId]);
    await h.deliverMessages(g.orgId);
    expect(shown(token).map((s) => s.title)).toEqual(['This morning']);
    expect(await outcome(g)).toContainEqual(['skipped', PUSH_SKIP.late]);
  });

  it('is held by quiet hours, unless it is urgent or would be over by the morning', async () => {
    const g = await gym();
    await ok(g, 'PATCH', `${g.org}/messaging`, { quietStart: '21:00', quietEnd: '08:00' });
    const m = await addMemberWithAccount(h, g.orgId);
    const token = await phone(m);
    const tomorrow = new Date(Date.now() + DAY).toISOString().slice(0, 10);
    const night = new Date(`${tomorrow}T23:00:00Z`);
    const morning = new Date(night.getTime() + 9 * 60 * MINUTE);
    await news(g, m, { title: 'Can wait', until: new Date(morning.getTime() + 1) });
    await news(g, m, { title: 'Cannot wait', urgent: true });
    await news(g, m, { title: 'Over by then', until: morning });
    await rows('update messages set send_after = $2 where org_id = $1', [g.orgId, night]);
    await h.deliverMessages(g.orgId, night);
    expect(shown(token).map((s) => s.title).sort()).toEqual(['Cannot wait', 'Over by then']);
    await h.deliverMessages(g.orgId, morning);
    expect(shown(token).map((s) => s.title)).toContain('Can wait');
  });

  it('goes by what the account wants from this gym, when it is queued and when it is sent', async () => {
    const [g, other] = [await gym(), await gym()];
    const m = await addMemberWithAccount(h, g.orgId);
    await rows("insert into people (org_id, user_id, first_name, last_name) values ($1, $2, 'Mia', 'Member')", [other.orgId, m.userId]);
    const token = await phone(m);
    const path = `/my/orgs/${g.orgId}/push-preferences`;
    expect(await ok(m, 'GET', path)).toEqual({ reminders: true, bookings: true, membership: true, messages: true });
    await news(g, m, { title: 'Queued before' });
    expect(await ok(m, 'PATCH', path, { bookings: false })).toEqual({ reminders: true, bookings: false, membership: true, messages: true });
    await news(g, m, { title: 'Queued after' });
    await news(g, m, { title: 'Of another kind', kind: 'membership' });
    await h.deliverMessages(g.orgId);
    expect(shown(token).map((s) => s.title)).toEqual(['Of another kind']);
    expect((await outcome(g)).filter(([, detail]) => detail === PUSH_SKIP.off)).toHaveLength(2);
    expect(await ok(m, 'GET', `/my/orgs/${other.orgId}/push-preferences`)).toMatchObject({ bookings: true });
    await ok(m, 'PATCH', path, { bookings: true });
    await news(g, m, { title: 'Wanted again' });
    await h.deliverMessages(g.orgId);
    expect(shown(token).map((s) => s.title)).toContain('Wanted again');
  });

  it('stops for whoever signs out or leaves while it waits', async () => {
    const g = await gym();
    const [gone, unlinked] = [await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId)];
    const tokens = [await phone(gone), await phone(unlinked)];
    for (const m of [gone, unlinked]) await news(g, m);
    await call(gone, 'POST', '/auth/logout');
    await rows('update people set user_id = null where id = $1', [unlinked.personId]);
    await h.deliverMessages(g.orgId);
    expect((await outcome(g)).map(([, detail]) => detail).sort()).toEqual([PUSH_SKIP.gone, PUSH_SKIP.noPhone].sort());
    expect(tokens.flatMap(shown)).toEqual([]);

    // A session that has run out counts as signed out.
    const old = await addMemberWithAccount(h, g.orgId);
    await phone(old);
    await rows("update sessions set expires_at = now() - interval '1 minute' where user_id = $1", [old.userId]);
    await news(g, old);
    expect(await pushes(g.orgId)).toHaveLength(2);
  });
});

describe('children', () => {
  it('are told of through every guardian, by first name, with the child to open the app for', async () => {
    const g = await gym();
    const [ann, bob] = [await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId)];
    const family = await ok(g, 'POST', `${g.org}/families`, { personId: ann.personId, role: 'guardian', with: { newPerson: { firstName: 'Kim', lastName: 'Secretname' }, role: 'child' } });
    const kim = family.people.find((p: { role: string }) => p.role === 'child').personId as string;
    await ok(g, 'POST', `${g.org}/families/${family.id}/members`, { personId: bob.personId, role: 'guardian' });
    const [annsPhone, bobsPhone] = [await phone(ann), await phone(bob)];
    await giveMembership(g, kim);
    const cancel = async () => {
      const session = await addClass(g, new Date(Date.now() + 3 * DAY), { capacity: 5 });
      expect((await book(ann, session.id, kim)).statusCode).toBe(201);
      await ok(g, 'POST', `${g.org}/class-sessions/${session.id}/cancel`);
      await h.processEvents(g.orgId);
    };
    await cancel();
    await h.deliverMessages(g.orgId);
    for (const [actor, token] of [[ann, annsPhone], [bob, bobsPhone]] as const) {
      expect(shown(token)).toMatchObject([{ title: 'Kim: Canceled: Strength', data: { for: actor.userId, as: 'member', to: 'bookings', person: kim } }]);
      expect(JSON.stringify(shown(token))).not.toContain('Secretname');
    }

    // Whoever stops being a guardian before it goes out does not hear of the child any more.
    await cancel();
    await ok(g, 'DELETE', `${g.org}/families/${family.id}/members/${bob.personId}`);
    await h.deliverMessages(g.orgId);
    expect([shown(annsPhone).length, shown(bobsPhone).length]).toEqual([2, 1]);
    expect(await rows("select status, detail from messages where org_id = $1 and channel = 'push' and status = 'skipped'", [g.orgId])).toEqual([{ status: 'skipped', detail: PUSH_SKIP.gone }]);
  });
});

describe('reminders', () => {
  it('of a class go to phones though the gym has not switched the email on, once each', async () => {
    const g = await gym();
    const [mia, tom, none] = [await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId)];
    const session = await addClass(g, new Date(Date.now() + 20 * 60 * MINUTE), { capacity: 5 });
    for (const m of [mia, tom, none]) {
      await giveMembership(g, m.personId);
      expect((await book(m, session.id)).statusCode).toBe(201);
    }
    await rows("update reservations set created_at = now() - interval '3 days' where session_id = $1", [session.id]);
    const token = await phone(mia);
    await h.runJob('messages.class-reminders');
    await h.runJob('messages.class-reminders');
    const late = await phone(tom);
    await h.runJob('messages.class-reminders');
    await h.deliverMessages(g.orgId);
    for (const t of [token, late]) expect(shown(t)).toMatchObject([{ title: 'Reminder: Strength', data: { to: 'class', id: session.id } }]);
    expect(await rows('select channel from messages where org_id = $1', [g.orgId])).toEqual([{ channel: 'push' }, { channel: 'push' }]);

    await enable(g, 'booking.reminder');
    await h.runJob('messages.class-reminders');
    await h.runJob('messages.class-reminders');
    expect(await rows("select channel, count(*)::int as n from messages where org_id = $1 group by 1 order by 1", [g.orgId])).toEqual([{ channel: 'email', n: 3 }, { channel: 'push', n: 2 }]);
  });
});

describe('appointments', () => {
  it('tell the other side only, without saying what they are or for whom', async () => {
    const w = appointmentWorld(h);
    const g = await w.gym({ priceAmount: 0 });
    await ok(g.owner, 'PATCH', `/orgs/${g.owner.orgId}/messaging`, { quietStart: '00:00', quietEnd: '00:00' });
    const member = await g.member();
    const [members, coachs] = [await phone(member), await phone(g.coach)];
    await w.created(g.book(member, w.at(3, '09:00')));
    await h.processEvents(g.owner.orgId);
    await h.deliverMessages(g.owner.orgId);
    expect(shown(members)).toEqual([]);
    expect(shown(coachs)).toMatchObject([{ title: 'New appointment', data: { for: g.coach.userId, as: 'staff', to: 'today' } }]);
    expect(JSON.stringify(shown(coachs))).not.toMatch(/Personal training|Mia|Member"/);

    await w.created(g.staffBook(member.personId, w.at(4, '09:00')));
    await h.processEvents(g.owner.orgId);
    await h.deliverMessages(g.owner.orgId);
    expect(shown(members)).toMatchObject([{ title: 'You have an appointment', data: { as: 'member', to: 'bookings' } }]);
  });
});

describe('staff', () => {
  it('hear on their phones when they are asked for cover, unless they do not want to or have left', async () => {
    const kit = coachingKit(h);
    const g = await gym();
    const [ann, ben, cat, dan] = [await addStaff(h, g, 'Coach'), await addStaff(h, g, 'Coach'), await addStaff(h, g, 'Coach'), await addStaff(h, g, 'Coach')];
    for (const [actor, name] of [[ann, 'Ann'], [ben, 'Ben'], [cat, 'Cat'], [dan, 'Dan']] as const) await kit.makeCoach(g, actor, name);
    const [bens, cats, dans] = [await phone(ben), await phone(cat), await phone(dan)];
    const path = `${g.org}/push-preferences`;
    expect(await ok(cat, 'PATCH', path, { cover: false })).toEqual({ cover: false, coaching: true, inbox: true });
    expect(await ok(ben, 'GET', path)).toEqual({ cover: true, coaching: true, inbox: true });

    const session = await addClass(g, new Date(Date.now() + 3 * DAY), { coachUserId: ann.userId });
    await ok(ann, 'POST', `${g.org}/class-sessions/${session.id}/cover`, { requestId: randomUUID(), note: 'At the doctor’s' });
    await h.processEvents(g.orgId);
    await ok(g, 'DELETE', `${g.org}/members/${dan.userId}`);
    await h.deliverMessages(g.orgId);
    expect(shown(bens)).toMatchObject([{ title: 'Can you cover Strength?', data: { for: ben.userId, org: g.orgId, as: 'staff', to: 'classes' } }]);
    expect(JSON.stringify(shown(bens))).not.toMatch(/doctor|Ann/);
    expect([...shown(cats), ...shown(dans)]).toEqual([]);
    expect((await pushes(g.orgId)).map((m) => [m.person_id, m.detail]).sort()).toEqual([[null, null], [null, PUSH_SKIP.gone], [null, PUSH_SKIP.off]].sort());
  });
});

describe('a server without push', () => {
  it('sends email and texts as before and takes no tokens', async () => {
    const plain = await startHarness({ sameDatabaseAs: h, env: { SYSTEM_PUSH_PROVIDER: 'none' } });
    const g = await gym();
    await enable(g, 'booking.promoted_sms');
    const { first, second, session } = await waiting(g);
    await rows("update people set phone = '+12125550188' where id = $1", [second.personId]);
    await phone(second);
    const on = (method: 'GET' | 'PUT' | 'DELETE', url: string, actor: Actor, payload?: object) => plain.app.inject({ method, url: `/v1${url}`, headers: actor.headers, ...(payload ? { payload } : {}) });
    expect((await on('GET', '/me/device', second)).json()).toEqual({ service: null, registered: false });
    expect((await on('PUT', '/me/device', second, { service: 'fake-push', token: newToken(), platform: 'ios' })).statusCode).toBe(400);
    const [mine] = await rows("select id from reservations where session_id = $1 and person_id = $2", [session.id, first.personId]);
    expect((await on('DELETE', `/my/orgs/${g.orgId}/reservations/${mine.id}`, first)).statusCode).toBeLessThan(300);
    await plain.processEvents(g.orgId);
    await plain.deliverMessages(g.orgId);
    expect(await rows('select channel, status from messages where org_id = $1 order by channel', [g.orgId])).toEqual([{ channel: 'email', status: 'sent' }, { channel: 'sms', status: 'sent' }]);
    expect(await plain.messenger.push.checkReceipts(new Date(Date.now() + DAY))).toBe(0);
    await plain.close();
  });
});
