import { randomBytes, randomUUID } from 'node:crypto';
import { SquareCommerceProvider, SquarePaymentProvider, type SquareCredentials, type SquareOptions } from '@openjim/payments-square';
import { FakeSquare, signedWebhook, squareEvent, TOKENS } from '@openjim/payments-square/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCredentialStore } from './credentials.js';
import { addMemberWithAccount, registerOwner, startHarness, type Actor, type Harness } from '../test/harness.js';
import { openShop } from '../test/shop.js';

/**
 * The whole stack with the real Square adapter: API → billing engine →
 * adapter → Square's HTTP API, where the last hop is an in-memory model of
 * Square. It shows the pieces fit; it does not show Square agrees.
 */
const SECRETS_KEY = randomBytes(32).toString('base64');
const PUBLIC_API_URL = 'https://api.gym.example';
let h: Harness;
let accounts = 0;
const square = new FakeSquare();

beforeAll(async () => {
  let resolve: (orgId: string) => Promise<Record<string, string> | undefined> = async () => undefined;
  const options: SquareOptions = {
    fetch: square.fetch,
    maxNetworkRetries: 0,
    credentials: async (orgId) => (await resolve(orgId)) as unknown as SquareCredentials | undefined,
  };
  h = await startHarness({ providers: [new SquarePaymentProvider(options)], commerceProviders: [new SquareCommerceProvider(options)], env: { SECRETS_KEY, PUBLIC_API_URL } });
  const store = createCredentialStore(h.db, SECRETS_KEY);
  resolve = (orgId) => store.get(orgId, 'square');
});
afterAll(() => h.close());

const call = (actor: Actor, method: string, url: string, payload?: object) =>
  h.app.inject({ method: method as 'GET', url: `/v1${url}`, headers: actor.headers, ...(payload ? { payload } : {}) });

/** Keys for a new Square sandbox account with one location in dollars. */
function newKeys() {
  accounts += 1;
  const keys = {
    applicationId: `sandbox-sq0idb-${accounts}`,
    accessToken: `EAAA-token-${accounts}`,
    locationId: 'LMAIN',
    webhookSignatureKey: `signature-key-${accounts}`,
  };
  square.addAccount(keys.accessToken);
  return keys;
}

