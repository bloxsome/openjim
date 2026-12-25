import { randomUUID } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { StripePaymentProvider } from '@openjim/payments-stripe';
import { FakeStripe, signedWebhook, stripeEvent } from '@openjim/payments-stripe/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createCredentialStore } from './credentials.js';
import { registerOwner, startHarness, type Harness } from '../test/harness.js';

/**
 * The whole stack with the real Stripe adapter: API → billing engine →
 * adapter → Stripe's HTTP API, where the last hop is an in-memory model of
 * Stripe. It shows the pieces fit; it does not show Stripe agrees.
 */
const SECRETS_KEY = randomBytes(32).toString('base64');
const KEYS = { secretKey: 'sk_test_gym_0000000000000000', webhookSecret: 'whsec_gym_secret' };
let h: Harness;
const stripe = new FakeStripe();

beforeAll(async () => {
  stripe.addAccount(KEYS.secretKey);
  let resolve: (orgId: string) => Promise<Record<string, string> | undefined> = async () => undefined;
  const provider = new StripePaymentProvider({
    fetch: stripe.fetch,
    maxNetworkRetries: 0,
    credentials: async (orgId) => {
      const stored = await resolve(orgId);
      return stored?.secretKey && stored.webhookSecret ? { secretKey: stored.secretKey, webhookSecret: stored.webhookSecret } : undefined;
    },
  });
  h = await startHarness({ providers: [provider], env: { SECRETS_KEY } });
  const store = createCredentialStore(h.db, SECRETS_KEY);
  resolve = (orgId) => store.get(orgId, 'stripe');
});
afterAll(() => h.close());

