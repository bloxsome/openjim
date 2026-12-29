import { ProviderAccessError, UnsupportedCapabilityError, type ChargeInput, type ProviderCustomerRef } from '@openjim/provider-kit';
import { describe, expect, it } from 'vitest';
import { NOT_CONNECTED_MESSAGE, SquarePaymentProvider, type SquareOptions } from './index.js';
import { LIVE, SANDBOX, TOKENS, type FakeOutcome } from './testing/fakeSquare.js';
import { createWorld, CREDENTIALS_A, ORG_A, ORG_B, TOKEN_A, TOKEN_B, type TestWorld } from './testing/setup.js';

const PERSON = { personId: '7b0f7c1e-0000-4000-8000-000000000001', email: 'member@example.com', givenName: 'Mem', familyName: 'Ber' };
const PAYMENT_ID = '7b0f7c1e-0000-4000-8000-000000000002';
const usd = (amount: number) => ({ amount, currency: 'USD' });

const last = (world: TestWorld) => world.fake.requests.at(-1)!;

async function withCard(options: Partial<SquareOptions> = {}, outcome?: FakeOutcome, locations?: Array<{ id: string; currency?: string }>) {
  const world = createWorld(options);
  if (locations) world.fake.addAccount(TOKEN_A, locations);
  const customer = await world.provider.createCustomer(ORG_A, PERSON);
  const saved = await world.provider.completeMethodSetup(ORG_A, customer, TOKENS.good);
  if (saved.status !== 'saved') throw new Error('the card was not saved');
  const cardId = saved.method.providerMethodId;
  if (outcome) world.fake.setOutcome(TOKEN_A, cardId, outcome);
  const input = (overrides: Partial<ChargeInput> = {}): ChargeInput => ({
    idempotencyKey: 'inv_1_a1',
    customer,
    providerMethodId: cardId,
    amount: usd(4900),
    offSession: true,
    metadata: { orgId: 'org-a', paymentId: PAYMENT_ID },
    ...overrides,
  });
  return { ...world, customer, cardId, input, charge: (overrides?: Partial<ChargeInput>) => world.provider.charge(ORG_A, input(overrides)) };
}

async function withPayment(amount = 4900) {
  const world = await withCard();
  const result = await world.charge({ amount: usd(amount) });
  if (result.status !== 'succeeded') throw new Error('the charge failed');
  return { ...world, paymentId: result.providerPaymentId };
}

