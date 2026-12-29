import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { ProviderAccessError, UnsupportedCapabilityError, type ChargeInput, type ProviderCustomerRef } from '@openjim/provider-kit';
import { NOT_CONNECTED_MESSAGE, StripePaymentProvider, stripeMode, type StripeCredentials } from './index.js';
import type { FakeDecline, FakeOutcome } from './testing/fakeStripe.js';
import { createWorld, KEY_A, KEY_B, ORG_A, ORG_B, type TestWorld } from './testing/setup.js';

const FORM = 'application/x-www-form-urlencoded';

async function withCustomer(options: { maxNetworkRetries?: number } = {}) {
  const world = createWorld(options);
  const customer = await world.provider.createCustomer(ORG_A, { personId: 'person-1', email: 'member@example.com', givenName: 'Mem', familyName: 'Ber' });
  return { ...world, customer };
}

function chargeInput(customer: ProviderCustomerRef, providerMethodId: string, overrides: Partial<ChargeInput> = {}): ChargeInput {
  return { idempotencyKey: 'invoice-1-attempt-1', customer, providerMethodId, amount: { amount: 4900, currency: 'USD' }, offSession: true, ...overrides };
}

async function chargeWith(outcome: FakeOutcome, overrides: Partial<ChargeInput> = {}) {
  const world = await withCustomer();
  const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId, { outcome });
  const result = await world.provider.charge(ORG_A, chargeInput(world.customer, methodId, overrides));
  return { ...world, methodId, result };
}

const last = (world: TestWorld) => world.fake.requests.at(-1)!;

describe('identity and credential fields', () => {
  it('describes itself and the two secrets a gym enters', () => {
    const { provider } = createWorld();
    expect(provider.id).toBe('stripe');
    expect(provider.displayName).toBe('Stripe');
    expect(provider.credentialFields.map((f) => [f.key, f.label, f.secret])).toEqual([
      ['secretKey', 'Secret key', true],
      ['webhookSecret', 'Webhook signing secret', true],
    ]);
    const [secretKey, webhookSecret] = provider.credentialFields;
    for (const word of ['restricted', 'Write', 'Customers', 'Checkout Sessions', 'PaymentIntents', 'Refunds', 'PaymentMethods']) {
      expect(secretKey!.help).toContain(word);
    }
    expect(webhookSecret!.help).toBe('Starts with whsec_. Shown when you add the webhook endpoint in Stripe.');
  });

  it('reads the mode from the key prefix only', () => {
    expect(stripeMode('sk_test_abc')).toBe('test');
    expect(stripeMode('rk_test_abc')).toBe('test');
    expect(stripeMode('sk_live_abc')).toBe('live');
    expect(stripeMode(' rk_live_abc ')).toBe('live');
    expect(stripeMode('sk_abc')).toBeUndefined();
    expect(stripeMode('pk_test_abc')).toBeUndefined();
  });
});

describe('verifyCredentials', () => {
  const good = { secretKey: KEY_A, webhookSecret: 'whsec_abc' };

  it.each([
    [{ ...good, secretKey: '' }, /Enter your Stripe secret key/],
    [{ ...good, secretKey: 'pk_test_123' }, /publishable key/],
    [{ ...good, secretKey: 'whsec_123' }, /webhook signing secret, not a secret key/],
    [{ ...good, secretKey: 'hello' }, /must start with sk_ or rk_/],
    [{ ...good, webhookSecret: '' }, /Enter the webhook signing secret/],
    [{ ...good, webhookSecret: 'we_123' }, /must start with whsec_/],
  ])('rejects malformed values without calling Stripe: %o', async (credentials, message) => {
    const { fake, provider } = createWorld();
    await expect(provider.verifyCredentials(credentials)).rejects.toThrow(message);
    expect(fake.requests).toHaveLength(0);
  });

  it('proves the key with one read of the customer list', async () => {
    const { fake, provider } = createWorld();
    await expect(provider.verifyCredentials({ secretKey: ` ${KEY_A} `, webhookSecret: 'whsec_abc' })).resolves.toBeUndefined();
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({ method: 'GET', path: '/v1/customers', query: { limit: '1' }, apiKey: KEY_A });
  });

  it('accepts a restricted key', async () => {
    const { provider } = createWorld();
    await expect(provider.verifyCredentials({ secretKey: KEY_B, webhookSecret: 'whsec_abc' })).resolves.toBeUndefined();
  });

  it('explains a key Stripe does not accept, without repeating the key or Stripe’s message', async () => {
    const { provider } = createWorld();
    const secretKey = 'sk_test_revoked_999999';
    const error = await provider.verifyCredentials({ secretKey, webhookSecret: 'whsec_abc' }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/did not accept this secret key/);
    expect((error as Error).message).not.toContain('sk_test');
    expect((error as Error).message).not.toContain('Invalid API Key');
  });

  it('explains a restricted key that lacks a permission', async () => {
    const { fake, provider } = createWorld();
    fake.keysWithoutCustomerAccess.add(KEY_B);
    await expect(provider.verifyCredentials({ secretKey: KEY_B, webhookSecret: 'whsec_abc' })).rejects.toThrow(/not allowed to read customers/);
  });

  it('says so when Stripe cannot be reached or is failing', async () => {
    const { fake, provider } = createWorld();
    fake.failNext(new TypeError('fetch failed'));
    await expect(provider.verifyCredentials(good)).rejects.toThrow(/Could not reach Stripe/);
    fake.respondNext(500, { error: { type: 'api_error', message: 'boom' } });
    await expect(provider.verifyCredentials(good)).rejects.toThrow(/could not check this key right now/);
  });
});