/** A gym connected to its own Square account, with a member and a plan for sale. */
async function gym() {
  const owner = await registerOwner(h, 'Square Gym');
  const keys = newKeys();
  const org = `/orgs/${owner.orgId}`;
  expect((await call(owner, 'PUT', `${org}/payment-provider`, { provider: 'square', credentials: keys })).statusCode).toBe(200);
  const mia = await addMemberWithAccount(h, owner.orgId);
  const my = `/my/orgs/${owner.orgId}`;
  const plan = (await call(owner, 'POST', `${org}/plans`, { name: 'Monthly', kind: 'recurring', priceAmount: 8900, intervalUnit: 'month' })).json();

  const addCard = async (token: string = TOKENS.good) => {
    await call(mia, 'POST', `${my}/payment-methods/setup`, {});
    const res = await call(mia, 'POST', `${my}/payment-methods`, { token });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string };
  };
  const buy = (paymentMethodId: string) => call(mia, 'POST', `${my}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId } });
  const deliver = (type: string, object: Record<string, unknown>, options: { key?: string; url?: string; to?: string } = {}) => {
    const url = `/v1/webhooks/payments/square/${options.to ?? owner.orgId}`;
    const signed = signedWebhook(squareEvent(type, object), { key: options.key ?? keys.webhookSignatureKey, url: options.url ?? `${PUBLIC_API_URL}${url}` });
    return h.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', ...(signed.headers as object) }, payload: signed.rawBody });
  };
  const payments = async () =>
    (await h.db.pool.query('select id, status, provider_payment_id, invoice_id from payments where org_id = $1 order by created_at', [owner.orgId])).rows as Array<{
      id: string;
      status: string;
      provider_payment_id: string | null;
      invoice_id: string;
    }>;
  const invoice = async (id: string) => (await call(owner, 'GET', `${org}/invoices/${id}`)).json();
  return { owner, mia, keys, org, my, plan, addCard, buy, deliver, payments, invoice };
}

const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

describe('connecting', () => {
  it('shows the webhook address before there are keys, checks the keys, and never returns them', async () => {
    const owner = await registerOwner(h);
    const org = `/orgs/${owner.orgId}`;
    const info = async () => (await call(owner, 'GET', `${org}/payment-providers`)).json().find((p: { id: string }) => p.id === 'square');
    expect(await info()).toMatchObject({
      connected: false,
      webhookUrl: `${PUBLIC_API_URL}/v1/webhooks/payments/square/${owner.orgId}`,
      capabilities: { methods: ['card'], currencies: [], testMode: false },
    });

    const keys = newKeys();
    const put = (changes: object) => call(owner, 'PUT', `${org}/payment-provider`, { provider: 'square', credentials: { ...keys, ...changes } });
    const wrong = await put({ locationId: 'LOTHER' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.message).toContain('It has: Main (LMAIN).');
    expect((await info()).connected).toBe(false);

    const ok = await put({});
    expect(ok.statusCode).toBe(200);
    expect(ok.body).not.toContain(keys.accessToken);
    expect(await info()).toMatchObject({ connected: true, capabilities: { currencies: ['USD'], testMode: true } });
  });

  it('refuses a location that is paid in another currency than the gym', async () => {
    const owner = await registerOwner(h);
    const keys = newKeys();
    square.addAccount(keys.accessToken, [{ currency: 'CAD' }]);
    const res = await call(owner, 'PUT', `/orgs/${owner.orgId}/payment-provider`, { provider: 'square', credentials: keys });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('takes payments in CAD, but your gym’s prices are in USD');
  });
});

describe('adding a card', () => {
  it('gives the page what Square’s form needs, then stores the token it returns once', async () => {
    const { mia, my, keys } = await gym();
    expect((await call(mia, 'POST', `${my}/payment-methods`, { token: TOKENS.good })).statusCode).toBe(400);
    const setup = (await call(mia, 'POST', `${my}/payment-methods/setup`, {})).json();
    expect(setup).toEqual({
      provider: 'square',
      data: { applicationId: keys.applicationId, locationId: 'LMAIN', givenName: 'Mia', familyName: 'Member', email: mia.email },
    });

    const attach = () => call(mia, 'POST', `${my}/payment-methods`, { token: TOKENS.good });
    const [first, second] = await Promise.all([attach(), attach()]);
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(first.json()).toMatchObject({ provider: 'square', kind: 'card', brand: 'Visa', last4: '1111', isDefault: true });
    expect(second.json()).toEqual(first.json());
    expect((await call(mia, 'GET', `${my}/payment-methods`)).json()).toHaveLength(1);
  });

  it('answers a refused card and an outage differently, and saves nothing for either', async () => {
    const { mia, my } = await gym();
    await call(mia, 'POST', `${my}/payment-methods/setup`, {});
    const refused = await call(mia, 'POST', `${my}/payment-methods`, { token: TOKENS.refused });
    expect(refused.statusCode).toBe(402);
    expect(refused.json().error.message).toBe('The card was not accepted. Check the details, or use another card.');
    square.failNext();
    const outage = await call(mia, 'POST', `${my}/payment-methods`, { token: TOKENS.good });
    expect(outage.statusCode).toBe(502);
    expect((await call(mia, 'GET', `${my}/payment-methods`)).json()).toEqual([]);
  });

  it('is done by staff for a person of their own gym only', async () => {
    const { owner, org, mia } = await gym();
    const other = await gym();
    const url = `${org}/people/${mia.personId}/payment-methods`;
    expect((await call(owner, 'POST', `${url}/setup`, {})).statusCode).toBe(200);
    expect((await call(other.owner, 'POST', url, { token: TOKENS.good })).statusCode).toBe(404);
    expect((await call(other.owner, 'POST', `${other.org}/people/${mia.personId}/payment-methods`, { token: TOKENS.good })).statusCode).toBe(404);
    expect((await call(owner, 'POST', url, { token: TOKENS.good })).statusCode).toBe(201);
  });

  it('sends apps that cannot show the form to the member’s page on the web', async () => {
    const { mia, my, owner } = await gym();
    expect((await call(mia, 'GET', `${my}/payment-options`)).json()).toEqual({
      provider: 'square',
      hostedSetup: false,
      webFormUrl: `http://localhost:3000/member/membership?gym=${owner.orgId}`,
      methods: ['card'],
    });
  });

  it('takes a token only for a provider whose form returns one', async () => {
    const { mia, my, owner, org } = await gym();
    await call(owner, 'PUT', `${org}/payment-provider`, { provider: 'fake' });
    await call(mia, 'POST', `${my}/payment-methods/setup`, {});
    expect((await call(mia, 'POST', `${my}/payment-methods`, { token: TOKENS.good })).statusCode).toBe(400);
  });

  it('offers no bank debits, and says so', async () => {
    const { mia, my } = await gym();
    const res = await call(mia, 'POST', `${my}/payment-methods/setup`, { kind: 'bank_debit' });
    expect([res.statusCode, res.json().error.message]).toEqual([400, 'Square cannot save this kind of payment method']);
  });

  it('works again for someone known at the account that was connected before', async () => {
    const { owner, org, mia, my, addCard, buy } = await gym();
    const old = await addCard();
    expect((await call(owner, 'PUT', `${org}/payment-provider`, { provider: 'square', credentials: newKeys() })).statusCode).toBe(200);
    const added = await addCard();
    expect((await buy(added.id)).statusCode).toBe(201);
    expect((await buy(old.id)).statusCode).toBe(402);
    expect((await call(mia, 'GET', `${my}/payment-methods`)).json()).toHaveLength(2);
  });

  it('is disabled at Square when it is removed here', async () => {
    const { mia, my, addCard } = await gym();
    const card = await addCard();
    expect((await call(mia, 'DELETE', `${my}/payment-methods/${card.id}`)).statusCode).toBe(204);
    expect(square.requests.at(-1)!.path).toMatch(/^\/v2\/cards\/[^/]+\/disable$/);
  });
});