describe('connecting', () => {
  const verify = (changes: Partial<typeof CREDENTIALS_A> = {}, currency = 'USD', world = createWorld()) =>
    world.provider.verifyCredentials({ ...CREDENTIALS_A, ...changes }, { currency });

  it('checks the token and the location at the environment the application ID belongs to, and learns the currency', async () => {
    const world = createWorld();
    expect(await verify({}, 'USD', world)).toEqual({ currency: 'USD' });
    expect(last(world)).toMatchObject({ method: 'GET', path: '/v2/locations', host: SANDBOX });
    expect(last(world).headers).toMatchObject({ authorization: `Bearer ${TOKEN_A}`, 'square-version': '2026-12-16' });
    expect(await verify({ applicationId: 'sq0idp-b', accessToken: TOKEN_B, locationId: 'LEURO' }, 'EUR', world)).toEqual({ currency: 'EUR' });
    expect(last(world).host).toBe(LIVE);
  });

  it('says what is wrong in words the person can act on', async () => {
    await expect(verify({ applicationId: 'my-app' })).rejects.toThrow('must start with sq0idp-');
    await expect(verify({ accessToken: 'sandbox-sq0idb-gym-a' })).rejects.toThrow('That is an application ID');
    await expect(verify({ accessToken: 'has a space' })).rejects.toThrow('must not contain spaces');
    await expect(verify({ accessToken: 'unknown' })).rejects.toThrow('from the Sandbox tab');
    // A live token with a sandbox application goes to the sandbox, which does not know it.
    await expect(verify({ accessToken: TOKEN_B })).rejects.toThrow('did not accept this access token');
    await expect(verify({ locationId: 'LOTHER' })).rejects.toThrow('It has: Main (LMAIN).');
    await expect(verify({}, 'CAD')).rejects.toThrow('takes payments in USD, but your gym’s prices are in CAD');
  });

  it('refuses a location that is closed or cannot take cards', async () => {
    const world = createWorld();
    world.fake.addAccount('t', [{ id: 'LCLOSED', status: 'INACTIVE' }, { id: 'LNOCARDS', capabilities: [] }]);
    await expect(verify({ accessToken: 't', locationId: 'LCLOSED' }, 'USD', world)).rejects.toThrow('not active');
    await expect(verify({ accessToken: 't', locationId: 'LNOCARDS' }, 'USD', world)).rejects.toThrow('cannot take card payments yet');
  });

  it('does not blame the token when Square is in trouble, and never repeats it', async () => {
    const world = createWorld();
    world.fake.respondNext(503, {});
    const err = await verify({}, 'USD', world).catch((e: Error) => e);
    expect((err as Error).message).toBe('Could not check these details with Square right now. Try again in a moment.');
    world.fake.refuseNext(403, 'INSUFFICIENT_SCOPES', 'AUTHENTICATION_ERROR');
    await expect(verify({}, 'USD', world)).rejects.toThrow('not allowed to read locations');
  });

  it('reads the credentials again for every call, and says so when there are none', async () => {
    const world = createWorld();
    world.credentials.delete('org-a');
    await expect(world.provider.createCustomer(ORG_A, PERSON)).rejects.toThrow(NOT_CONNECTED_MESSAGE);
    await expect(world.provider.charge(ORG_A, { ...(await withCard()).input() })).rejects.toThrow(NOT_CONNECTED_MESSAGE);
    expect(world.fake.requests).toHaveLength(0);
  });
});

describe('capabilities', () => {
  it('says what Square cannot do here', async () => {
    const { provider, fake } = createWorld();
    expect(await provider.capabilities(ORG_A)).toEqual({
      methods: ['card'],
      offSessionCharges: true,
      inPerson: [],
      surcharge: false,
      partialRefunds: true,
      savesMethodAtCheckout: false,
      disputes: false,
      payoutReporting: false,
      currencies: ['USD'],
      testMode: true,
    });
    expect(await provider.capabilities(ORG_B)).toMatchObject({ currencies: ['EUR'], testMode: false });
    expect(await provider.capabilities({ orgId: 'org-none', account: {} })).toMatchObject({ currencies: [], testMode: false });
    expect(fake.requests).toHaveLength(0);
  });

  it('answers even when the stored credentials cannot be read', async () => {
    const provider = new SquarePaymentProvider({ credentials: () => Promise.reject(new Error('cannot be decrypted')) });
    expect((await provider.capabilities(ORG_A)).currencies).toEqual([]);
  });
});