describe('per-organization credentials', () => {
  it('uses each organization’s own key and never another’s', async () => {
    const { fake, provider } = createWorld();
    await provider.createCustomer(ORG_A, { personId: 'p' });
    await provider.createCustomer(ORG_B, { personId: 'p' });
    await provider.createCustomer(ORG_A, { personId: 'q' });
    expect(fake.requests.map((r) => r.headers.authorization)).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_B}`, `Bearer ${KEY_A}`]);
  });

  it('fails clearly when the organization has not connected Stripe', async () => {
    const { fake, provider, credentials } = createWorld();
    const stranger = { orgId: 'org-none', account: {} };
    const customer = { providerCustomerId: 'cus_x' };
    const calls = [
      () => provider.createCustomer(stranger, { personId: 'p' }),
      () => provider.beginMethodSetup(stranger, customer, 'card', { returnUrl: 'https://gym.example/' }),
      () => provider.listMethods(stranger, customer),
      () => provider.detachMethod(stranger, 'pm_x'),
      () => provider.charge(stranger, chargeInput(customer, 'pm_x')),
      () => provider.refund(stranger, { idempotencyKey: 'r', providerPaymentId: 'pi_x' }),
      () => provider.createCheckout(stranger, { idempotencyKey: 'c', amount: { amount: 1, currency: 'USD' }, saveMethod: false, successUrl: 'https://s', cancelUrl: 'https://c' }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(NOT_CONNECTED_MESSAGE);
    credentials.set('org-empty', { secretKey: '', webhookSecret: '' });
    await expect(provider.createCustomer({ orgId: 'org-empty', account: {} }, { personId: 'p' })).rejects.toThrow('Stripe is not connected for this organization');
    expect(fake.requests).toHaveLength(0);
  });

  it('keeps one client per key, shared by organizations with the same key and replaced when a key is rotated', async () => {
    const { provider, credentials } = createWorld();
    const clients = (provider as unknown as { clients: Map<string, Stripe> }).clients;
    await provider.createCustomer(ORG_A, { personId: 'p1' });
    await provider.createCustomer(ORG_A, { personId: 'p2' });
    expect([...clients.keys()]).toEqual([KEY_A]);
    const first = clients.get(KEY_A);

    credentials.set('org-twin', { secretKey: KEY_A, webhookSecret: 'whsec_twin' });
    await provider.createCustomer({ orgId: 'org-twin', account: {} }, { personId: 'p3' });
    expect(clients.size).toBe(1);
    expect(clients.get(KEY_A)).toBe(first);

    await provider.createCustomer(ORG_B, { personId: 'p4' });
    expect([...clients.keys()]).toEqual([KEY_A, KEY_B]);
  });

  it('picks up a rotated key on the next call', async () => {
    const { fake, provider, credentials } = createWorld();
    await provider.createCustomer(ORG_A, { personId: 'p1' });
    const rotated = 'sk_test_orgA_rotated';
    fake.addAccount(rotated);
    credentials.set('org-a', { secretKey: rotated, webhookSecret: 'whsec_new' });
    await provider.createCustomer(ORG_A, { personId: 'p2' });
    expect(fake.requests.map((r) => r.apiKey)).toEqual([KEY_A, rotated]);
  });
});

describe('capabilities', () => {
  it('reports what this version supports', async () => {
    const { provider, fake } = createWorld();
    const caps = await provider.capabilities(ORG_A);
    expect(caps).toMatchObject({
      methods: ['card', 'bank_debit'],
      offSessionCharges: true,
      inPerson: ['reader'],
      surcharge: false,
      partialRefunds: true,
      disputes: false,
      payoutReporting: false,
    });
    expect(caps.testMode).toBe(true);
    expect(caps.currencies).toEqual(expect.arrayContaining(['USD', 'EUR', 'GBP', 'CAD', 'AUD']));
    expect(new Set(caps.currencies).size).toBe(caps.currencies.length);
    expect(provider).not.toHaveProperty('submitDisputeEvidence');
    expect(provider).not.toHaveProperty('listPayouts');
    expect(fake.requests).toHaveLength(0);
  });
});

it('is in test mode only with test keys, and can always say what it supports', async () => {
  const testMode = async (credentials: () => Promise<StripeCredentials | undefined>) =>
    (await new StripePaymentProvider({ credentials }).capabilities(ORG_A)).testMode;
  expect(await testMode(async () => ({ secretKey: 'rk_live_x', webhookSecret: 'whsec_x' }))).toBe(false);
  expect(await testMode(async () => undefined)).toBe(false);
  expect(await testMode(() => Promise.reject(new Error('cannot be decrypted')))).toBe(false);
});

describe('createCustomer', () => {
  it('creates a customer carrying the OpenJim references', async () => {
    const world = createWorld();
    const ref = await world.provider.createCustomer(ORG_A, { personId: 'person-1', email: 'member@example.com', givenName: 'Mem', familyName: 'Ber' });
    expect(ref).toEqual({ providerCustomerId: 'cus_fake_1' });
    expect(world.fake.requests).toHaveLength(1);
    const request = last(world);
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/v1/customers');
    expect(request.headers.authorization).toBe(`Bearer ${KEY_A}`);
    expect(request.headers['content-type']).toBe(FORM);
    expect(request.form).toEqual({
      email: 'member@example.com',
      name: 'Mem Ber',
      'metadata[openjim_person_id]': 'person-1',
      'metadata[openjim_org_id]': 'org-a',
    });
  });

  it('omits email and name when not given', async () => {
    const world = createWorld();
    await world.provider.createCustomer(ORG_A, { personId: 'person-1' });
    expect(last(world).form).toEqual({ 'metadata[openjim_person_id]': 'person-1', 'metadata[openjim_org_id]': 'org-a' });
  });

  it('sends a stable idempotency key, so a retried request returns the same customer', async () => {
    const world = createWorld();
    const input = { personId: 'person-1', email: 'member@example.com' };
    const first = await world.provider.createCustomer(ORG_A, input);
    const second = await world.provider.createCustomer(ORG_A, { ...input });
    expect(second).toEqual(first);
    const [a, b] = world.fake.requests;
    expect(a!.idempotencyKey).toMatch(/^openjim-customer-[0-9a-f]{64}$/);
    expect(b!.idempotencyKey).toBe(a!.idempotencyKey);
  });

  it('uses a different key for another person, organization or changed details', async () => {
    const world = createWorld();
    await world.provider.createCustomer(ORG_A, { personId: 'person-1', email: 'a@example.com' });
    await world.provider.createCustomer(ORG_A, { personId: 'person-2', email: 'a@example.com' });
    await world.provider.createCustomer(ORG_B, { personId: 'person-1', email: 'a@example.com' });
    await world.provider.createCustomer(ORG_A, { personId: 'person-1', email: 'b@example.com' });
    expect(new Set(world.fake.requests.map((r) => r.idempotencyKey)).size).toBe(4);
  });
});

describe('beginMethodSetup', () => {
  it('opens a setup-mode Checkout Session limited to cards', async () => {
    const world = await withCustomer();
    const payload = await world.provider.beginMethodSetup(ORG_A, world.customer, 'card', { returnUrl: 'https://gym.example/account/billing' });
    expect(payload).toEqual({ provider: 'stripe', data: { url: 'https://checkout.stripe.com/c/pay/cs_test_fake_2', sessionId: 'cs_test_fake_2' } });
    const request = last(world);
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/v1/checkout/sessions');
    expect(request.headers.authorization).toBe(`Bearer ${KEY_A}`);
    expect(request.form).toEqual({
      mode: 'setup',
      customer: world.customer.providerCustomerId,
      'allowed_payment_method_types[0]': 'card',
      success_url: 'https://gym.example/account/billing?setup=done',
      cancel_url: 'https://gym.example/account/billing?setup=canceled',
      'metadata[openjim_org_id]': 'org-a',
      'metadata[openjim_method_kind]': 'card',
      'setup_intent_data[metadata][openjim_org_id]': 'org-a',
      'setup_intent_data[metadata][openjim_method_kind]': 'card',
    });
  });

  it('offers the bank-debit types for bank_debit and no card', async () => {
    const world = await withCustomer();
    await world.provider.beginMethodSetup(ORG_A, world.customer, 'bank_debit', { returnUrl: 'https://gym.example/' });
    const types = Object.entries(last(world).form)
      .filter(([name]) => name.startsWith('allowed_payment_method_types['))
      .map(([, value]) => value);
    expect(types).toEqual(['us_bank_account', 'sepa_debit', 'bacs_debit', 'au_becs_debit']);
    expect(last(world).form).not.toHaveProperty('currency');
    expect(Object.keys(last(world).form).some((name) => name.startsWith('payment_method_types'))).toBe(false);
  });

  it('keeps an existing query string and fragment on the return URL', async () => {
    const world = await withCustomer();
    await world.provider.beginMethodSetup(ORG_A, world.customer, 'card', { returnUrl: 'https://gym.example/billing?person=7&tab=cards#methods' });
    expect(last(world).form.success_url).toBe('https://gym.example/billing?person=7&tab=cards&setup=done#methods');
    expect(last(world).form.cancel_url).toBe('https://gym.example/billing?person=7&tab=cards&setup=canceled#methods');
  });

  it('accepts an app deep link as the return URL', async () => {
    const world = await withCustomer();
    await world.provider.beginMethodSetup(ORG_A, world.customer, 'card', { returnUrl: 'openjim://billing' });
    expect(last(world).form.success_url).toBe('openjim://billing?setup=done');
  });

  it('requires a usable return URL', async () => {
    const world = await withCustomer();
    const before = world.fake.requests.length;
    await expect(world.provider.beginMethodSetup(ORG_A, world.customer, 'card')).rejects.toThrow(/return URL is required/);
    await expect(world.provider.beginMethodSetup(ORG_A, world.customer, 'card', {})).rejects.toThrow(/return URL is required/);
    await expect(world.provider.beginMethodSetup(ORG_A, world.customer, 'card', { returnUrl: '/billing' })).rejects.toThrow(/absolute return URL/);
    expect(world.fake.requests).toHaveLength(before);
  });

  it('does not offer wallets as their own kind', async () => {
    const world = await withCustomer();
    const before = world.fake.requests.length;
    await expect(world.provider.beginMethodSetup(ORG_A, world.customer, 'wallet', { returnUrl: 'https://gym.example/' })).rejects.toBeInstanceOf(UnsupportedCapabilityError);
    expect(world.fake.requests).toHaveLength(before);
  });
});

describe('listMethods', () => {
  it('maps cards and bank debits and leaves out types OpenJim cannot charge', async () => {
    const world = await withCustomer();
    const id = world.customer.providerCustomerId;
    const visa = world.fake.attachMethod(KEY_A, id, { details: { brand: 'visa', display_brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2031 } });
    const amex = world.fake.attachMethod(KEY_A, id, { details: { brand: 'amex', display_brand: null, last4: '0005', exp_month: 1, exp_year: 2030 } });
    const cobadged = world.fake.attachMethod(KEY_A, id, { details: { brand: 'visa', display_brand: 'cartes_bancaires', last4: '1001', exp_month: 2, exp_year: 2032 } });
    const odd = world.fake.attachMethod(KEY_A, id, { details: { brand: 'futurecard', display_brand: 'futurecard', last4: '7777', exp_month: 3, exp_year: 2033 } });
    const ach = world.fake.attachMethod(KEY_A, id, { type: 'us_bank_account', details: { bank_name: 'STRIPE TEST BANK', last4: '6789' } });
    const achUnnamed = world.fake.attachMethod(KEY_A, id, { type: 'us_bank_account', details: { bank_name: null, last4: '1111' } });
    const sepa = world.fake.attachMethod(KEY_A, id, { type: 'sepa_debit', details: { last4: '3000', country: 'DE' } });
    const bacs = world.fake.attachMethod(KEY_A, id, { type: 'bacs_debit', details: { last4: '2345', sort_code: '108800' } });
    const becs = world.fake.attachMethod(KEY_A, id, { type: 'au_becs_debit', details: { last4: '3456', bsb_number: '000000' } });
    const acss = world.fake.attachMethod(KEY_A, id, { type: 'acss_debit', details: { bank_name: 'Maple Bank', last4: '6789' } });
    world.fake.attachMethod(KEY_A, id, { type: 'link', details: { email: 'member@example.com' } });
    world.fake.attachMethod(KEY_A, id, { type: 'paypal', details: {} });

    const methods = await world.provider.listMethods(ORG_A, world.customer);
    expect(methods).toEqual([
      { providerMethodId: visa, kind: 'card', brand: 'Visa', last4: '4242', expMonth: 4, expYear: 2031 },
      { providerMethodId: amex, kind: 'card', brand: 'American Express', last4: '0005', expMonth: 1, expYear: 2030 },
      { providerMethodId: cobadged, kind: 'card', brand: 'Cartes Bancaires', last4: '1001', expMonth: 2, expYear: 2032 },
      { providerMethodId: odd, kind: 'card', brand: 'Card', last4: '7777', expMonth: 3, expYear: 2033 },
      { providerMethodId: ach, kind: 'bank_debit', brand: 'STRIPE TEST BANK', last4: '6789' },
      { providerMethodId: achUnnamed, kind: 'bank_debit', brand: 'Bank account', last4: '1111' },
      { providerMethodId: sepa, kind: 'bank_debit', brand: 'SEPA Direct Debit', last4: '3000' },
      { providerMethodId: bacs, kind: 'bank_debit', brand: 'Bacs Direct Debit', last4: '2345' },
      { providerMethodId: becs, kind: 'bank_debit', brand: 'BECS Direct Debit', last4: '3456' },
      { providerMethodId: acss, kind: 'bank_debit', brand: 'Maple Bank', last4: '6789' },
    ]);
    const request = last(world);
    expect(request).toMatchObject({ method: 'GET', path: `/v1/customers/${id}/payment_methods`, query: { limit: '100' }, apiKey: KEY_A });
  });

  it('follows pagination to the end', async () => {
    const world = await withCustomer();
    const ids = Array.from({ length: 5 }, () => world.fake.attachMethod(KEY_A, world.customer.providerCustomerId));
    world.fake.maxPageSize = 2;
    const methods = await world.provider.listMethods(ORG_A, world.customer);
    expect(methods.map((m) => m.providerMethodId)).toEqual(ids);
    const pages = world.fake.requestsTo('GET', /payment_methods$/);
    expect(pages.map((r) => r.query.starting_after)).toEqual([undefined, ids[1], ids[3]]);
  });

  it('returns an empty list for a customer with nothing stored', async () => {
    const world = await withCustomer();
    expect(await world.provider.listMethods(ORG_A, world.customer)).toEqual([]);
  });
});

describe('detachMethod', () => {
  it('detaches the method', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    await world.provider.detachMethod(ORG_A, methodId);
    const request = last(world);
    expect(request).toMatchObject({ method: 'POST', path: `/v1/payment_methods/${methodId}/detach`, form: {}, apiKey: KEY_A });
    expect(await world.provider.listMethods(ORG_A, world.customer)).toEqual([]);
  });

  it('treats an already detached method as done', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    await world.provider.detachMethod(ORG_A, methodId);
    await expect(world.provider.detachMethod(ORG_A, methodId)).resolves.toBeUndefined();
    // Confirmed by looking the method up, not by reading the error text.
    expect(last(world)).toMatchObject({ method: 'GET', path: `/v1/payment_methods/${methodId}` });
  });

  it('treats a method Stripe does not know as done', async () => {
    const world = await withCustomer();
    await expect(world.provider.detachMethod(ORG_A, 'pm_gone')).resolves.toBeUndefined();
  });

  it.each([[401, 'authentication_error'], [403, 'permission_error']])('says that the key is refused, without quoting it (HTTP %i)', async (status, type) => {
    const world = await withCustomer();
    const refuse = () => world.fake.respondNext(status, { error: { type, message: 'Invalid API Key provided: sk_test_***' } });
    for (const call of [() => world.provider.detachMethod(ORG_A, 'pm_x'), () => world.provider.listMethods(ORG_A, world.customer)]) {
      refuse();
      const err = await call().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderAccessError);
      expect((err as Error).message).not.toContain('sk_test');
    }
    await expect(world.provider.detachMethod({ orgId: 'org-unknown', account: {} }, 'pm_x')).rejects.toBeInstanceOf(ProviderAccessError);
    world.fake.respondNext(400, { error: { type: 'invalid_request_error', message: 'Something else is wrong' } });
    await expect(world.provider.listMethods(ORG_A, world.customer)).rejects.not.toBeInstanceOf(ProviderAccessError);
  });

  it('still fails when Stripe refuses for another reason', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    world.fake.respondNext(400, { error: { type: 'invalid_request_error', message: 'Something else is wrong' } });
    await expect(world.provider.detachMethod(ORG_A, methodId)).rejects.toThrow('Something else is wrong');
  });

  it('does not hide an outage', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    world.fake.respondNext(500, { error: { type: 'api_error', message: 'boom' } });
    await expect(world.provider.detachMethod(ORG_A, methodId)).rejects.toBeInstanceOf(Stripe.errors.StripeAPIError);
    // Refused, and then the question whether it is still attached goes unanswered.
    world.fake.respondNext(400, { error: { type: 'invalid_request_error', message: 'Something else is wrong' } });
    world.fake.respondNext(500, { error: { type: 'api_error', message: 'boom' } });
    await expect(world.provider.detachMethod(ORG_A, methodId)).rejects.toBeInstanceOf(Stripe.errors.StripeAPIError);
  });
});

const TWO_DAYS_AGO = () => new Date(Date.now() - 2 * 86_400_000);

describe('charge', () => {
  it('does not charge again when Stripe has forgotten the key of an old request', async () => {
    const { fake, provider, customer, methodId, result } = await chargeWith({ kind: 'succeed' }, { metadata: { paymentId: 'p1' } });
    fake.maxPageSize = 1;
    await provider.charge(ORG_A, chargeInput(customer, methodId, { idempotencyKey: 'other', metadata: { paymentId: 'p2' } }));
    fake.forgetKeys();
    const old = (paymentId: string) => chargeInput(customer, methodId, { metadata: { paymentId }, firstSentAt: TWO_DAYS_AGO() });
    expect(await provider.charge(ORG_A, old('p1'))).toEqual(result);
    expect(fake.requestsTo('POST', '/v1/payment_intents')).toHaveLength(2);
    // One that never reached Stripe is made after all.
    expect(await provider.charge(ORG_A, old('p3'))).toMatchObject({ status: 'succeeded' });
    expect(fake.requestsTo('POST', '/v1/payment_intents')).toHaveLength(3);
    // Without its reference there is no telling, so nothing is charged.
    await expect(provider.charge(ORG_A, chargeInput(customer, methodId, { firstSentAt: TWO_DAYS_AGO() }))).rejects.toThrow('paymentId');
  });

  it('trusts the key of a recent request, without looking', async () => {
    const { fake } = await chargeWith({ kind: 'succeed' }, { metadata: { paymentId: 'p1' }, firstSentAt: new Date() });
    expect(fake.requestsTo('GET', '/v1/payment_intents')).toHaveLength(0);
  });

  it('creates and confirms a PaymentIntent in one call with everything passed through', async () => {
    const { fake, customer, methodId, result } = await chargeWith(
      { kind: 'succeed' },
      { description: 'Unlimited membership, March', metadata: { invoiceId: 'inv_42', orgId: 'org-a' } },
    );
    const request = fake.requests.at(-1)!;
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/v1/payment_intents');
    expect(request.headers.authorization).toBe(`Bearer ${KEY_A}`);
    expect(request.headers['content-type']).toBe(FORM);
    expect(request.idempotencyKey).toBe('invoice-1-attempt-1');
    expect(request.form).toEqual({
      amount: '4900',
      currency: 'usd',
      customer: customer.providerCustomerId,
      payment_method: methodId,
      confirm: 'true',
      off_session: 'true',
      'automatic_payment_methods[enabled]': 'true',
      'automatic_payment_methods[allow_redirects]': 'never',
      description: 'Unlimited membership, March',
      'metadata[invoiceId]': 'inv_42',
      'metadata[orgId]': 'org-a',
    });
    expect(request.form).not.toHaveProperty('return_url');
    expect(result).toEqual({ status: 'succeeded', providerPaymentId: 'pi_fake_3', amount: { amount: 4900, currency: 'USD' } });
    expect(fake.requestsTo('POST', '/v1/payment_intents')).toHaveLength(1);
  });

  it('sends off_session=false for a customer-present charge and omits what was not given', async () => {
    const { fake } = await chargeWith({ kind: 'succeed' }, { offSession: false });
    const form = fake.requests.at(-1)!.form;
    expect(form.off_session).toBe('false');
    expect(form).not.toHaveProperty('description');
    expect(Object.keys(form).some((name) => name.startsWith('metadata'))).toBe(false);
  });

  it('reports a bank debit that is still processing as pending', async () => {
    const { result } = await chargeWith({ kind: 'processing' });
    expect(result).toEqual({ status: 'pending', providerPaymentId: 'pi_fake_3', amount: { amount: 4900, currency: 'USD' } });
  });

  it('rejects money that is not integer minor units in an upper-case currency, before calling Stripe', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    const before = world.fake.requests.length;
    await expect(world.provider.charge(ORG_A, chargeInput(world.customer, methodId, { amount: { amount: 49.5, currency: 'USD' } }))).rejects.toBeInstanceOf(RangeError);
    await expect(world.provider.charge(ORG_A, chargeInput(world.customer, methodId, { amount: { amount: 4900, currency: 'usd' } }))).rejects.toBeInstanceOf(RangeError);
    expect(world.fake.requests).toHaveLength(before);
  });

  it('returns the same result and charges once when the same idempotency key is sent again', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    const input = chargeInput(world.customer, methodId);
    const first = await world.provider.charge(ORG_A, input);
    const second = await world.provider.charge(ORG_A, input);
    expect(second).toEqual(first);
    const sent = world.fake.requestsTo('POST', '/v1/payment_intents');
    expect(sent.map((r) => r.idempotencyKey)).toEqual(['invoice-1-attempt-1', 'invoice-1-attempt-1']);
    expect(world.fake.intent(KEY_A, 'pi_fake_4')).toBeUndefined();
  });

  it('shortens an idempotency key Stripe would reject as too long, deterministically', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    const long = 'k'.repeat(300);
    await world.provider.charge(ORG_A, chargeInput(world.customer, methodId, { idempotencyKey: long }));
    await world.provider.charge(ORG_A, chargeInput(world.customer, methodId, { idempotencyKey: long }));
    const keys = world.fake.requestsTo('POST', '/v1/payment_intents').map((r) => r.idempotencyKey);
    expect(keys[0]).toMatch(/^openjim-[0-9a-f]{64}$/);
    expect(keys[1]).toBe(keys[0]);
    await world.provider.charge(ORG_A, chargeInput(world.customer, methodId, { idempotencyKey: 'k'.repeat(255) }));
    expect(last(world).idempotencyKey).toBe('k'.repeat(255));
  });

  it('refuses to charge without an idempotency key', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    await expect(world.provider.charge(ORG_A, chargeInput(world.customer, methodId, { idempotencyKey: '' }))).rejects.toThrow(/idempotency key is required/);
    expect(world.fake.requestsTo('POST', '/v1/payment_intents')).toHaveLength(0);
  });

  describe('declines', () => {
    const cases: Array<[string, FakeDecline, { reason: string; retryable: boolean }]> = [
      ['insufficient funds', { code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.' }, { reason: 'insufficient_funds', retryable: true }],
      ['expired card (code)', { code: 'expired_card', message: 'Your card has expired.' }, { reason: 'expired_method', retryable: false }],
      ['expired card (decline code)', { code: 'card_declined', decline_code: 'expired_card' }, { reason: 'expired_method', retryable: false }],
      ['authentication required', { code: 'authentication_required', decline_code: 'authentication_required' }, { reason: 'authentication_required', retryable: false }],
      ['incorrect number', { code: 'incorrect_number' }, { reason: 'invalid_method', retryable: false }],
      ['invalid number', { code: 'invalid_number' }, { reason: 'invalid_method', retryable: false }],
      ['incorrect cvc', { code: 'incorrect_cvc' }, { reason: 'invalid_method', retryable: false }],
      ['invalid cvc', { code: 'invalid_cvc' }, { reason: 'invalid_method', retryable: false }],
      ['invalid expiry year', { code: 'invalid_expiry_year' }, { reason: 'invalid_method', retryable: false }],
      ['incorrect number reported by the issuer', { code: 'card_declined', decline_code: 'incorrect_number' }, { reason: 'invalid_method', retryable: false }],
      ['closed bank account', { code: 'account_closed' }, { reason: 'invalid_method', retryable: false }],
      ['generic decline', { code: 'card_declined', decline_code: 'generic_decline' }, { reason: 'card_declined', retryable: true }],
      ['decline with no decline code', { code: 'card_declined' }, { reason: 'card_declined', retryable: true }],
      ['do not honor', { code: 'card_declined', decline_code: 'do_not_honor' }, { reason: 'card_declined', retryable: true }],
      ['issuer unavailable', { code: 'card_declined', decline_code: 'issuer_not_available' }, { reason: 'card_declined', retryable: true }],
      ['try again later', { code: 'card_declined', decline_code: 'try_again_later' }, { reason: 'card_declined', retryable: true }],
      ['processing error', { code: 'processing_error' }, { reason: 'card_declined', retryable: true }],
      ['stolen card', { code: 'card_declined', decline_code: 'stolen_card' }, { reason: 'card_declined', retryable: false }],
      ['lost card', { code: 'card_declined', decline_code: 'lost_card' }, { reason: 'card_declined', retryable: false }],
      ['fraudulent', { code: 'card_declined', decline_code: 'fraudulent' }, { reason: 'card_declined', retryable: false }],
      ['a decline code this adapter has never seen', { code: 'card_declined', decline_code: 'brand_new_code' }, { reason: 'card_declined', retryable: false }],
      ['soft decline the issuer says not to retry', { code: 'card_declined', decline_code: 'do_not_honor', advice_code: 'do_not_try_again' }, { reason: 'card_declined', retryable: false }],
      ['unlisted decline the issuer says to retry', { code: 'card_declined', decline_code: 'brand_new_code', advice_code: 'try_again_later' }, { reason: 'card_declined', retryable: true }],
      ['insufficient funds the issuer says not to retry', { code: 'card_declined', decline_code: 'insufficient_funds', advice_code: 'do_not_try_again' }, { reason: 'insufficient_funds', retryable: false }],
      ['an error code this adapter has never seen', { code: 'something_new' }, { reason: 'unknown', retryable: false }],
    ];

    it.each(cases)('%s', async (_name, decline, expected) => {
      const { result, fake } = await chargeWith({ kind: 'decline', decline });
      expect(result).toEqual({
        status: 'failed',
        providerPaymentId: 'pi_fake_3',
        ...expected,
        message: decline.message ?? 'Your card was declined.',
      });
      // A declined intent is not confirmed again or canceled; one request only.
      expect(fake.requests.filter((r) => r.path.startsWith('/v1/payment_intents'))).toHaveLength(1);
    });

    it('reports a decline without an id when Stripe supplies no PaymentIntent', async () => {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
      world.fake.respondNext(402, { error: { type: 'card_error', code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.' } });
      const result = await world.provider.charge(ORG_A, chargeInput(world.customer, methodId));
      expect(result).toEqual({ status: 'failed', reason: 'insufficient_funds', retryable: true, message: 'Your card has insufficient funds.' });
      expect(result).not.toHaveProperty('providerPaymentId');
    });

    it('reports a stored method Stripe no longer has as an invalid method', async () => {
      const world = await withCustomer();
      const result = await world.provider.charge(ORG_A, chargeInput(world.customer, 'pm_deleted'));
      expect(result).toEqual({ status: 'failed', reason: 'invalid_method', retryable: false, message: 'This payment method is no longer available' });
    });

    it('maps a failed intent that comes back as an object rather than an error', async () => {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
      world.fake.respondNext(200, {
        id: 'pi_replayed',
        object: 'payment_intent',
        amount: 4900,
        currency: 'usd',
        status: 'requires_payment_method',
        last_payment_error: { type: 'card_error', code: 'expired_card', message: 'Your card has expired.' },
      });
      expect(await world.provider.charge(ORG_A, chargeInput(world.customer, methodId))).toEqual({
        status: 'failed',
        providerPaymentId: 'pi_replayed',
        reason: 'expired_method',
        retryable: false,
        message: 'Your card has expired.',
      });
    });
  });

  describe('authentication', () => {
    it('off-session: Stripe declines, and the result says authentication is required', async () => {
      const { result, fake } = await chargeWith({ kind: 'requires_action' }, { offSession: true });
      expect(result).toEqual({
        status: 'failed',
        providerPaymentId: 'pi_fake_3',
        reason: 'authentication_required',
        retryable: false,
        message: 'This payment requires authentication.',
      });
      expect(fake.intent(KEY_A, 'pi_fake_3')!.status).toBe('requires_payment_method');
    });

    it('on-session: an intent left waiting for the cardholder is canceled so it cannot complete later', async () => {
      const { result, fake } = await chargeWith({ kind: 'requires_action' }, { offSession: false });
      expect(result).toMatchObject({ status: 'failed', providerPaymentId: 'pi_fake_3', reason: 'authentication_required', retryable: false });
      const cancel = fake.requests.at(-1)!;
      expect(cancel).toMatchObject({ method: 'POST', path: '/v1/payment_intents/pi_fake_3/cancel', form: { cancellation_reason: 'abandoned' }, apiKey: KEY_A });
      expect(fake.intent(KEY_A, 'pi_fake_3')!.status).toBe('canceled');
    });

    it('a retry after a failed cancel reaches the same intent and cancels it', async () => {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId, { outcome: { kind: 'requires_action' } });
      const input = chargeInput(world.customer, methodId, { offSession: false });

      // First attempt: the intent is created, then the cancel call fails.
      const original = world.fake.fetch;
      let failCancel = true;
      const flaky: typeof fetch = async (url, init) => {
        if (failCancel && String(url).endsWith('/cancel')) {
          failCancel = false;
          throw new TypeError('fetch failed');
        }
        return original(url, init);
      };
      const provider = new StripePaymentProvider({ credentials: async () => world.credentials.get('org-a'), fetch: flaky, maxNetworkRetries: 0 });
      await expect(provider.charge(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeConnectionError);
      const created = world.fake.requestsTo('POST', '/v1/payment_intents');
      expect(created).toHaveLength(1);

      const result = await provider.charge(ORG_A, input);
      expect(result).toMatchObject({ status: 'failed', reason: 'authentication_required', retryable: false });
      if (result.status !== 'failed') throw new Error('unreachable');
      expect(world.fake.intent(KEY_A, result.providerPaymentId!)!.status).toBe('canceled');
      expect(world.fake.requestsTo('POST', /\/cancel$/)).toHaveLength(1);
    });

    it('if the intent completed before it could be canceled, the real outcome is reported', async () => {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId, { outcome: { kind: 'requires_action' } });
      const original = world.fake.fetch;
      const racing: typeof fetch = async (url, init) => {
        const match = /payment_intents\/([^/]+)\/cancel$/.exec(String(url));
        if (match) world.fake.setIntentStatus(KEY_A, match[1]!, 'succeeded');
        return original(url, init);
      };
      const provider = new StripePaymentProvider({ credentials: async () => world.credentials.get('org-a'), fetch: racing, maxNetworkRetries: 0 });
      const result = await provider.charge(ORG_A, chargeInput(world.customer, methodId, { offSession: false }));
      expect(result).toEqual({ status: 'succeeded', providerPaymentId: 'pi_fake_3', amount: { amount: 4900, currency: 'USD' } });
      expect(world.fake.requests.at(-1)).toMatchObject({ method: 'GET', path: '/v1/payment_intents/pi_fake_3' });
    });

    it('if somebody else canceled the intent first, the charge still counts as failed', async () => {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId, { outcome: { kind: 'requires_action' } });
      const original = world.fake.fetch;
      const racing: typeof fetch = async (url, init) => {
        const match = /payment_intents\/([^/]+)\/cancel$/.exec(String(url));
        if (match) world.fake.setIntentStatus(KEY_A, match[1]!, 'canceled');
        return original(url, init);
      };
      const provider = new StripePaymentProvider({ credentials: async () => world.credentials.get('org-a'), fetch: racing, maxNetworkRetries: 0 });
      const result = await provider.charge(ORG_A, chargeInput(world.customer, methodId, { offSession: false }));
      expect(result).toMatchObject({ status: 'failed', reason: 'authentication_required', retryable: false });
      expect(world.fake.requests.at(-1)).toMatchObject({ method: 'GET' });
    });

    it('a cancel refused for any other reason is not swallowed', async () => {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId, { outcome: { kind: 'requires_action' } });
      const original = world.fake.fetch;
      const broken: typeof fetch = async (url, init) => {
        if (String(url).endsWith('/cancel')) return new Response(JSON.stringify({ error: { type: 'api_error', message: 'boom' } }), { status: 500 });
        return original(url, init);
      };
      const provider = new StripePaymentProvider({ credentials: async () => world.credentials.get('org-a'), fetch: broken, maxNetworkRetries: 0 });
      await expect(provider.charge(ORG_A, chargeInput(world.customer, methodId, { offSession: false }))).rejects.toBeInstanceOf(Stripe.errors.StripeAPIError);
    });
  });

  describe('amounts Stripe refuses', () => {
    it.each([['under the least', 49], ['over the most', 100_000_000]])('%s it charges: failed for good, and nothing is charged', async (_name, cents) => {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
      const result = await world.provider.charge(ORG_A, chargeInput(world.customer, methodId, { amount: { amount: cents, currency: 'USD' } }));
      expect(result).toEqual({ status: 'failed', reason: 'amount_refused', retryable: false, message: expect.stringMatching(/^Amount must be/) });
    });

    it('a currency the method does not take', async () => {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
      world.fake.respondNext(400, { error: { type: 'invalid_request_error', code: 'payment_method_currency_mismatch', message: 'The currency does not match the payment method.' } });
      expect(await world.provider.charge(ORG_A, chargeInput(world.customer, methodId))).toMatchObject({ status: 'failed', reason: 'amount_refused', retryable: false });
    });
  });

  describe('errors that are not declines are thrown', () => {
    async function ready() {
      const world = await withCustomer();
      const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
      return { ...world, input: chargeInput(world.customer, methodId) };
    }

    it('network failure', async () => {
      const { fake, provider, input } = await ready();
      fake.failNext(new TypeError('fetch failed'));
      await expect(provider.charge(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeConnectionError);
    });

    it('rate limit', async () => {
      const { fake, provider, input } = await ready();
      fake.respondNext(429, { error: { type: 'rate_limit_error', message: 'Too many requests' } });
      await expect(provider.charge(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeRateLimitError);
    });

    it('Stripe API error', async () => {
      const { fake, provider, input } = await ready();
      fake.respondNext(500, { error: { type: 'api_error', message: 'Something went wrong' } });
      await expect(provider.charge(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeAPIError);
    });

    it('revoked key', async () => {
      const { fake, provider, input } = await ready();
      fake.respondNext(401, { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } });
      await expect(provider.charge(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeAuthenticationError);
    });

    it('key without permission', async () => {
      const { fake, provider, input } = await ready();
      fake.respondNext(403, { error: { type: 'invalid_request_error', message: 'Missing permission' } });
      await expect(provider.charge(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripePermissionError);
    });

    it('idempotency key reused with different parameters', async () => {
      const { provider, input } = await ready();
      await provider.charge(ORG_A, input);
      await expect(provider.charge(ORG_A, { ...input, amount: { amount: 1, currency: 'USD' } })).rejects.toBeInstanceOf(Stripe.errors.StripeIdempotencyError);
    });

    it('a request Stripe calls invalid for a reason other than the method or the amount', async () => {
      const { fake, provider, input } = await ready();
      fake.respondNext(400, { error: { type: 'invalid_request_error', code: 'charge_exceeds_source_limit', message: 'This exceeds a limit of the account for this week.' } });
      await expect(provider.charge(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeInvalidRequestError);
    });

    it('after a throw, a retry with the same key can succeed', async () => {
      const { fake, provider, input } = await ready();
      fake.failNext(new TypeError('fetch failed'));
      await expect(provider.charge(ORG_A, input)).rejects.toThrow();
      await expect(provider.charge(ORG_A, input)).resolves.toMatchObject({ status: 'succeeded' });
      expect(fake.requestsTo('POST', '/v1/payment_intents').map((r) => r.idempotencyKey)).toEqual([input.idempotencyKey, input.idempotencyKey]);
    });
  });

  it('automatic network retries resend the same idempotency key', async () => {
    const world = await withCustomer({ maxNetworkRetries: 1 });
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    world.fake.respondNext(500, { error: { type: 'api_error', message: 'Something went wrong' } });
    const result = await world.provider.charge(ORG_A, chargeInput(world.customer, methodId));
    expect(result.status).toBe('succeeded');
    expect(world.fake.requestsTo('POST', '/v1/payment_intents').map((r) => r.idempotencyKey)).toEqual(['invoice-1-attempt-1', 'invoice-1-attempt-1']);
  });
});

describe('refund', () => {
  async function paid() {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    const charge = await world.provider.charge(ORG_A, chargeInput(world.customer, methodId));
    if (charge.status !== 'succeeded') throw new Error('expected a successful charge');
    world.fake.requests.length = 0;
    return { ...world, paymentId: charge.providerPaymentId };
  }

  it('refunds in full by PaymentIntent with the idempotency key', async () => {
    const world = await paid();
    const result = await world.provider.refund(ORG_A, { idempotencyKey: 'refund-1', providerPaymentId: world.paymentId });
    expect(result).toEqual({ status: 'succeeded', providerRefundId: 're_fake_4', amount: { amount: 4900, currency: 'USD' } });
    expect(world.fake.requests).toHaveLength(1);
    const request = last(world);
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/v1/refunds');
    expect(request.headers.authorization).toBe(`Bearer ${KEY_A}`);
    expect(request.idempotencyKey).toBe('refund-1');
    expect(request.form).toEqual({ payment_intent: world.paymentId, 'metadata[openjim_key]': 'refund-1' });
  });

  it('refunds part of a payment after checking the currency', async () => {
    const world = await paid();
    const result = await world.provider.refund(ORG_A, {
      idempotencyKey: 'refund-2',
      providerPaymentId: world.paymentId,
      amount: { amount: 1500, currency: 'USD' },
      reason: 'Class canceled',
    });
    expect(result).toEqual({ status: 'succeeded', providerRefundId: 're_fake_4', amount: { amount: 1500, currency: 'USD' } });
    expect(world.fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET /v1/payment_intents/${world.paymentId}`, 'POST /v1/refunds']);
    expect(last(world).form).toEqual({ payment_intent: world.paymentId, amount: '1500', 'metadata[openjim_key]': 'refund-2', 'metadata[openjim_reason]': 'Class canceled' });
    expect(last(world).idempotencyKey).toBe('refund-2');
  });

  it('does not refund again when Stripe has forgotten the key of an old request', async () => {
    const world = await paid();
    world.fake.maxPageSize = 1;
    const input = { idempotencyKey: 'refund-old', providerPaymentId: world.paymentId, amount: { amount: 1500, currency: 'USD' } };
    const first = await world.provider.refund(ORG_A, input);
    await world.provider.refund(ORG_A, { ...input, idempotencyKey: 'refund-other' });
    world.fake.forgetKeys();
    expect(await world.provider.refund(ORG_A, { ...input, firstSentAt: TWO_DAYS_AGO() })).toEqual(first);
    expect(world.fake.requestsTo('POST', '/v1/refunds')).toHaveLength(2);
    // One that never reached Stripe is made after all.
    expect(await world.provider.refund(ORG_A, { ...input, idempotencyKey: 'refund-lost', firstSentAt: TWO_DAYS_AGO() })).toMatchObject({ status: 'succeeded' });
    expect(world.fake.requestsTo('POST', '/v1/refunds')).toHaveLength(3);
  });

  it('refuses a partial refund in the wrong currency without creating one', async () => {
    const world = await paid();
    const result = await world.provider.refund(ORG_A, { idempotencyKey: 'refund-3', providerPaymentId: world.paymentId, amount: { amount: 1500, currency: 'EUR' } });
    expect(result).toEqual({ status: 'failed', message: 'Currency mismatch: the payment was made in USD' });
    expect(world.fake.requestsTo('POST', '/v1/refunds')).toHaveLength(0);
  });

  it('rejects a malformed amount before calling Stripe', async () => {
    const world = await paid();
    await expect(world.provider.refund(ORG_A, { idempotencyKey: 'r', providerPaymentId: world.paymentId, amount: { amount: -1, currency: 'USD' } })).rejects.toBeInstanceOf(RangeError);
    expect(world.fake.requests).toHaveLength(0);
  });

  it.each([
    ['pending', 'pending'],
    ['requires_action', 'pending'],
  ] as const)('maps a %s refund to %s', async (stripeStatus, expected) => {
    const world = await paid();
    world.fake.refundStatus = stripeStatus;
    const result = await world.provider.refund(ORG_A, { idempotencyKey: 'refund-4', providerPaymentId: world.paymentId });
    expect(result).toEqual({ status: expected, providerRefundId: 're_fake_4', amount: { amount: 4900, currency: 'USD' } });
  });

  it('maps a failed refund, with Stripe’s reason', async () => {
    const world = await paid();
    world.fake.refundStatus = 'failed';
    const result = await world.provider.refund(ORG_A, { idempotencyKey: 'refund-5', providerPaymentId: world.paymentId });
    expect(result).toEqual({ status: 'failed', message: 'Stripe could not complete the refund (lost_or_stolen_card)' });
  });

  it('maps a canceled refund to failed', async () => {
    const world = await paid();
    world.fake.refundStatus = 'canceled';
    const result = await world.provider.refund(ORG_A, { idempotencyKey: 'refund-6', providerPaymentId: world.paymentId });
    expect(result).toEqual({ status: 'failed', message: 'The refund was canceled' });
  });

  it('reports refusals from Stripe as failed results: over-refund, already refunded, unknown or unsettled payment', async () => {
    const world = await paid();
    const over = await world.provider.refund(ORG_A, { idempotencyKey: 'r-over', providerPaymentId: world.paymentId, amount: { amount: 5000, currency: 'USD' } });
    expect(over).toEqual({ status: 'failed', message: 'Refund amount (5000) is greater than unrefunded amount on charge (4900)' });

    await world.provider.refund(ORG_A, { idempotencyKey: 'r-full', providerPaymentId: world.paymentId });
    const again = await world.provider.refund(ORG_A, { idempotencyKey: 'r-again', providerPaymentId: world.paymentId });
    expect(again).toEqual({ status: 'failed', message: 'The charge has already been refunded.' });

    expect(await world.provider.refund(ORG_A, { idempotencyKey: 'r-none', providerPaymentId: 'pi_nope' })).toEqual({ status: 'failed', message: 'Unknown payment' });
    expect(await world.provider.refund(ORG_A, { idempotencyKey: 'r-none-2', providerPaymentId: 'pi_nope', amount: { amount: 1, currency: 'USD' } })).toEqual({
      status: 'failed',
      message: 'Unknown payment',
    });
  });

  it('returns the same refund for a repeated idempotency key', async () => {
    const world = await paid();
    const input = { idempotencyKey: 'refund-7', providerPaymentId: world.paymentId, amount: { amount: 1000, currency: 'USD' } };
    const first = await world.provider.refund(ORG_A, input);
    const second = await world.provider.refund(ORG_A, input);
    expect(second).toEqual(first);
    const rest = await world.provider.refund(ORG_A, { idempotencyKey: 'refund-8', providerPaymentId: world.paymentId });
    expect(rest).toMatchObject({ status: 'succeeded', amount: { amount: 3900, currency: 'USD' } });
  });

  it('throws on outages, rate limits and idempotency misuse instead of reporting a failed refund', async () => {
    const world = await paid();
    const input = { idempotencyKey: 'refund-9', providerPaymentId: world.paymentId };
    world.fake.failNext(new TypeError('fetch failed'));
    await expect(world.provider.refund(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeConnectionError);
    world.fake.respondNext(429, { error: { type: 'rate_limit_error', message: 'slow down' } });
    await expect(world.provider.refund(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeRateLimitError);
    world.fake.respondNext(500, { error: { type: 'api_error', message: 'boom' } });
    await expect(world.provider.refund(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeAPIError);
    world.fake.respondNext(401, { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } });
    await expect(world.provider.refund(ORG_A, input)).rejects.toBeInstanceOf(Stripe.errors.StripeAuthenticationError);
    await world.provider.refund(ORG_A, input);
    await expect(world.provider.refund(ORG_A, { ...input, amount: { amount: 1, currency: 'USD' } })).rejects.toBeInstanceOf(Stripe.errors.StripeIdempotencyError);
  });
});