describe('taking payments', () => {
  it('sells, declines, and refunds in part and in full', async () => {
    const { owner, org, addCard, buy, payments, keys } = await gym();
    const declined = await buy((await addCard(TOKENS.declinesWhenCharged)).id);
    expect(declined.statusCode).toBe(402);
    expect(declined.json().error.message).toBe('The payment was declined: insufficient funds');

    const sold = await buy((await addCard()).id);
    expect(sold.statusCode).toBe(201);
    expect(sold.json()).toMatchObject({ subscription: { status: 'active' }, invoice: { status: 'paid', amount: 8900 } });
    const payment = (await payments()).at(-1)!;
    expect(square.payment(keys.accessToken, payment.provider_payment_id!)).toMatchObject({
      status: 'COMPLETED',
      amount_money: { amount: 8900, currency: 'USD' },
      location_id: 'LMAIN',
      reference_id: payment.id,
    });

    const refund = (body: object) => call(owner, 'POST', `${org}/payments/${payment.id}/refund`, body);
    expect((await refund({ requestId: randomUUID(), amount: 2000, reason: 'One class missed' })).json().refundedAmount).toBe(2000);
    expect((await refund({ requestId: randomUUID() })).json().refundedAmount).toBe(8900);
    expect(square.payment(keys.accessToken, payment.provider_payment_id!).refunded_money.amount).toBe(8900);
  });

  it('finds a charge whose answer was lost, without charging again', async () => {
    const { addCard, buy, payments, invoice, keys } = await gym();
    const card = await addCard();
    square.loseNextAnswer();
    expect((await buy(card.id)).statusCode).toBe(502);
    expect(await payments()).toMatchObject([{ status: 'pending', provider_payment_id: null }]);

    await h.runJob('billing.retries', later(10));
    const [payment] = await payments();
    expect(payment).toMatchObject({ status: 'succeeded', provider_payment_id: square.paymentsOf(keys.accessToken)[0]!.id });
    expect((await invoice(payment!.invoice_id)).status).toBe('paid');
    expect(square.paymentsOf(keys.accessToken)).toHaveLength(1);
  });
});