describe('storing a card', () => {
  it('creates one customer for identical requests and another when the details change', async () => {
    const world = createWorld();
    const first = await world.provider.createCustomer(ORG_A, PERSON);
    expect(last(world).body).toMatchObject({ given_name: 'Mem', family_name: 'Ber', email_address: 'member@example.com', reference_id: PERSON.personId });
    expect(await world.provider.createCustomer(ORG_A, PERSON)).toEqual(first);
    expect(await world.provider.createCustomer(ORG_A, { ...PERSON, email: 'new@example.com' })).not.toEqual(first);
  });

  it('gives the client what the form needs, and never the access token', async () => {
    const world = createWorld();
    const contact = { email: 'member@example.com', givenName: 'Mem', familyName: 'Ber' };
    const setup = await world.provider.beginMethodSetup(ORG_A, { providerCustomerId: 'c' }, 'card', { contact });
    expect(setup).toEqual({ provider: 'square', data: { applicationId: 'sandbox-sq0idb-gym-a', locationId: 'LMAIN', ...contact } });
    await expect(world.provider.beginMethodSetup(ORG_A, { providerCustomerId: 'c' }, 'bank_debit')).rejects.toBeInstanceOf(UnsupportedCapabilityError);
  });

  it('stores the card for the customer, and returns the same card when the answer was lost', async () => {
    const world = createWorld();
    const customer = await world.provider.createCustomer(ORG_A, PERSON);
    world.fake.loseNextAnswer();
    await expect(world.provider.completeMethodSetup(ORG_A, customer, TOKENS.good)).rejects.toThrow('The connection to Square failed');
    const saved = await world.provider.completeMethodSetup(ORG_A, customer, TOKENS.good);
    expect(saved).toMatchObject({ status: 'saved', method: { kind: 'card', brand: 'Visa', last4: '1111', expMonth: 11, expYear: 2034 } });
    expect(await world.provider.listMethods(ORG_A, customer)).toHaveLength(1);
    expect(last(world).query).toEqual({ customer_id: customer.providerCustomerId });
  });

  it('tells a refused card from an outage', async () => {
    const world = createWorld();
    const customer = await world.provider.createCustomer(ORG_A, PERSON);
    const complete = (token: string) => world.provider.completeMethodSetup(ORG_A, customer, token);
    expect(await complete(TOKENS.refused)).toEqual({ status: 'failed', reason: 'card_declined' });
    expect(await complete('cnon:made-up')).toEqual({ status: 'failed', reason: 'invalid_method' });
    world.fake.refuseNext(401, 'UNAUTHORIZED', 'AUTHENTICATION_ERROR');
    await expect(complete(TOKENS.good)).rejects.toThrow('UNAUTHORIZED');
    world.fake.respondNext(500, {});
    await expect(complete(TOKENS.good)).rejects.toThrow('HTTP 500');
  });

  it('lists every page, and only cards that still work', async () => {
    const { fake, provider, customer, cardId } = await withCard();
    fake.maxPageSize = 1;
    await provider.completeMethodSetup(ORG_A, customer, `${TOKENS.good}:2`);
    await provider.completeMethodSetup(ORG_A, customer, `${TOKENS.good}:3`);
    expect(await provider.listMethods(ORG_A, customer)).toHaveLength(3);
    await provider.detachMethod(ORG_A, cardId);
    expect((await provider.listMethods(ORG_A, customer)).map((m) => m.providerMethodId)).not.toContain(cardId);
  });

  it('removes a card once: gone or already disabled is fine, an outage is not', async () => {
    const { fake, provider, cardId } = await withCard();
    await provider.detachMethod(ORG_A, cardId);
    await provider.detachMethod(ORG_A, cardId);
    await provider.detachMethod(ORG_A, 'ccof:unknown');
    fake.respondNext(500, {});
    await expect(provider.detachMethod(ORG_A, cardId)).rejects.toThrow('HTTP 500');
    const other = await withCard();
    other.fake.refuseNext(400, 'BAD_REQUEST');
    await expect(other.provider.detachMethod(ORG_A, other.cardId)).rejects.toThrow('BAD_REQUEST');
  });

  it('says that the access token is refused, and does not take the answer of something in between for that', async () => {
    const { fake, provider, customer, cardId } = await withCard();
    for (const call of [() => provider.detachMethod(ORG_A, cardId), () => provider.listMethods(ORG_A, customer)]) {
      fake.refuseNext(401, 'ACCESS_TOKEN_REVOKED', 'AUTHENTICATION_ERROR');
      await expect(call()).rejects.toBeInstanceOf(ProviderAccessError);
      fake.refuseNext(403, 'INSUFFICIENT_SCOPES', 'AUTHENTICATION_ERROR');
      await expect(call()).rejects.toBeInstanceOf(ProviderAccessError);
      fake.respondNext(403, {});
      await expect(call()).rejects.not.toBeInstanceOf(ProviderAccessError);
    }
    await expect(provider.detachMethod({ orgId: 'org-unknown', account: {} }, cardId)).rejects.toBeInstanceOf(ProviderAccessError);
  });
});