describe('createCheckout', () => {
  const base = { idempotencyKey: 'checkout-1', amount: { amount: 2500, currency: 'EUR' }, saveMethod: false, successUrl: 'https://gym.example/ok', cancelUrl: 'https://gym.example/cancel' };

  it('opens a payment-mode Checkout Session for a one-off amount', async () => {
    const world = createWorld();
    const session = await world.provider.createCheckout(ORG_A, base);
    expect(session).toEqual({ providerCheckoutId: 'cs_test_fake_1', url: 'https://checkout.stripe.com/c/pay/cs_test_fake_1' });
    const request = last(world);
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/v1/checkout/sessions');
    expect(request.headers.authorization).toBe(`Bearer ${KEY_A}`);
    expect(request.idempotencyKey).toBe('checkout-1');
    expect(request.form).toEqual({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'eur',
      'line_items[0][price_data][unit_amount]': '2500',
      'line_items[0][price_data][product_data][name]': 'Payment',
      success_url: 'https://gym.example/ok',
      cancel_url: 'https://gym.example/cancel',
    });
  });

  it('attaches the customer and copies metadata to the session and its PaymentIntent', async () => {
    const world = await withCustomer();
    await world.provider.createCheckout(ORG_A, { ...base, customer: world.customer, metadata: { invoiceId: 'inv_9' } });
    expect(last(world).form).toMatchObject({
      customer: world.customer.providerCustomerId,
      'metadata[invoiceId]': 'inv_9',
      'payment_intent_data[metadata][invoiceId]': 'inv_9',
    });
    expect(last(world).form).not.toHaveProperty('payment_intent_data[setup_future_usage]');
    expect(Object.keys(last(world).form).some((name) => name.startsWith('allowed_payment_method_types'))).toBe(false);
  });

  it('saves the method for off-session use when asked, limited to types OpenJim can charge again', async () => {
    const world = await withCustomer();
    await world.provider.createCheckout(ORG_A, { ...base, customer: world.customer, saveMethod: true });
    const form = last(world).form;
    expect(form['payment_intent_data[setup_future_usage]']).toBe('off_session');
    const types = Object.entries(form)
      .filter(([name]) => name.startsWith('allowed_payment_method_types['))
      .map(([, value]) => value);
    expect(types).toEqual(['card', 'us_bank_account', 'sepa_debit', 'bacs_debit', 'au_becs_debit']);
  });

  it('will not save a method with no customer to attach it to', async () => {
    const world = createWorld();
    await expect(world.provider.createCheckout(ORG_A, { ...base, saveMethod: true })).rejects.toThrow(/needs a customer/);
    expect(world.fake.requests).toHaveLength(0);
  });

  it('returns the same session for a repeated idempotency key', async () => {
    const world = createWorld();
    const first = await world.provider.createCheckout(ORG_A, base);
    const second = await world.provider.createCheckout(ORG_A, base);
    expect(second).toEqual(first);
  });

  it('never touches Billing, Subscriptions, Invoices, Products or Prices', async () => {
    const world = await withCustomer();
    const methodId = world.fake.attachMethod(KEY_A, world.customer.providerCustomerId);
    await world.provider.beginMethodSetup(ORG_A, world.customer, 'card', { returnUrl: 'https://gym.example/' });
    await world.provider.listMethods(ORG_A, world.customer);
    const charge = await world.provider.charge(ORG_A, chargeInput(world.customer, methodId));
    if (charge.status === 'failed') throw new Error('expected success');
    await world.provider.refund(ORG_A, { idempotencyKey: 'r', providerPaymentId: charge.providerPaymentId });
    await world.provider.createCheckout(ORG_A, { ...base, customer: world.customer, saveMethod: true });
    await world.provider.detachMethod(ORG_A, methodId);
    for (const request of world.fake.requests) {
      expect(request.path).toMatch(/^\/v1\/(customers|checkout\/sessions|payment_methods|payment_intents|refunds)(\/|$)/);
      expect(request.form.mode ?? 'payment').not.toBe('subscription');
      expect(Object.keys(request.form).some((name) => name.includes('recurring') || /\[price\]$/.test(name) || /\[product\]$/.test(name))).toBe(false);
    }
  });
});