it('connects Stripe, saves a card through the hosted form, sells, declines, refunds and settles a bank debit by webhook', async () => {
  const owner = await registerOwner(h, 'Stripe Gym');
  const call = (method: string, path: string, payload?: object) =>
    h.app.inject({ method: method as 'GET', url: `/v1/orgs/${owner.orgId}${path}`, headers: owner.headers, ...(payload ? { payload } : {}) });

  // A key Stripe does not know is refused; the gym's real key is accepted.
  const wrong = await call('PUT', '/payment-provider', { provider: 'stripe', credentials: { ...KEYS, secretKey: 'sk_test_unknown_000000000000' } });
  expect(wrong.statusCode).toBe(400);
  expect((await call('PUT', '/payment-provider', { provider: 'stripe', credentials: KEYS })).statusCode).toBe(200);

  const person = (await call('POST', '/people', { firstName: 'Sasha', lastName: 'Stripe', email: `sasha-${Date.now()}@example.com` })).json();
  const base = `/people/${person.id}`;

  // Hosted form: we get Stripe's address and never see a card number.
  const setup = await call('POST', `${base}/payment-methods/setup`, { kind: 'card', returnUrl: 'http://localhost:3000/people/x?tab=memberships' });
  expect(setup.statusCode).toBe(200);
  expect(setup.json().provider).toBe('stripe');
  expect(setup.json().data.url).toMatch(/^https:\/\//);
  const [created] = stripe.requestsTo('POST', '/v1/customers');
  expect(created!.form.email).toBe(person.email);
  const customerId = (await h.db.pool.query('select provider_customer_id from provider_customers where person_id = $1', [person.id])).rows[0]
    .provider_customer_id as string;

  // The person finishes the form at Stripe three times: a good card, a card that declines, a bank account.
  stripe.attachMethod(KEYS.secretKey, customerId, { details: { brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2031 } });
  stripe.attachMethod(KEYS.secretKey, customerId, {
    details: { brand: 'mastercard', last4: '0002' },
    outcome: { kind: 'decline', decline: { code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.' } },
  });
  stripe.attachMethod(KEYS.secretKey, customerId, { type: 'us_bank_account', outcome: { kind: 'processing' } });
  const methods = (await call('POST', `${base}/payment-methods/sync`)).json() as Array<{ id: string; kind: string; last4: string | null }>;
  expect(methods.map((m) => m.kind).sort()).toEqual(['bank_debit', 'card', 'card']);
  const good = methods.find((m) => m.last4 === '4242')!;
  const bad = methods.find((m) => m.last4 === '0002')!;
  const bank = methods.find((m) => m.kind === 'bank_debit')!;

  const plan = (await call('POST', '/plans', { name: 'Monthly', kind: 'recurring', priceAmount: 8900, intervalUnit: 'month' })).json();
  const sell = (paymentMethodId: string) => call('POST', `${base}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId } });

  // A decline sells nothing and shows Stripe's customer-facing message.
  const declined = await sell(bad.id);
  expect(declined.statusCode).toBe(402);
  expect(declined.json().error.message).toContain('insufficient funds');

  // A good card: one PaymentIntent for the exact amount, carrying our idempotency key.
  const sold = await sell(good.id);
  expect(sold.statusCode).toBe(201);
  expect(sold.json()).toMatchObject({ subscription: { status: 'active' }, invoice: { status: 'paid', amount: 8900 } });
  const intents = stripe.requestsTo('POST', '/v1/payment_intents');
  const charge = intents[intents.length - 1]!;
  expect(charge.form).toMatchObject({ amount: '8900', currency: 'usd', customer: customerId, confirm: 'true' });
  expect(charge.idempotencyKey).toMatch(/^inv_/);

  // Partial refund goes to Stripe against that PaymentIntent.
  const detail = (await call('GET', `/invoices/${sold.json().invoice.id}`)).json();
  const refund = await call('POST', `/payments/${detail.payments[0].id}/refund`, { requestId: randomUUID(), amount: 2000 });
  expect(refund.statusCode).toBe(200);
  expect(refund.json().refundedAmount).toBe(2000);
  expect(stripe.requestsTo('POST', '/v1/refunds')[0]!.form.amount).toBe('2000');

  // Neither is made twice when their answers were lost and it took two days to ask again, by when Stripe has forgotten the keys.
  const paymentId = detail.payments[0].id as string;
  const ids = async () => (await h.db.pool.query('select p.provider_payment_id, r.provider_refund_id from payments p join refunds r on r.payment_id = p.id where p.id = $1', [paymentId])).rows;
  const before = await ids();
  const posts = () => [stripe.requestsTo('POST', '/v1/payment_intents').length, stripe.requestsTo('POST', '/v1/refunds').length];
  const sent = posts();
  await h.db.pool.query("update payments set status = 'pending', provider_payment_id = null, created_at = now() - interval '2 days' where id = $1", [paymentId]);
  await h.db.pool.query("update refunds set status = 'pending', provider_refund_id = null, created_at = now() - interval '2 days' where payment_id = $1", [paymentId]);
  stripe.forgetKeys();
  await h.runJob('billing.retries', new Date());
  expect(await ids()).toEqual(before);
  expect(posts()).toEqual(sent);

  // A bank debit starts the membership with the invoice open; Stripe's signed webhook settles it.
  const pack = (await call('POST', '/plans', { name: 'Pack', kind: 'pack', priceAmount: 5000, classCredits: 5 })).json();
  const pending = await call('POST', `${base}/subscriptions`, { requestId: randomUUID(), planId: pack.id, payment: { type: 'method', paymentMethodId: bank.id } });
  expect(pending.statusCode).toBe(201);
  expect(pending.json().invoice.status).toBe('open');
  const invoiceId = pending.json().invoice.id as string;
  const providerPaymentId = (await h.db.pool.query('select provider_payment_id from payments where invoice_id = $1', [invoiceId])).rows[0]
    .provider_payment_id as string;
  const intent = stripe.intent(KEYS.secretKey, providerPaymentId)!;

  const deliver = (secret: string) => {
    const signed = signedWebhook(stripeEvent('payment_intent.succeeded', { ...intent, status: 'succeeded' }), { secret, orgId: null });
    return h.app.inject({
      method: 'POST',
      url: `/v1/webhooks/payments/stripe/${owner.orgId}`,
      headers: { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) },
      payload: signed.rawBody,
    });
  };
  expect((await deliver('whsec_someone_else')).statusCode).toBe(400);
  expect((await call('GET', `/invoices/${invoiceId}`)).json().status).toBe('open');
  expect((await deliver(KEYS.webhookSecret)).statusCode).toBe(200);
  expect((await call('GET', `/invoices/${invoiceId}`)).json().status).toBe('paid');
  // Stripe delivers at least once: a repeat changes nothing.
  expect((await deliver(KEYS.webhookSecret)).statusCode).toBe(200);
  expect((await call('GET', `/invoices/${invoiceId}`)).json().payments).toHaveLength(1);
});

it('goes on after a gym replaces its test account with its real one', async () => {
  const [test, live] = ['sk_test_first_000000000000000', 'sk_live_second_00000000000000'];
  stripe.addAccount(test);
  stripe.addAccount(live);
  const owner = await registerOwner(h, 'Moved Gym');
  const call = (method: string, path: string, payload?: object) =>
    h.app.inject({ method: method as 'GET', url: `/v1/orgs/${owner.orgId}${path}`, headers: owner.headers, ...(payload ? { payload } : {}) });
  const connect = (secretKey: string) => call('PUT', '/payment-provider', { provider: 'stripe', credentials: { ...KEYS, secretKey } });
  await connect(test);
  const person = (await call('POST', '/people', { firstName: 'Sasha', lastName: 'Stripe' })).json();
  const base = `/people/${person.id}`;
  const setup = () => call('POST', `${base}/payment-methods/setup`, { kind: 'card', returnUrl: 'http://localhost:3000/people/x' });
  const customer = async () => (await h.db.pool.query('select provider_customer_id as id from provider_customers where person_id = $1', [person.id])).rows[0].id as string;
  const sync = async () => (await call('POST', `${base}/payment-methods/sync`)).json() as Array<{ id: string }>;
  await setup();
  stripe.attachMethod(test, await customer());
  const [old] = await sync();
  const plan = (await call('POST', '/plans', { name: 'Monthly', kind: 'recurring', priceAmount: 8900, intervalUnit: 'month' })).json();
  const sell = (paymentMethodId: string) => call('POST', `${base}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId } });
  expect((await sell(old!.id)).statusCode).toBe(201);

  expect((await connect(live)).statusCode).toBe(200);
  // The old card is unknown there. That is an answer, not an outage to wait out.
  expect((await sell(old!.id)).statusCode).toBe(402);
  expect(await sync()).toHaveLength(1);
  // A card held to the reader needs no customer record.
  stripe.addTerminalLocation(live);
  const locationId = (await call('POST', '/locations', { name: 'Main', timezone: 'UTC' })).json().id;
  const { readers } = (await call('POST', '/card-readers', { locationId, label: 'Front desk', reader: { registrationCode: 'simulated-wpe' } })).json();
  const variantId = (await call('POST', '/products', { name: 'Water', trackStock: false, variants: [{ priceAmount: 500 }] })).json().variants[0].id;
  const sale = { requestId: randomUUID(), locationId, personId: person.id, lines: [{ variantId, quantity: 1 }], expectedAmount: 500, payment: { type: 'reader', readerId: readers[0].id } };
  expect((await call('POST', '/sales', sale)).json()).toMatchObject({ status: 'at_reader' });
  expect((await setup()).statusCode).toBe(200);
  stripe.attachMethod(live, await customer());
  const [, added] = await sync();
  expect((await sell(added!.id)).statusCode).toBe(201);
});

it('calls off what Stripe will not charge for because the amount is too small, so that nothing waits for an answer that never comes', async () => {
  const owner = await registerOwner(h, 'Small Amounts');
  const call = (method: string, path: string, payload?: object) =>
    h.app.inject({ method: method as 'GET', url: `/v1/orgs/${owner.orgId}${path}`, headers: owner.headers, ...(payload ? { payload } : {}) });
  await call('PUT', '/payment-provider', { provider: 'stripe', credentials: KEYS });
  const person = (await call('POST', '/people', { firstName: 'Sasha', lastName: 'Stripe' })).json();
  const base = `/people/${person.id}`;
  await call('POST', `${base}/payment-methods/setup`, { kind: 'card', returnUrl: 'http://localhost:3000/people/x' });
  const [customer] = (await h.db.pool.query('select provider_customer_id as id from provider_customers where person_id = $1', [person.id])).rows;
  stripe.attachMethod(KEYS.secretKey, customer.id);
  const [card] = (await call('POST', `${base}/payment-methods/sync`)).json() as Array<{ id: string }>;
  const payment = { type: 'method', paymentMethodId: card!.id };
  const plan = async (name: string, priceAmount: number) => (await call('POST', '/plans', { name, kind: 'recurring', priceAmount, intervalUnit: 'month' })).json().id as string;
  const [from, to] = [await plan('Basic', 3000), await plan('Basic plus', 3010)];
  const sold = (await call('POST', `${base}/subscriptions`, { requestId: randomUUID(), planId: from, payment })).json();
  const membership = `/subscriptions/${sold.subscription.id}`;

  const refused = { statusCode: 402, message: 'The payment provider does not accept this amount for this payment method. Nothing was charged. Pay another way' };
  const answer = (res: { statusCode: number; json(): any }) => ({ statusCode: res.statusCode, message: res.json().error?.message });
  const { amount } = (await call('GET', `${membership}/plan-switch-preview?planId=${to}&timing=now`)).json();
  expect(amount).toBe(10);
  const change = { requestId: randomUUID(), planId: to, timing: 'now', expectedAmount: amount, expectedPayBackAmount: 0 };
  // Asking again with the same request gets the same answer.
  for (let i = 0; i < 2; i++) expect(answer(await call('POST', `${membership}/plan-switch`, { ...change, payment }))).toEqual(refused);

  const locationId = (await call('POST', '/locations', { name: 'Main', timezone: 'UTC' })).json().id;
  const variantId = (await call('POST', '/products', { name: 'Sticker', trackStock: false, variants: [{ priceAmount: 40 }] })).json().variants[0].id;
  const sale = { requestId: randomUUID(), locationId, personId: person.id, lines: [{ variantId, quantity: 1 }], expectedAmount: 40, payment };
  expect(answer(await call('POST', '/sales', sale))).toEqual(refused);

  const { rows } = await h.db.pool.query(
    'select p.amount, p.status, p.failure_reason as reason, i.status as invoice from payments p join invoices i on i.id = p.invoice_id where p.org_id = $1 order by p.amount',
    [owner.orgId],
  );
  expect(rows).toEqual([
    { amount: 10, status: 'failed', reason: 'amount_refused', invoice: 'void' },
    { amount: 40, status: 'failed', reason: 'amount_refused', invoice: 'void' },
    { amount: 3000, status: 'succeeded', reason: null, invoice: 'paid' },
  ]);
  // The membership is as it was, and can change with the difference paid another way.
  expect((await call('POST', `${membership}/plan-switch`, { ...change, requestId: randomUUID(), payment: { type: 'manual' } })).json()).toMatchObject({ planId: to, status: 'active' });
});