describe('charging', () => {
  it('charges the stored card in full at the gym’s location, with our payment id as the reference', async () => {
    const world = await withCard();
    expect(await world.charge({ description: 'Monthly' })).toEqual({ status: 'succeeded', providerPaymentId: expect.any(String), amount: usd(4900) });
    expect(last(world).path).toBe('/v2/payments');
    expect(last(world).body).toEqual({
      idempotency_key: 'inv_1_a1',
      source_id: world.cardId,
      customer_id: world.customer.providerCustomerId,
      location_id: 'LMAIN',
      amount_money: usd(4900),
      autocomplete: true,
      customer_details: { customer_initiated: false, seller_keyed_in: false },
      reference_id: PAYMENT_ID,
      note: 'Monthly',
    });
  });

  it('says when the person is there, and keeps to Square’s limits', async () => {
    const world = await withCard();
    const longKey = `inv_${PAYMENT_ID}_a${'1'.repeat(20)}`;
    await world.charge({ offSession: false, description: 'x'.repeat(600), idempotencyKey: longKey });
    const { body } = last(world);
    expect(body.customer_details.customer_initiated).toBe(true);
    expect(body.note).toHaveLength(500);
    expect(body.idempotency_key).toHaveLength(43);
    await world.charge({ offSession: false, description: 'x'.repeat(600), idempotencyKey: longKey });
    expect(world.fake.paymentsOf(TOKEN_A)).toHaveLength(1);
  });

  it.each<[FakeOutcome, object]>([
    [{ kind: 'decline', code: 'INSUFFICIENT_FUNDS' }, { reason: 'insufficient_funds', retryable: true }],
    [{ kind: 'decline', code: 'CARD_EXPIRED' }, { reason: 'expired_method', retryable: false }],
    [{ kind: 'decline', code: 'CARD_DECLINED_VERIFICATION_REQUIRED' }, { reason: 'authentication_required', retryable: false }],
  ])('a decline is an outcome, not an error: %o', async (outcome, expected) => {
    const world = await withCard({}, outcome);
    const result = await world.charge();
    expect(result).toEqual({ status: 'failed', providerPaymentId: world.fake.paymentsOf(TOKEN_A)[0]!.id, ...expected });
  });

  it('leaves a payment Square is still working on open', async () => {
    const world = await withCard({}, { kind: 'pending' });
    expect(await world.charge()).toMatchObject({ status: 'pending', amount: usd(4900) });
  });

  it('fails for good when the card is gone, the amount is refused or the currency is not the location’s', async () => {
    const world = await withCard();
    const before = world.fake.requests.length;
    expect(await world.charge({ amount: { amount: 100, currency: 'CAD' } })).toEqual({
      status: 'failed',
      reason: 'amount_refused',
      retryable: false,
      message: 'This Square location only takes payments in USD',
    });
    expect(world.fake.requests.slice(before).filter((r) => r.method === 'POST')).toEqual([]);
    world.fake.refuseNext(400, 'AMOUNT_TOO_LOW');
    expect(await world.charge()).toEqual({ status: 'failed', reason: 'unknown', retryable: false });
    await world.provider.detachMethod(ORG_A, world.cardId);
    expect(await world.charge()).toEqual({ status: 'failed', reason: 'invalid_method', retryable: false });
  });

  it('asks Square about a charge made at a location with another currency, before the gym moved to this one', async () => {
    const world = await withCard({}, undefined, [{ id: 'LMAIN' }, { id: 'LCANADA', currency: 'CAD' }]);
    const made = await world.charge();
    world.credentials.set('org-a', { ...world.credentials.get('org-a')!, locationId: 'LCANADA', currency: 'CAD' });
    expect(await world.charge()).toEqual(made);
    expect(await world.charge({ metadata: { paymentId: 'another' } })).toMatchObject({ status: 'failed', reason: 'amount_refused' });
    world.fake.refuseNext(500, 'INTERNAL_SERVER_ERROR', 'API_ERROR');
    await expect(world.charge()).rejects.toThrow('INTERNAL_SERVER_ERROR');
  });

  it.each([
    ['a revoked token', 401, 'UNAUTHORIZED', 'AUTHENTICATION_ERROR'],
    ['a rate limit', 429, 'RATE_LIMITED', 'RATE_LIMIT_ERROR'],
    ['trouble at Square', 500, 'INTERNAL_SERVER_ERROR', 'API_ERROR'],
    ['a request it does not understand', 400, 'BAD_REQUEST', 'INVALID_REQUEST_ERROR'],
  ])('throws for %s, which is no answer about the payment', async (_, status, code, category) => {
    const world = await withCard();
    world.fake.refuseNext(status, code, category);
    await expect(world.charge()).rejects.toThrow(code);
    expect(await world.charge()).toMatchObject({ status: 'succeeded' });
  });

  it('charges once when the answer is lost, whether the adapter or the caller asks again', async () => {
    const retrying = await withCard({ maxNetworkRetries: 1 });
    retrying.fake.loseNextAnswer();
    expect(await retrying.charge()).toMatchObject({ status: 'succeeded' });
    expect(retrying.fake.paymentsOf(TOKEN_A)).toHaveLength(1);

    const world = await withCard();
    world.fake.loseNextAnswer();
    await expect(world.charge()).rejects.toThrow('The connection to Square failed');
    expect(await world.charge()).toMatchObject({ status: 'succeeded', providerPaymentId: world.fake.paymentsOf(TOKEN_A)[0]!.id });
    expect(world.fake.paymentsOf(TOKEN_A)).toHaveLength(1);
  });

  it('does not charge again when Square has forgotten the key of an old request', async () => {
    const world = await withCard();
    const first = await world.charge();
    world.fake.forgetKeys();
    const firstSentAt = new Date(Date.now() - 2 * 86_400_000);
    expect(await world.charge({ firstSentAt })).toEqual(first);
    expect(world.fake.paymentsOf(TOKEN_A)).toHaveLength(1);
    expect(await world.charge({ firstSentAt, metadata: { paymentId: 'never-arrived' } })).toMatchObject({ status: 'succeeded' });
    expect(world.fake.paymentsOf(TOKEN_A)).toHaveLength(2);
  });

  it('finds the earlier payment by reference when the repeat is not word for word the same', async () => {
    const world = await withCard();
    world.fake.maxPageSize = 1;
    world.fake.loseNextAnswer();
    await expect(world.charge({ offSession: false })).rejects.toThrow();
    const original = world.fake.paymentsOf(TOKEN_A)[0]!.id;
    // Later payments of the same amount are listed first.
    await world.charge({ idempotencyKey: 'inv_2_a1', metadata: { paymentId: 'another' } });
    expect(await world.charge({ offSession: true })).toEqual({ status: 'succeeded', providerPaymentId: original, amount: usd(4900) });
    // Without a match it stays unknown, rather than being called failed.
    await expect(world.charge({ metadata: { paymentId: 'never-seen' } })).rejects.toThrow('IDEMPOTENCY_KEY_REUSED');
  });

  it('gives up on an answer that takes too long, and on one that makes no sense', async () => {
    const never: typeof fetch = (_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error)));
    const input = (await withCard()).input();
    await expect(createWorld({ fetch: never, timeoutMs: 20 }).provider.charge(ORG_A, input)).rejects.toThrow('did not answer within 20 ms');
    const answering = (body: string, status = 200) => createWorld({ fetch: async () => new Response(body, { status }) }).provider.charge(ORG_A, input);
    await expect(answering('<html>')).rejects.toThrow('not JSON');
    await expect(answering('<html>', 502)).rejects.toThrow('HTTP 502');
    await expect(answering('{}')).rejects.toThrow('did not return the payment');
    await expect(answering('{"payment":{"id":"p","status":"NEW"}}')).rejects.toThrow('unexpected state');
  });

  it('refuses amounts that are not money before asking Square', async () => {
    const world = await withCard();
    const before = world.fake.requests.length;
    await expect(world.charge({ amount: usd(10.5) })).rejects.toThrow();
    await expect(world.charge({ idempotencyKey: '' })).rejects.toThrow('idempotency key');
    expect(world.fake.requests).toHaveLength(before);
  });
});