describe('webhooks', () => {
  /** A sale whose answer was lost: only the webhook knows how it went. */
  async function unanswered() {
    const world = await gym();
    const card = await world.addCard();
    square.loseNextAnswer();
    await world.buy(card.id);
    const [payment] = await world.payments();
    const atSquare = square.paymentsOf(world.keys.accessToken)[0]!;
    return { ...world, atSquare, status: async () => (await world.invoice(payment!.invoice_id)).status as string };
  }

  it('are believed only with this gym’s signature over the address in its settings', async () => {
    const { deliver, atSquare, status } = await unanswered();
    expect((await deliver('payment.updated', atSquare, { key: 'signature-key-of-another' })).statusCode).toBe(400);
    expect((await deliver('payment.updated', atSquare, { url: 'https://elsewhere.example/hook' })).statusCode).toBe(400);
    expect(await status()).toBe('open');
    expect((await deliver('payment.updated', atSquare)).statusCode).toBe(200);
    expect(await status()).toBe('paid');
  });

  it('change nothing when they are repeated or arrive in the wrong order', async () => {
    const { deliver, atSquare, status, payments } = await unanswered();
    for (const object of [atSquare, { ...atSquare, status: 'APPROVED' }, { ...atSquare, status: 'FAILED' }, atSquare]) {
      expect((await deliver('payment.updated', object)).statusCode).toBe(200);
    }
    await h.runJob('billing.retries', later(10));
    expect(await status()).toBe('paid');
    expect(await payments()).toMatchObject([{ status: 'succeeded', provider_payment_id: atSquare.id }]);
  });

  it('cannot settle another gym’s payment', async () => {
    const { atSquare, status } = await unanswered();
    const other = await gym();
    expect((await other.deliver('payment.updated', atSquare)).statusCode).toBe(200);
    expect(await status()).toBe('open');
  });

  it('settle a refund Square was still working on, and give the amount back when it fails', async () => {
    const { owner, org, addCard, buy, payments, deliver, keys } = await gym();
    await buy((await addCard()).id);
    const [payment] = await payments();
    square.refundStatus = 'PENDING';
    await call(owner, 'POST', `${org}/payments/${payment!.id}/refund`, { requestId: randomUUID(), amount: 3000 }).finally(() => (square.refundStatus = 'COMPLETED'));
    const refunds = async () =>
      (await h.db.pool.query('select status, provider_refund_id from refunds where payment_id = $1', [payment!.id])).rows as Array<{ status: string; provider_refund_id: string }>;
    const [pending] = await refunds();
    expect(pending!.status).toBe('pending');
    const refund = square.refund(keys.accessToken, pending!.provider_refund_id);
    await deliver('refund.updated', { ...refund, status: 'REJECTED' });
    await deliver('refund.updated', { ...refund, status: 'PENDING' });
    expect((await refunds()).map((r) => r.status)).toEqual(['failed']);
    const { refundedAmount } = (await h.db.pool.query('select refunded_amount as "refundedAmount" from payments where id = $1', [payment!.id])).rows[0];
    expect(refundedAmount).toBe(0);
  });
});

