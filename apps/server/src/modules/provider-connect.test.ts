import { randomUUID } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { FakePaymentProvider, WebhookVerificationError, type CredentialField, type PaymentEvent, type RawWebhookRequest } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSecretBox } from '../lib/secrets.js';
import { addStaff, registerOwner, startHarness, type Actor, type Harness } from '../test/harness.js';

/**
 * A provider shaped like Stripe from the server's point of view: every
 * organization brings its own keys, the card form is hosted, and webhooks are
 * signed with the organization's own secret.
 */
class HostedProvider extends FakePaymentProvider {
  override readonly id = 'hosted';
  override readonly displayName = 'Hosted Pay';
  readonly hostedSetup = true;
  readonly credentialFields: CredentialField[] = [
    { key: 'secretKey', label: 'Secret key', secret: true },
    { key: 'webhookSecret', label: 'Webhook secret', secret: true },
  ];
  resolve: (orgId: string) => Promise<Record<string, string> | undefined> = async () => undefined;
  lastReturnUrl: string | undefined;

  async verifyCredentials(credentials: Record<string, string>): Promise<void> {
    if (!credentials.secretKey?.startsWith('sk_')) throw new Error('That does not look like a secret key');
  }

  override async beginMethodSetup(...args: Parameters<FakePaymentProvider['beginMethodSetup']>) {
    const [, customer, , options] = args;
    this.lastReturnUrl = options?.returnUrl;
    return { provider: this.id, data: { url: 'https://pay.example/setup/123', customerId: customer.providerCustomerId } };
  }

  override async parseWebhook(request: RawWebhookRequest): Promise<PaymentEvent[]> {
    const secret = request.orgId ? (await this.resolve(request.orgId))?.webhookSecret : undefined;
    if (!secret || request.headers['x-secret'] !== secret) throw new WebhookVerificationError();
    return JSON.parse(request.rawBody.toString('utf8')) as PaymentEvent[];
  }
}

const SECRETS_KEY = randomBytes(32).toString('base64');
let h: Harness;
let hosted: HostedProvider;

beforeAll(async () => {
  hosted = new HostedProvider();
  h = await startHarness({ providers: [hosted], env: { SECRETS_KEY, PUBLIC_API_URL: 'https://api.gym.example/' } });
  // The same resolver main.ts gives a real adapter.
  const { createCredentialStore } = await import('./credentials.js');
  const store = createCredentialStore(h.db, SECRETS_KEY);
  hosted.resolve = (orgId) => store.get(orgId, 'hosted');
});
afterAll(() => h.close());

const put = (actor: Actor, payload: object) =>
  h.app.inject({ method: 'PUT', url: `/v1/orgs/${actor.orgId}/payment-provider`, headers: actor.headers, payload });
const KEYS = { secretKey: 'sk_test_abc', webhookSecret: 'whsec_one' };

async function addPerson(orgId: string): Promise<string> {
  const res = await h.db.pool.query("insert into people (org_id, first_name, last_name, status) values ($1, 'Pat', 'Payer', 'active') returning id", [orgId]);
  return res.rows[0].id as string;
}

describe('secret box', () => {
  it('round-trips, never repeats a ciphertext, and rejects tampering or the wrong key', () => {
    const box = createSecretBox(SECRETS_KEY);
    const sealed = box.seal('sk_live_secret');
    expect(sealed).not.toContain('sk_live_secret');
    expect(box.open(sealed)).toBe('sk_live_secret');
    expect(box.seal('sk_live_secret')).not.toBe(sealed);
    const parts = sealed.split(':');
    const tampered = [...parts.slice(0, 3), Buffer.from('x' + Buffer.from(parts[3]!, 'base64').toString('latin1'), 'latin1').toString('base64')].join(':');
    expect(() => box.open(tampered)).toThrow();
    expect(() => createSecretBox(randomBytes(32).toString('base64')).open(sealed)).toThrow();
    expect(() => createSecretBox('too-short')).toThrow(/32 random bytes/);
  });
});