describe('refunding', () => {
  it('refunds a part, then what is left, and repeats neither', async () => {
    const { provider, fake, paymentId } = await withPayment(5000);
    const part = { idempotencyKey: 'refund_1', providerPaymentId: paymentId, amount: usd(2000), reason: 'r'.repeat(200) };
    const first = await provider.refund(ORG_A, part);
    expect(first).toMatchObject({ status: 'succeeded', amount: usd(2000) });
    expect(await provider.refund(ORG_A, part)).toEqual(first);
    const rest = { idempotencyKey: 'refund_2', providerPaymentId: paymentId };
    expect(await provider.refund(ORG_A, rest)).toMatchObject({ status: 'succeeded', amount: usd(3000) });
    expect(fake.payment(TOKEN_A, paymentId).refunded_money.amount).toBe(5000);
    expect(await provider.refund(ORG_A, { idempotencyKey: 'refund_3', providerPaymentId: paymentId })).toEqual({
      status: 'failed',
      message: 'The amount is more than what is left of the payment',
    });
  });

  it('returns the first answer when a full refund is repeated', async () => {
    const { provider, paymentId } = await withPayment();
    const full = { idempotencyKey: 'refund_1', providerPaymentId: paymentId };
    const first = await provider.refund(ORG_A, full);
    expect(await provider.refund(ORG_A, full)).toEqual(first);
  });

  it.each([
    ['PENDING', { status: 'pending', providerRefundId: expect.any(String), amount: usd(4900) }],
    ['REJECTED', { status: 'failed', message: 'Square rejected the refund' }],
    ['FAILED', { status: 'failed', message: 'Square could not complete the refund' }],
  ] as const)('passes on that a refund is %s', async (status, expected) => {
    const { provider, fake, paymentId } = await withPayment();
    fake.refundStatus = status;
    expect(await provider.refund(ORG_A, { idempotencyKey: 'refund_1', providerPaymentId: paymentId, amount: usd(4900) })).toEqual(expected);
  });

  it('tells a refusal from an outage', async () => {
    const { provider, fake, paymentId } = await withPayment();
    const refund = (providerPaymentId = paymentId) => provider.refund(ORG_A, { idempotencyKey: 'refund_1', providerPaymentId, amount: usd(100) });
    expect(await refund('unknown')).toEqual({ status: 'failed', message: 'Unknown payment' });
    fake.refuseNext(400, 'PAYMENT_NOT_REFUNDABLE_DUE_TO_DISPUTE', 'REFUND_ERROR');
    expect(await refund()).toEqual({ status: 'failed', message: 'The payment is disputed, so it cannot be refunded' });
    fake.refuseNext(400, 'BAD_REQUEST');
    expect(await refund()).toEqual({ status: 'failed', message: 'Square refused the refund' });
    fake.refuseNext(400, 'IDEMPOTENCY_KEY_REUSED');
    await expect(refund()).rejects.toThrow('IDEMPOTENCY_KEY_REUSED');
    fake.failNext();
    await expect(refund()).rejects.toThrow('The connection to Square failed');
  });
});

it('opens Square’s payment page for a one-off payment, but cannot store the card from it', async () => {
  const world = createWorld();
  const customer: ProviderCustomerRef = { providerCustomerId: 'c' };
  const input = { idempotencyKey: 'checkout-1', amount: usd(1500), customer, successUrl: 'https://gym.example/ok', cancelUrl: 'https://gym.example/no' };
  const session = await world.provider.createCheckout(ORG_A, { ...input, saveMethod: false });
  expect(session.url).toMatch(/^https:\/\//);
  expect(last(world).body).toMatchObject({ quick_pay: { price_money: usd(1500), location_id: 'LMAIN' }, checkout_options: { redirect_url: 'https://gym.example/ok' } });
  await expect(world.provider.createCheckout(ORG_A, { ...input, saveMethod: true })).rejects.toBeInstanceOf(UnsupportedCapabilityError);
});
