import { randomBytes, randomUUID } from 'node:crypto';
import { StripePaymentProvider } from '@openjim/payments-stripe';
import { FakeStripe } from '@openjim/payments-stripe/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { backUp } from '../../test/backup.js';
import { registerOwner, startHarness, type Harness } from '../../test/harness.js';

/** A server restored from a backup, which knows nothing of the charges made after it. Stripe does, though it has forgotten the keys. */

const KEYS = { secretKey: 'sk_test_gym_0000000000000000', webhookSecret: 'whsec_gym_secret' };
const DAY = 86_400_000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY);
const stripe = new FakeStripe();
let h: Harness;
beforeAll(async () => {
  stripe.addAccount(KEYS.secretKey);
  h = await startHarness({
    providers: [new StripePaymentProvider({ fetch: stripe.fetch, maxNetworkRetries: 0, credentials: async () => KEYS })],
    env: { SECRETS_KEY: randomBytes(32).toString('base64') },
  });
});
afterAll(() => h.close());

const rows = async (sql: string, values: unknown[] = []) => (await h.db.pool.query(sql, values)).rows as Array<Record<string, any>>;

async function gym() {
  const owner = await registerOwner(h);
  const call = async (method: string, path: string, payload?: object) => {
    const res = await h.app.inject({ method: method as 'GET', url: `/v1/orgs/${owner.orgId}${path}`, headers: owner.headers, ...(payload ? { payload } : {}) });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json();
  };
  await call('PUT', '/payment-provider', { provider: 'stripe', credentials: KEYS });
  const plan = await call('POST', '/plans', { name: 'Monthly', kind: 'recurring', priceAmount: 8900, intervalUnit: 'month', holdFeeAmount: 1000 });
  /** Someone with a good card, a card that is declined, and a membership on the good one. */
  const member = async () => {
    const { id } = await call('POST', '/people', { firstName: 'Sasha', lastName: 'Stripe' });
    await call('POST', `/people/${id}/payment-methods/setup`, { kind: 'card', returnUrl: 'http://localhost:3000/people/x' });
    const [customer] = await rows('select provider_customer_id as id from provider_customers where person_id = $1', [id]);
    stripe.attachMethod(KEYS.secretKey, customer!.id, { details: { brand: 'visa', last4: '4242' } });
    stripe.attachMethod(KEYS.secretKey, customer!.id, { details: { brand: 'visa', last4: '0002' }, outcome: { kind: 'decline', decline: { code: 'card_declined' } } });
    const cards = (await call('POST', `/people/${id}/payment-methods/sync`)) as Array<{ id: string; last4: string }>;
    const [good, bad] = ['4242', '0002'].map((last4) => cards.find((c) => c.last4 === last4)!.id);
    const sold = await call('POST', `/people/${id}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: good } });
    return { good, bad, subscriptionId: sold.subscription.id as string };
  };
  /** Payments that went through, as OpenJim has them. */
  const taken = async () => (await rows("select provider_payment_id as id from payments where org_id = $1 and status = 'succeeded' order by 1", [owner.orgId])).map((p) => p.id as string);
  return { call, member, taken };
}

const charges = () => stripe.requestsTo('POST', '/v1/payment_intents').length;
const renewalWasDue = (subscriptionId: string, days: number) =>
  rows("update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1", [subscriptionId, daysFromNow(-days - 30), daysFromNow(-days)]);

it('charges no renewal and no hold fee again that was charged after the backup', async () => {
  const g = await gym();
  const [mia, noa] = [await g.member(), await g.member()];
  const today = new Date().toISOString().slice(0, 10);
  await g.call('POST', `/subscriptions/${noa.subscriptionId}/holds`, { requestId: randomUUID(), startsOn: today, reason: 'travel' });
  await renewalWasDue(mia.subscriptionId, 2);
  await rows("update membership_holds set next_fee_at = now() - interval '2 days' where subscription_id = $1", [noa.subscriptionId]);
  const restore = await backUp(h);

  const run = async () => {
    await h.runJob('billing.renewals');
    await h.runJob('billing.holds');
  };
  const before = await g.taken();
  await run();
  const after = await g.taken();
  expect(after).toHaveLength(before.length + 2);

  await restore();
  expect(await g.taken()).toEqual(before);
  stripe.forgetKeys();
  const sent = charges();
  await run();
  expect(charges()).toBe(sent);
  expect(await g.taken()).toEqual(after);
  expect(await rows("select 1 from invoices i join subscriptions s on s.id = i.subscription_id where s.id = $1 and i.status <> 'paid'", [mia.subscriptionId])).toEqual([]);
  expect(h.errors).toEqual([]);
});

it('finds the payment that a later attempt got, when the first one failed', async () => {
  const g = await gym();
  const mia = await g.member();
  const change = (paymentMethodId: string) => g.call('PUT', `/subscriptions/${mia.subscriptionId}/payment-method`, { paymentMethodId });
  await change(mia.bad!);
  await renewalWasDue(mia.subscriptionId, 2);
  const restore = await backUp(h);

  await h.runJob('billing.renewals');
  await change(mia.good!);
  const after = await g.taken();
  expect(after).toHaveLength(2);

  await restore();
  stripe.forgetKeys();
  const sent = charges();
  await h.runJob('billing.renewals');
  expect(await rows('select status from subscriptions where id = $1', [mia.subscriptionId])).toEqual([{ status: 'past_due' }]);
  await h.runJob('billing.retries', daysFromNow(3));
  expect(charges()).toBe(sent);
  expect(await g.taken()).toEqual(after);
  expect(await rows('select status from subscriptions where id = $1', [mia.subscriptionId])).toEqual([{ status: 'active' }]);
});