describe('products and stock kept alike with Square', () => {
  it('counts a sale on either side on both, for a gym that takes its cards elsewhere', async () => {
    const shop = await openShop(h);
    const { orgId } = shop;
    const keys = newKeys();
    const early = await shop.call('GET', '/commerce/square/locations');
    expect([early.statusCode, early.json().error.message]).toEqual([400, 'Enter your Square keys first']);
    await shop.ok('PUT', '/commerce/square/keys', { credentials: keys });
    // The gym still charges with what it had.
    expect((await shop.ok('GET', '/payment-provider')).provider).toBe('fake');
    const { available } = await shop.ok('GET', '/commerce');
    expect(available.find((a: { provider: string }) => a.provider === 'square')).toMatchObject({ keysStored: true, webhookUrl: `${PUBLIC_API_URL}/v1/webhooks/payments/square/${orgId}` });
    expect(await shop.ok('GET', '/commerce/square/locations')).toMatchObject([{ id: 'LMAIN', currency: 'USD', active: true }]);

    const item = square.addItem(keys.accessToken, { name: 'Shaker' }, [{ price_money: { amount: 1200, currency: 'USD' } }]);
    const variationId = item.item_data.variations[0].id as string;
    square.recount(keys.accessToken, variationId, 8);
    await shop.ok('PUT', '/commerce', { provider: 'square', owner: 'outside', locations: [{ locationId: shop.locationId, externalId: 'LMAIN' }] });
    await h.syncCommerce(orgId);
    expect(await shop.ok('GET', '/commerce/log?show=open')).toEqual([]);
    const [shaker] = await shop.ok('GET', '/products');
    expect(shaker).toMatchObject({ name: 'Shaker', keptIn: 'square', variants: [{ priceAmount: 1200, stock: [{ onHand: 8 }] }] });
    const variantId = shaker.variants[0].id as string;

    const deliver = (type: string, key = keys.webhookSignatureKey) => {
      const url = `/v1/webhooks/payments/square/${orgId}`;
      const signed = signedWebhook(squareEvent(type, { id: 'whatever' }), { key, url: `${PUBLIC_API_URL}${url}` });
      return h.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', ...(signed.headers as object) }, payload: signed.rawBody });
    };
    square.sell(keys.accessToken, variationId, 2);
    expect((await deliver('inventory.count.updated', 'forged')).statusCode).toBe(400);
    await h.syncCommerce(orgId);
    expect(await shop.onHand(variantId)).toBe(8);
    // Reported twice, it counts once.
    for (let i = 0; i < 2; i++) {
      expect((await deliver('inventory.count.updated')).statusCode).toBe(200);
      await h.syncCommerce(orgId);
    }
    expect(await shop.onHand(variantId)).toBe(6);
    await shop.sold({ lines: [{ variantId, quantity: 1 }] });
    await h.syncCommerce(orgId);
    expect(square.onHand(keys.accessToken, variationId)).toBe(5);

    square.editItem(keys.accessToken, item.id, (i) => void (i.item_data.name = 'Steel shaker'));
    expect((await deliver('catalog.version.updated')).statusCode).toBe(200);
    await h.syncCommerce(orgId);
    expect((await shop.ok('GET', '/products')).map((p: { name: string }) => p.name)).toEqual(['Steel shaker']);
    expect(await shop.ok('GET', '/commerce/log?show=open')).toEqual([]);
  });

  it('writes a product of OpenJim to Square with its stock', async () => {
    const shop = await openShop(h);
    const keys = newKeys();
    await shop.ok('PUT', '/commerce/square/keys', { credentials: keys });
    const bar = await shop.product({ name: 'Bar', description: 'Oats & <nuts>', variants: [{ size: 'Small', priceAmount: 300, sku: 'B-S' }, { size: 'Large', priceAmount: 500 }] }, 12);
    await shop.ok('PUT', '/commerce', { provider: 'square', owner: 'openjim', locations: [{ locationId: shop.locationId, externalId: 'LMAIN' }] });
    await h.syncCommerce(shop.orgId);
    expect(await shop.ok('GET', '/commerce/log?show=open')).toEqual([]);
    const [item, ...others] = square.itemsOf(keys.accessToken);
    expect(others).toEqual([]);
    const variations = item!.item_data.variations;
    expect(variations.map((v: any) => [v.item_variation_data.name, v.item_variation_data.price_money.amount])).toEqual([['Small', 300], ['Large', 500]]);
    expect(square.onHand(keys.accessToken, variations[0].id)).toBe(12);
    // Looking again finds nothing to do.
    const writes = () => square.requestsTo('POST', '/v2/catalog/object').length + square.requestsTo('POST', '/v2/inventory/changes/batch-create').length;
    const before = writes();
    await shop.ok('POST', '/commerce/sync');
    await h.syncCommerce(shop.orgId);
    expect(writes()).toBe(before);
    expect((await shop.ok('GET', '/products'))[0].id).toBe(bar.id);
  });
});
