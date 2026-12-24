import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import type { DomainEvent } from '@openjim/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../config.js';
import { wants } from '../../events/subscribers.js';
import { formatAmount } from '../../lib/format.js';
import { addMemberWithAccount, registerOwner, startHarness, unique, type Actor, type Harness } from '../../test/harness.js';
import { DATABASE_URL } from '../../test/databases.js';
import { systemMessages } from './system-messages.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const DAY = 86_400_000;
const rows = async (sql: string, params: unknown[]) => (await h.db.pool.query(sql, params)).rows;
async function call(actor: Actor, method: string, path: string, payload?: object) {
  const res = await h.app.inject({ method: method as 'GET', url: `/v1${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}

async function gym(timezone = 'America/New_York') {
  const owner = await registerOwner(h);
  const org = `/orgs/${owner.orgId}`;
  await call(owner, 'PUT', `${org}/payment-provider`, { provider: 'fake' });
  const location = (await call(owner, 'POST', `${org}/locations`, { name: 'Main floor', timezone })).body;
  const enable = (...keys: string[]) => Promise.all(keys.map((key) => call(owner, 'PATCH', `${org}/message-templates/${key}`, { enabled: true })));
  return { ...owner, org, locationId: location.id as string, enable };
}
type Gym = Awaited<ReturnType<typeof gym>>;

/** Hand every event of a gym to the subscriber once more, as a queue that lost an acknowledgement would. */
async function redeliver(orgId: string) {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL });
  const subscriber = systemMessages({ db: h.db, config, messenger: h.messenger, log: { info: () => undefined, error: () => undefined } });
  for (const r of await rows('select * from outbox_events where org_id = $1 order by occurred_at, id', [orgId])) {
    const event = { id: r.id, type: r.type, orgId, occurredAt: r.occurred_at.toISOString(), payload: r.payload } as DomainEvent;
    if (wants(subscriber, event.type)) await subscriber.handle(event);
  }
}
/** Process events (twice) and return the messages of one kind, oldest first. */
async function announced(g: Gym, templateKey: string) {
  await h.processEvents(g.orgId);
  await redeliver(g.orgId);
  return rows('select person_id, recipient, subject, body_text, status, detail from messages where org_id = $1 and template_key = $2 order by created_at', [g.orgId, templateKey]);
}

async function member(g: Gym, method: string) {
  const m = await addMemberWithAccount(h, g.orgId);
  const base = `${g.org}/people/${m.personId}`;
  const setup = await call(g, 'POST', `${base}/payment-methods/setup`, {});
  h.fake.attachMethod({ providerCustomerId: setup.body.data.customerId }, method);
  const saved = await call(g, 'POST', `${base}/payment-methods`, { providerMethodId: method });
  return { ...m, base, methodId: saved.body.id as string };
}
const createPlan = async (g: Gym, fields: object = {}) =>
  (await call(g, 'POST', `${g.org}/plans`, { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month', ...fields })).body;

/** Pretend a membership was bought at `start`, now that its first payment is recorded. */
async function backdate(subscriptionId: string, start: Date, end: Date) {
  await rows('update subscriptions set started_at = $2, current_period_start = $2, current_period_end = $3 where id = $1', [subscriptionId, start, end]);
  await rows('update invoices set period_start = $2, period_end = $3 where subscription_id = $1', [subscriptionId, start, end]);
}

describe('billing messages', () => {
  it('writes once per failed renewal attempt, then sends a receipt for the one that works', async () => {
    const g = await gym();
    const m = await member(g, FAKE_METHODS.ok);
    const plan = await createPlan(g);
    const sold = await call(g, 'POST', `${m.base}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: m.methodId } });
    const subscriptionId = sold.body.subscription.id as string;
    expect(await announced(g, 'billing.receipt')).toMatchObject([{ recipient: m.email, subject: 'Receipt from Iron Works: $150.00' }]);

    // Its second month fails, as of an instant in the past so that nothing else is due.
    const renewal = new Date('2024-02-29T02:00:00Z');
    await backdate(subscriptionId, new Date('2024-01-31T02:00:00Z'), renewal);
    h.fake.attachMethod({ providerCustomerId: (await rows('select provider_customer_id from provider_customers where person_id = $1', [m.personId]))[0].provider_customer_id }, FAKE_METHODS.decline);
    const bad = await call(g, 'POST', `${m.base}/payment-methods`, { providerMethodId: FAKE_METHODS.decline });
    const pay = (id: string) => rows('update subscriptions set payment_method_id = $2 where id = $1', [subscriptionId, id]);
    await pay(bad.body.id);
    await g.enable('billing.payment_failed_sms');
    await h.runJob('billing.renewals', renewal);
    const [first] = await announced(g, 'billing.payment_failed');
    // Three days later it is still the evening before in New York.
    expect(first.body_text).toContain('We could not collect $150.00 for Unlimited (renewal). We will try again on Saturday, March 2.');
    expect(first.body_text).toContain('http://localhost:3000/member');
    expect(await announced(g, 'billing.payment_failed_sms')).toMatchObject([{ status: 'skipped', detail: 'No usable phone number on file' }]);

    await h.runJob('billing.retries', new Date(renewal.getTime() + 3 * DAY));
    const failures = await announced(g, 'billing.payment_failed');
    expect(failures).toHaveLength(2);
    expect(failures[1].body_text).toContain('We will try again on Thursday, March 7.');

    await pay(m.methodId);
    await h.runJob('billing.retries', new Date(renewal.getTime() + 8 * DAY));
    expect(await announced(g, 'billing.payment_failed')).toHaveLength(2);
    expect(await announced(g, 'billing.receipt')).toHaveLength(2);
  });

  it('says nothing about a purchase declined on the spot, but does when a bank debit bounces later', async () => {
    const g = await gym();
    const plan = await createPlan(g);
    const buy = async (method: string) => {
      const m = await member(g, method);
      return { m, res: await call(g, 'POST', `${m.base}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: m.methodId } }) };
    };
    expect((await buy(FAKE_METHODS.decline)).res.status).toBe(402);
    expect(await rows("select 1 from outbox_events where org_id = $1 and type = 'invoice.payment_failed'", [g.orgId])).toHaveLength(1);
    expect(await announced(g, 'billing.payment_failed')).toEqual([]);

    const { m, res } = await buy(FAKE_METHODS.pending);
    await backdate(res.body.subscription.id, new Date(Date.now() - 3 * DAY), new Date(Date.now() + 27 * DAY));
    const [payment] = await rows('select provider_payment_id from payments where invoice_id = $1', [res.body.invoice.id]);
    const signed = h.fake.signWebhook([{ type: 'payment.failed', providerPaymentId: payment.provider_payment_id, reason: 'insufficient_funds', retryable: false, metadata: {} }]);
    const headers = { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) };
    await h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/fake', headers, payload: signed.rawBody });
    const messages = await announced(g, 'billing.payment_failed');
    expect(messages).toMatchObject([{ recipient: m.email }]);
    expect(messages[0].body_text).toContain('We will not try again, and your membership has ended.');
  });

  it('confirms each refund, and sends no receipt for something free', async () => {
    const g = await gym();
    const m = await member(g, FAKE_METHODS.ok);
    const sell = async (fields: object) =>
      (await call(g, 'POST', `${m.base}/subscriptions`, { requestId: randomUUID(), planId: (await createPlan(g, fields)).id, payment: { type: 'manual' } })).body;
    await sell({ name: 'Trial', priceAmount: 0 });
    const paid = await sell({ name: 'Tokyo camp', priceAmount: 5000, currency: 'JPY' });
    expect((await announced(g, 'billing.receipt')).map((r) => r.subject)).toEqual(['Receipt from Iron Works: ¥5,000']);
    const [payment] = await rows('select id from payments where invoice_id = $1', [paid.invoice.id]);
    for (const amount of [1000, 1000]) expect((await call(g, 'POST', `${g.org}/payments/${payment.id}/refund`, { requestId: randomUUID(), amount })).status).toBeLessThan(300);
    const refunds = await announced(g, 'billing.refund');
    expect(refunds).toHaveLength(2);
    expect(refunds[0].body_text).toContain('We refunded ¥1,000 for Tokyo camp.');
  });

  it('reminds of a renewal once per period, only where the gym switched it on', async () => {
    const g = await gym();
    const quiet = await gym();
    const renewsOn = new Date('2024-07-04T16:00:00Z');
    const subscribe = async (at: Gym, fields: { price?: number; cancel?: boolean; end?: Date } = {}) => {
      const m = await addMemberWithAccount(h, at.orgId);
      const plan = await createPlan(at);
      await rows(
        `insert into subscriptions (org_id, person_id, plan_id, status, price_amount, currency, started_at, current_period_start, current_period_end, cancel_at_period_end)
         values ($1, $2, $3, 'active', $4, 'USD', '2024-06-04', '2024-06-04', $5, $6)`,
        [at.orgId, m.personId, plan.id, fields.price ?? 9900, fields.end ?? renewsOn, fields.cancel ?? false],
      );
      return m;
    };
    const m = await subscribe(g);
    await subscribe(g, { price: 0 });
    await subscribe(g, { cancel: true });
    await subscribe(g, { end: new Date(renewsOn.getTime() + 2 * DAY) });
    await subscribe(quiet);
    await g.enable('billing.renewal_reminder');
    const run = (daysBefore: number) => h.runJob('messages.renewal-reminders', new Date(renewsOn.getTime() - daysBefore * DAY));
    const sent = (at: Gym) => announced(at, 'billing.renewal_reminder');
    await run(4);
    expect(await sent(g)).toEqual([]);
    await run(3);
    await run(2);
    const reminders = await sent(g);
    expect(reminders).toMatchObject([{ recipient: m.email, subject: 'Your Iron Works membership renews on Thursday, July 4' }]);
    expect(reminders[0].body_text).toContain('Your Unlimited membership renews on Thursday, July 4 for $99.00.');
    expect(await sent(quiet)).toEqual([]);
  });

  it('writes amounts in the currency’s own units', () => {
    expect(formatAmount(123456, 'USD')).toBe('$1,234.56');
    expect(formatAmount(5000, 'JPY')).toBe('¥5,000');
    expect(formatAmount(5000, 'KWD')).toBe('KWD 5.000');
    expect(formatAmount(5000, '1$x')).toBe('50.00 1$x');
  });
});

describe('class messages', () => {
  /** 6:00 PM in New York on a day that is always in the future. */
  const CLASS = { name: 'Strength', startsAt: '2040-03-06T23:00:00Z', durationMinutes: 60, capacity: 1 };
  async function classWith(g: Gym, count: number, fields: object = {}) {
    const session = (await call(g, 'POST', `${g.org}/class-sessions`, { locationId: g.locationId, ...CLASS, ...fields })).body;
    const plan = await createPlan(g);
    const members: Array<Awaited<ReturnType<typeof addMemberWithAccount>> & { reservation: { id: string; status: string } }> = [];
    for (let i = 0; i < count; i++) {
      const m = await addMemberWithAccount(h, g.orgId);
      await rows("insert into subscriptions (org_id, person_id, plan_id, status, price_amount, currency) values ($1, $2, $3, 'active', 0, 'USD')", [g.orgId, m.personId, plan.id]);
      members.push({ ...m, reservation: (await call(m, 'POST', `/my/orgs/${g.orgId}/reservations`, { sessionId: session.id })).body });
    }
    return { session, members, giveUp: (i: number) => call(members[i]!, 'DELETE', `/my/orgs/${g.orgId}/reservations/${members[i]!.reservation.id}`) };
  }

  it('tells people who get a place, unless they have given it up by then', async () => {
    const g = await gym();
    await g.enable('booking.confirmed');
    const { members, giveUp } = await classWith(g, 3);
    expect(members.map((m) => m.reservation.status)).toEqual(['booked', 'waitlisted', 'waitlisted']);
    expect(await announced(g, 'booking.confirmed')).toMatchObject([
      { recipient: members[0]!.email, subject: 'You are booked: Strength, Tuesday, March 6 at 6:00 PM' },
    ]);

    // The second gets the place and drops it before the event is handled, so only the third hears of one.
    expect((await giveUp(0)).status).toBeLessThan(300);
    expect((await giveUp(1)).status).toBeLessThan(300);
    const promoted = await announced(g, 'booking.promoted');
    expect(promoted).toMatchObject([{ recipient: members[2]!.email }]);
    expect(promoted[0].body_text).toContain('booked for Strength on Tuesday, March 6 at 6:00 PM, Main floor.');
    expect(await rows("select 1 from outbox_events where org_id = $1 and type = 'reservation.promoted'", [g.orgId])).toHaveLength(2);
  });

  it('tells everyone who was booked or waiting when a class is canceled, and nobody else', async () => {
    const g = await gym();
    const { session, members, giveUp } = await classWith(g, 4);
    expect((await giveUp(3)).status).toBeLessThan(300);
    expect((await call(g, 'POST', `${g.org}/class-sessions/${session.id}/cancel`)).status).toBeLessThan(300);
    const canceled = await announced(g, 'booking.class_canceled');
    expect(canceled.map((r) => r.recipient).sort()).toEqual(members.slice(0, 3).map((m) => m.email).sort());
    expect(canceled[0].subject).toBe('Canceled: Strength, Tuesday, March 6 at 6:00 PM');

    // The news arrives after the class would have started.
    const late = await classWith(g, 1);
    await call(g, 'POST', `${g.org}/class-sessions/${late.session.id}/cancel`);
    await rows("update class_sessions set starts_at = now() - interval '1 minute' where id = $1", [late.session.id]);
    expect(await announced(g, 'booking.class_canceled')).toHaveLength(3);
  });

  it('does not tell someone standing at the desk that they got a place', async () => {
    const g = await gym();
    const { session, members } = await classWith(g, 2, { startsAt: new Date(Date.now() + 20 * 60_000).toISOString() });
    const checkin = await call(g, 'POST', `${g.org}/checkins`, { personId: members[1]!.personId, sessionId: session.id, override: true, reason: 'Room for one more' });
    expect(checkin.status).toBeLessThan(300);
    expect(await rows("select 1 from outbox_events where org_id = $1 and type = 'reservation.promoted'", [g.orgId])).toHaveLength(1);
    expect(await announced(g, 'booking.promoted')).toEqual([]);
  });
});

describe('waivers to sign', () => {
  it('asks every active member with an account, once per version, unless they have signed it', async () => {
    const g = await gym();
    const signer = await addMemberWithAccount(h, g.orgId);
    await addMemberWithAccount(h, g.orgId, 'lead');
    await rows("insert into people (org_id, first_name, last_name, email, status) values ($1, 'No', 'Account', 'none@example.com', 'active')", [g.orgId]);
    // More people than one batch holds.
    const prefix = `crowd-${unique()}`;
    await rows(
      `with u as (insert into users (email, name) select $2 || '-' || n || '@example.com', 'C' from generate_series(1, 204) n returning id, email)
       insert into people (org_id, user_id, first_name, last_name, email, status) select $1, id, 'C', 'Rowd', email, 'active' from u`,
      [g.orgId, prefix],
    );
    const waiver = (await call(g, 'POST', `${g.org}/documents`, { name: 'Liability waiver', body: 'One' })).body;
    await call(g, 'POST', `${g.org}/documents`, { name: 'Photo policy', body: 'Optional', required: false });
    expect((await call(signer, 'POST', `/my/orgs/${g.orgId}/documents/${waiver.id}/sign`, { signedName: 'Mia', version: 1 })).status).toBe(201);
    const first = await announced(g, 'document.to_sign');
    expect(first).toHaveLength(204);
    expect(new Set(first.map((r) => r.recipient)).size).toBe(204);
    expect(first[0].subject).toBe('Please sign: Liability waiver');

    await rows("update people set status = 'inactive' where org_id = $1 and first_name = 'C'", [g.orgId]);
    await call(g, 'PATCH', `${g.org}/documents/${waiver.id}`, { body: 'Two' });
    expect((await announced(g, 'document.to_sign')).slice(204)).toMatchObject([{ recipient: signer.email }]);
  }, 20_000);
});