describe('connecting a provider that needs keys', () => {
  it('lists what the provider needs and whether this gym is connected', async () => {
    const owner = await registerOwner(h);
    const list = (await h.app.inject({ url: `/v1/orgs/${owner.orgId}/payment-providers`, headers: owner.headers })).json();
    const info = list.find((p: { id: string }) => p.id === 'hosted');
    expect(info).toMatchObject({ connected: false, connectable: true });
    expect(info.credentialFields.map((f: { key: string }) => f.key)).toEqual(['secretKey', 'webhookSecret']);
    expect(list.find((p: { id: string }) => p.id === 'fake')).toMatchObject({ connected: true, credentialFields: [] });
  });

  it('refuses missing, unknown or rejected keys and stores accepted ones encrypted and out of reach of tenant queries', async () => {
    const owner = await registerOwner(h);
    expect((await put(owner, { provider: 'hosted' })).statusCode).toBe(400);
    expect((await put(owner, { provider: 'hosted', credentials: { secretKey: 'sk_test_abc' } })).json().error.message).toContain('Webhook secret');
    expect((await put(owner, { provider: 'hosted', credentials: { ...KEYS, extra: 'x' } })).statusCode).toBe(400);
    const rejected = await put(owner, { provider: 'hosted', credentials: { ...KEYS, secretKey: 'pk_test_abc' } });
    expect(rejected.json().error.message).toBe('That does not look like a secret key');
    expect((await h.db.pool.query('select 1 from payment_provider_credentials where org_id = $1', [owner.orgId])).rowCount).toBe(0);

    const ok = await put(owner, { provider: 'hosted', credentials: { ...KEYS, secretKey: '  sk_test_abc  ' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().paymentProvider).toBe('hosted');
    expect(JSON.stringify(ok.json())).not.toContain('sk_test_abc');

    const stored = await h.db.pool.query('select sealed from payment_provider_credentials where org_id = $1', [owner.orgId]);
    expect(stored.rows[0].sealed).not.toContain('sk_test_abc');
    expect(await hosted.resolve(owner.orgId)).toEqual(KEYS);
    // Request code confined to a tenant cannot read the table at all.
    await expect(h.db.withOrg(owner.orgId, (tx) => tx.execute('select * from payment_provider_credentials'))).rejects.toThrow();

    const status = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/payment-provider`, headers: owner.headers });
    expect(status.json()).toEqual({
      provider: 'hosted',
      connected: true,
      webhookUrl: `https://api.gym.example/v1/webhooks/payments/hosted/${owner.orgId}`,
    });

    // Switching away and back keeps the stored keys; another gym has none.
    expect((await put(owner, { provider: null })).statusCode).toBe(200);
    expect((await put(owner, { provider: 'hosted' })).statusCode).toBe(200);
    const other = await registerOwner(h);
    expect(await hosted.resolve(other.orgId)).toBeUndefined();
    expect((await put(other, { provider: 'hosted' })).statusCode).toBe(400);
  });

  it('is limited to people who may configure payments', async () => {
    const owner = await registerOwner(h);
    const desk = await addStaff(h, owner, 'Front desk');
    expect((await put(desk, { provider: 'hosted', credentials: KEYS })).statusCode).toBe(403);
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/payment-provider`, headers: desk.headers })).statusCode).toBe(403);
  });
});

describe('hosted card form', () => {
  it('passes a return address only when it points back to our own apps, then imports what the provider saved', async () => {
    const owner = await registerOwner(h);
    await put(owner, { provider: 'hosted', credentials: KEYS });
    const personId = await addPerson(owner.orgId);
    const base = `/v1/orgs/${owner.orgId}/people/${personId}/payment-methods`;
    const setup = (returnUrl?: string) =>
      h.app.inject({ method: 'POST', url: `${base}/setup`, headers: owner.headers, payload: returnUrl ? { returnUrl } : {} });
    expect((await setup()).statusCode).toBe(400);

    for (const bad of ['https://evil.example/back', 'javascript:alert(1)', 'not a url']) {
      expect((await setup(bad)).statusCode).toBe(400);
    }
    const web = await setup('http://localhost:3000/people/1?tab=memberships');
    expect(web.statusCode).toBe(200);
    expect(web.json().data.url).toBe('https://pay.example/setup/123');
    expect(hosted.lastReturnUrl).toBe('http://localhost:3000/people/1?tab=memberships');
    expect((await setup('openjim://payment-methods')).statusCode).toBe(200);

    // Nothing saved at the provider yet: sync finds nothing.
    const sync = () => h.app.inject({ method: 'POST', url: `${base}/sync`, headers: owner.headers });
    expect((await sync()).json()).toEqual([]);

    // The person completes the hosted form twice (a card, then a bank account).
    const customer = { providerCustomerId: web.json().data.customerId as string };
    hosted.attachMethod(customer, 'pm_fake_ok');
    const first = (await sync()).json();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ provider: 'hosted', kind: 'card', isDefault: true });
    hosted.attachMethod(customer, 'pm_fake_pending');
    const second = (await sync()).json();
    expect(second.map((m: { isDefault: boolean }) => m.isDefault)).toEqual([true, false]);
    // Syncing again changes nothing.
    expect((await sync()).json()).toEqual(second);
    const added = await h.db.pool.query("select 1 from outbox_events where org_id = $1 and type = 'payment_method.added'", [owner.orgId]);
    expect(added.rowCount).toBe(2);
  });
});

describe('per-gym webhooks', () => {
  it("verifies with the gym's own secret and cannot touch another gym's payments", async () => {
    const [a, b] = [await registerOwner(h), await registerOwner(h)];
    await put(a, { provider: 'hosted', credentials: KEYS });
    await put(b, { provider: 'hosted', credentials: { ...KEYS, webhookSecret: 'whsec_two' } });

    // Gym A has a bank debit that is still settling.
    const personId = await addPerson(a.orgId);
    const base = `/v1/orgs/${a.orgId}/people/${personId}`;
    const setup = await h.app.inject({ method: 'POST', url: `${base}/payment-methods/setup`, headers: a.headers, payload: { returnUrl: 'openjim://x' } });
    hosted.attachMethod({ providerCustomerId: setup.json().data.customerId }, 'pm_fake_pending');
    const [method] = (await h.app.inject({ method: 'POST', url: `${base}/payment-methods/sync`, headers: a.headers })).json();
    const plan = (
      await h.app.inject({ method: 'POST', url: `/v1/orgs/${a.orgId}/plans`, headers: a.headers, payload: { name: 'Monthly', kind: 'recurring', priceAmount: 5000, intervalUnit: 'month' } })
    ).json();
    const sold = await h.app.inject({
      method: 'POST',
      url: `${base}/subscriptions`,
      headers: a.headers,
      payload: { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: method.id } },
    });
    expect(sold.statusCode).toBe(201);
    const invoiceId = sold.json().invoice.id as string;
    expect(sold.json().invoice.status).toBe('open');
    const payment = (await h.db.pool.query('select provider_payment_id from payments where invoice_id = $1', [invoiceId])).rows[0];

    const events = [{ type: 'payment.succeeded', providerPaymentId: payment.provider_payment_id, amount: { amount: 5000, currency: 'USD' }, metadata: {} }];
    const deliver = (orgId: string, secret: string) =>
      h.app.inject({
        method: 'POST',
        url: `/v1/webhooks/payments/hosted/${orgId}`,
        headers: { 'content-type': 'application/json', 'x-secret': secret },
        payload: JSON.stringify(events),
      });
    const invoiceStatus = async () => (await h.db.pool.query('select status from invoices where id = $1', [invoiceId])).rows[0].status;

    // Wrong secret for the gym, and the address without a gym, are both refused.
    expect((await deliver(a.orgId, 'whsec_two')).statusCode).toBe(400);
    const unscoped = await h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/hosted', headers: { 'x-secret': 'whsec_one' }, payload: JSON.stringify(events) });
    expect(unscoped.statusCode).toBe(400);
    // Gym B's validly signed webhook naming gym A's payment is accepted but changes nothing.
    expect((await deliver(b.orgId, 'whsec_two')).statusCode).toBe(200);
    expect(await invoiceStatus()).toBe('open');

    expect((await deliver(a.orgId, 'whsec_one')).statusCode).toBe(200);
    expect(await invoiceStatus()).toBe('paid');
  });
});
