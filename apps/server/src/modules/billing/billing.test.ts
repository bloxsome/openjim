import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, unique, type Actor, type Harness } from '../../test/harness.js';
import { losingTheAnswerOf } from '../../test/outages.js';
import { RETRY_SCHEDULE_DAYS } from './charging.js';
import { addInterval } from './periods.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const DAY = 86_400_000;
const at = (iso: string) => new Date(iso);
const days = (from: Date, n: number) => new Date(from.getTime() + n * DAY);

/** Tests of jobs place their memberships in the past and run the jobs as of a past instant, so that nothing of another test is due. */
const JAN_31 = at('2024-01-31T10:00:00.000Z');
const FEB_29 = at('2024-02-29T10:00:00.000Z');

type Json = Record<string, any>;

async function gym(provider: string | null = 'fake') {
  const owner = await registerOwner(h);
  if (provider) {
    const res = await h.app.inject({ method: 'PUT', url: `/v1/orgs/${owner.orgId}/payment-provider`, headers: owner.headers, payload: { provider } });
    expect(res.statusCode).toBe(200);
  }
  return owner;
}

async function addPerson(orgId: string, status = 'lead'): Promise<string> {
  const res = await h.db.pool.query(
    'insert into people (org_id, first_name, last_name, email, status) values ($1, $2, $3, $4, $5) returning id',
    [orgId, 'Pat', 'Person', `pat-${unique()}@example.com`, status],
  );
  return res.rows[0].id as string;
}

async function createPlan(owner: Actor, overrides: object = {}): Promise<Json> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/v1/orgs/${owner.orgId}/plans`,
    headers: owner.headers,
    payload: { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month', ...overrides },
  });
  expect(res.statusCode).toBe(201);
  return res.json();
}

/** Save a payment method the way a client would: setup, the provider's SDK, then attach. `base` is a staff or member URL prefix. */
async function saveMethod(actor: Actor, base: string, providerMethodId: string): Promise<Json> {
  const setup = await h.app.inject({ method: 'POST', url: `${base}/payment-methods/setup`, headers: actor.headers, payload: {} });
  expect(setup.statusCode).toBe(200);
  h.fake.attachMethod({ providerCustomerId: setup.json().data.customerId }, providerMethodId);
  const res = await h.app.inject({ method: 'POST', url: `${base}/payment-methods`, headers: actor.headers, payload: { providerMethodId } });
  expect(res.statusCode).toBe(201);
  return res.json();
}

const staffBase = (owner: Actor, personId: string) => `/v1/orgs/${owner.orgId}/people/${personId}`;

function sell(owner: Actor, personId: string, planId: string, payment: object) {
  return h.app.inject({ method: 'POST', url: `${staffBase(owner, personId)}/subscriptions`, headers: owner.headers, payload: { requestId: randomUUID(), planId, payment } });
}

function post(actor: Actor, path: string, payload: object = {}) {
  return h.app.inject({ method: 'POST', url: `/v1${path}`, headers: actor.headers, payload });
}

async function rows(sql: string, params: unknown[]): Promise<Json[]> {
  return (await h.db.pool.query(sql, params)).rows;
}

const subscriptionRow = async (id: string) => (await rows('select * from subscriptions where id = $1', [id]))[0]!;
const invoicesOf = (subscriptionId: string) => rows('select * from invoices where subscription_id = $1 order by period_start', [subscriptionId]);
const paymentsOf = (invoiceId: string) => rows('select * from payments where invoice_id = $1 order by created_at', [invoiceId]);
const personStatus = async (id: string) => (await rows('select status from people where id = $1', [id]))[0]!.status as string;

async function events(orgId: string, type?: string): Promise<Json[]> {
  const all = await rows('select type, payload from outbox_events where org_id = $1 order by occurred_at', [orgId]);
  return type ? all.filter((e) => e.type === type) : all;
}

/** Move a subscription and its first invoice to a chosen start, as if it had been bought then. */
async function backdate(subscriptionId: string, startedAt: Date, periodEnd: Date | null) {
  await h.db.pool.query('update subscriptions set started_at = $2, current_period_start = $2, current_period_end = $3 where id = $1', [
    subscriptionId,
    startedAt,
    periodEnd,
  ]);
  await h.db.pool.query('update invoices set period_start = $2, period_end = $3 where subscription_id = $1', [subscriptionId, startedAt, periodEnd]);
}

/** A monthly membership bought with a working card on Jan 31 2024, due for renewal on Feb 29. */
async function monthlyMember(planOverrides: object = {}) {
  const owner = await gym();
  const personId = await addPerson(owner.orgId);
  const plan = await createPlan(owner, planOverrides);
  const ok = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.ok);
  const sold = await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: ok.id });
  expect(sold.statusCode).toBe(201);
  const subscriptionId = sold.json().subscription.id as string;
  await backdate(subscriptionId, JAN_31, FEB_29);
  return { owner, personId, plan, ok, subscriptionId };
}

async function useMethod(subscriptionId: string, methodId: string) {
  await h.db.pool.query('update subscriptions set payment_method_id = $2 where id = $1', [subscriptionId, methodId]);
}

describe('payment provider', () => {
  it('is chosen from the installed providers by someone allowed to configure payments', async () => {
    const owner = await gym(null);
    const admin = await addStaff(h, owner, 'Admin');
    const url = `/v1/orgs/${owner.orgId}/payment-provider`;
    const put = (actor: Actor, provider: string | null) => h.app.inject({ method: 'PUT', url, headers: actor.headers, payload: { provider } });

    expect((await put(admin, 'fake')).statusCode).toBe(403);
    const unknown = await put(owner, 'stripe');
    expect(unknown.statusCode).toBe(400);
    expect((await put(owner, 'fake')).json().paymentProvider).toBe('fake');
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}`, headers: owner.headers })).json().paymentProvider).toBe('fake');
    expect((await put(owner, null)).json().paymentProvider).toBeNull();
  });
});

describe('payment methods', () => {
  it('needs a payment provider', async () => {
    const owner = await gym(null);
    const personId = await addPerson(owner.orgId);
    const setup = await post(owner, `/orgs/${owner.orgId}/people/${personId}/payment-methods/setup`);
    expect(setup.statusCode).toBe(409);
    const attach = await post(owner, `/orgs/${owner.orgId}/people/${personId}/payment-methods`, { providerMethodId: FAKE_METHODS.ok });
    expect(attach.statusCode).toBe(409);
  });

  it('stores only what the provider reports for this customer, and makes the first method the default', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId);
    const base = `/orgs/${owner.orgId}/people/${personId}/payment-methods`;

    // Nothing can be attached before a setup created the customer, or with an id the provider does not know.
    expect((await post(owner, base, { providerMethodId: FAKE_METHODS.ok })).statusCode).toBe(400);
    const setup = await post(owner, `${base}/setup`, { kind: 'card' });
    expect(setup.json()).toMatchObject({ provider: 'fake', data: { kind: 'card' } });
    expect((await post(owner, base, { providerMethodId: FAKE_METHODS.ok })).statusCode).toBe(400);

    const card = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.ok);
    expect(card).toMatchObject({ personId, provider: 'fake', kind: 'card', brand: 'Test card', last4: '4242', isDefault: true });
    const bank = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.pending);
    expect(bank).toMatchObject({ kind: 'bank_debit', isDefault: false });
    expect((await post(owner, base, { providerMethodId: FAKE_METHODS.ok })).statusCode).toBe(409);

    // One customer per person, reused by later setups.
    expect(await rows('select 1 from provider_customers where person_id = $1', [personId])).toHaveLength(1);
    const list = await h.app.inject({ url: `/v1${base}`, headers: owner.headers });
    expect(list.json().map((m: Json) => m.id)).toEqual([card.id, bank.id]);
    expect(await events(owner.orgId, 'payment_method.added')).toHaveLength(2);
    const [stored] = await rows('select * from payment_methods where id = $1', [card.id]);
    expect(Object.keys(stored!).sort()).toEqual(
      ['brand', 'created_at', 'id', 'is_default', 'kind', 'last4', 'org_id', 'person_id', 'provider', 'provider_method_id'].sort(),
    );
  });

  it('checks permissions', async () => {
    const owner = await gym();
    const coach = await addStaff(h, owner, 'Coach');
    const personId = await addPerson(owner.orgId);
    const base = `/orgs/${owner.orgId}/people/${personId}/payment-methods`;
    expect((await post(coach, `${base}/setup`)).statusCode).toBe(403);
    expect((await post(coach, base, { providerMethodId: FAKE_METHODS.ok })).statusCode).toBe(403);
    expect((await h.app.inject({ url: `/v1${base}`, headers: coach.headers })).statusCode).toBe(403);
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people/${owner.orgId}/payment-methods`, headers: owner.headers })).statusCode).toBe(404);
  });

  it('cannot be removed while a live membership bills to it', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId);
    const plan = await createPlan(owner);
    const card = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.ok);
    const spare = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.decline);
    const sold = await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: card.id });
    const url = `/v1/orgs/${owner.orgId}/people/${personId}/payment-methods/${card.id}`;

    expect((await h.app.inject({ method: 'DELETE', url, headers: owner.headers })).statusCode).toBe(409);
    const canceled = await post(owner, `/orgs/${owner.orgId}/subscriptions/${sold.json().subscription.id}/cancel`, { atPeriodEnd: false });
    expect(canceled.statusCode).toBe(200);
    expect((await h.app.inject({ method: 'DELETE', url, headers: owner.headers })).statusCode).toBe(204);
    expect((await h.app.inject({ method: 'DELETE', url, headers: owner.headers })).statusCode).toBe(404);

    // The remaining method takes over as default, and the provider no longer has the removed one.
    const list = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people/${personId}/payment-methods`, headers: owner.headers });
    expect(list.json()).toMatchObject([{ id: spare.id, isDefault: true }]);
    expect((await post(owner, `/orgs/${owner.orgId}/people/${personId}/payment-methods`, { providerMethodId: FAKE_METHODS.ok })).statusCode).toBe(400);
  });
});

describe('purchasing', () => {
  it('sells a membership paid outside OpenJim', async () => {
    const owner = await gym(null);
    const desk = await addStaff(h, owner, 'Front desk');
    const coach = await addStaff(h, owner, 'Coach');
    const personId = await addPerson(owner.orgId, 'lead');
    const plan = await createPlan(owner, { classCredits: 8, intervalUnit: 'week', intervalCount: 2 });

    expect((await sell(coach, personId, plan.id, { type: 'manual' })).statusCode).toBe(403);
    const before = Date.now();
    const res = await sell(desk, personId, plan.id, { type: 'manual', note: 'Cash' });
    expect(res.statusCode).toBe(201);
    const { subscription, invoice } = res.json();
    expect(subscription).toMatchObject({
      personId,
      planId: plan.id,
      planName: 'Unlimited',
      kind: 'recurring',
      status: 'active',
      priceAmount: 15000,
      currency: 'USD',
      cancelAtPeriodEnd: false,
      creditsRemaining: 8,
      endedAt: null,
    });
    expect(invoice).toMatchObject({ personId, subscriptionId: subscription.id, status: 'paid', amount: 15000, currency: 'USD', attemptCount: 0 });
    expect(Date.parse(subscription.startedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(subscription.currentPeriodEnd) - Date.parse(subscription.startedAt)).toBe(14 * DAY);

    const detail = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/invoices/${invoice.id}`, headers: desk.headers });
    expect(detail.json().payments).toMatchObject([{ provider: 'manual', status: 'succeeded', amount: 15000, refundedAmount: 0 }]);
    expect((await paymentsOf(invoice.id))[0]!.note).toBe('Cash');
    expect(await personStatus(personId)).toBe('active');

    const all = await events(owner.orgId);
    expect(all.find((e) => e.type === 'subscription.started')!.payload).toEqual({ subscriptionId: subscription.id, personId, planId: plan.id });
    expect(all.find((e) => e.type === 'invoice.paid')!.payload).toEqual({ invoiceId: invoice.id, personId, amount: 15000, taxAmount: 0, currency: 'USD' });
    expect(all.find((e) => e.type === 'person.updated')!.payload).toEqual({ personId, status: 'active' });
  });

  it('charges a stored card', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId);
    const plan = await createPlan(owner);
    const card = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.ok);

    const res = await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: card.id });
    expect(res.statusCode).toBe(201);
    const { subscription, invoice } = res.json();
    expect(subscription).toMatchObject({ status: 'active', creditsRemaining: null });
    expect(invoice).toMatchObject({ status: 'paid', attemptCount: 1, nextAttemptAt: null });
    expect(invoice.paidAt).not.toBeNull();
    expect(new Date(subscription.currentPeriodEnd)).toEqual(addInterval(new Date(subscription.startedAt), 'month', 1, 'UTC'));

    const [payment] = await paymentsOf(invoice.id);
    expect(payment).toMatchObject({ provider: 'fake', status: 'succeeded', amount: 15000, idempotency_key: `inv_${invoice.id}_a1` });
    expect(payment!.provider_payment_id).toMatch(/^pay_fake_/);
    expect(await personStatus(personId)).toBe('active');
    expect(await events(owner.orgId, 'subscription.started')).toHaveLength(1);
    expect(await events(owner.orgId, 'invoice.paid')).toHaveLength(1);

    const subs = await h.app.inject({ url: `${staffBase(owner, personId)}/subscriptions`, headers: owner.headers });
    expect(subs.json()).toMatchObject([{ id: subscription.id, status: 'active' }]);
    const invs = await h.app.inject({ url: `${staffBase(owner, personId)}/invoices`, headers: owner.headers });
    expect(invs.json()).toMatchObject([{ id: invoice.id, status: 'paid' }]);
  });

  it('sells nothing when the first payment is declined', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId, 'lead');
    const plan = await createPlan(owner);
    const card = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.insufficientFunds);

    const res = await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: card.id });
    expect(res.statusCode).toBe(402);
    expect(res.json().error).toEqual({ code: 'payment_failed', message: 'The payment was declined: insufficient funds' });

    const subs = await rows('select * from subscriptions where person_id = $1', [personId]);
    expect(subs).toMatchObject([{ status: 'canceled' }]);
    expect(subs[0]!.ended_at).not.toBeNull();
    const [invoice] = await invoicesOf(subs[0]!.id);
    expect(invoice).toMatchObject({ status: 'void', attempt_count: 1, next_attempt_at: null, paid_at: null });
    expect(await paymentsOf(invoice!.id)).toMatchObject([{ status: 'failed', failure_reason: 'insufficient_funds', provider_payment_id: null }]);
    expect(await personStatus(personId)).toBe('lead');

    const types = (await events(owner.orgId)).map((e) => e.type);
    expect(types).not.toContain('subscription.started');
    expect(types).not.toContain('invoice.paid');
    expect((await events(owner.orgId, 'invoice.payment_failed'))[0]!.payload).toMatchObject({ reason: 'insufficient_funds', attempt: 1, willRetry: false });
  });

  it('rejects a plan, person or method that does not belong', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId);
    const otherPerson = await addPerson(owner.orgId);
    const plan = await createPlan(owner);
    const card = await saveMethod(owner, staffBase(owner, otherPerson), FAKE_METHODS.ok);

    expect((await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: card.id })).statusCode).toBe(400);
    expect((await sell(owner, personId, owner.orgId, { type: 'manual' })).statusCode).toBe(400);
    expect((await sell(owner, owner.orgId, plan.id, { type: 'manual' })).statusCode).toBe(404);
    expect((await sell(owner, personId, plan.id, { type: 'cash' })).statusCode).toBe(400);
    expect(await rows('select 1 from subscriptions where org_id = $1', [owner.orgId])).toHaveLength(0);
  });

  it('starts a free plan without a payment', async () => {
    const owner = await gym(null);
    const personId = await addPerson(owner.orgId);
    const plan = await createPlan(owner, { name: 'Trial week', priceAmount: 0, intervalUnit: 'week' });
    const res = await sell(owner, personId, plan.id, { type: 'manual' });
    expect(res.json()).toMatchObject({ subscription: { status: 'active' }, invoice: { status: 'paid', amount: 0 } });
    expect(await paymentsOf(res.json().invoice.id)).toHaveLength(0);
  });

  it('lets a member buy with their own method only', async () => {
    const owner = await gym();
    const mia = await addMemberWithAccount(h, owner.orgId, 'lead');
    const other = await addMemberWithAccount(h, owner.orgId);
    const plan = await createPlan(owner);
    const my = `/my/orgs/${owner.orgId}`;
    const miasCard = await saveMethod(mia, `/v1${my}`, FAKE_METHODS.ok);
    const othersCard = await saveMethod(other, `/v1${my}`, FAKE_METHODS.decline);
    expect(miasCard.personId).toBe(mia.personId);

    const manual = await post(mia, `${my}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } });
    expect(manual.statusCode).toBe(403);
    const borrowed = await post(mia, `${my}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: othersCard.id } });
    expect(borrowed.statusCode).toBe(400);
    expect(await rows('select 1 from subscriptions where person_id = $1', [mia.personId])).toHaveLength(0);

    const bought = await post(mia, `${my}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: miasCard.id } });
    expect(bought.statusCode).toBe(201);
    expect(bought.json().subscription).toMatchObject({ personId: mia.personId, status: 'active' });
    expect(await personStatus(mia.personId)).toBe('active');

    // Each member sees their own records only.
    const get = async (actor: Actor, path: string) => (await h.app.inject({ url: `/v1${my}/${path}`, headers: actor.headers })).json();
    expect(await get(mia, 'subscriptions')).toHaveLength(1);
    expect(await get(mia, 'invoices')).toMatchObject([{ id: bought.json().invoice.id, status: 'paid' }]);
    expect(await get(mia, 'payment-methods')).toMatchObject([{ id: miasCard.id }]);
    expect(await get(other, 'subscriptions')).toEqual([]);
    expect(await get(other, 'invoices')).toEqual([]);
    expect(await get(other, 'payment-methods')).toMatchObject([{ id: othersCard.id }]);

    const del = (actor: Actor, id: string) => h.app.inject({ method: 'DELETE', url: `/v1${my}/payment-methods/${id}`, headers: actor.headers });
    expect((await del(mia, othersCard.id)).statusCode).toBe(404);
    expect((await del(other, othersCard.id)).statusCode).toBe(204);
    // A member is not staff.
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/invoices`, headers: mia.headers })).statusCode).toBe(404);
  });
});

describe('renewals', () => {
  it('bills the next period once and keeps the anchor day through short months', async () => {
    const { owner, personId, subscriptionId } = await monthlyMember({ classCredits: 8 });
    await h.db.pool.query('update subscriptions set credits_remaining = 1 where id = $1', [subscriptionId]);

    // Not due a second early.
    await h.runJob('billing.renewals', new Date(FEB_29.getTime() - 1000));
    expect(await invoicesOf(subscriptionId)).toHaveLength(1);

    await h.runJob('billing.renewals', FEB_29);
    let sub = await subscriptionRow(subscriptionId);
    expect(sub).toMatchObject({ status: 'active', credits_remaining: 8 });
    expect(sub.current_period_start.toISOString()).toBe('2024-02-29T10:00:00.000Z');
    expect(sub.current_period_end.toISOString()).toBe('2024-03-31T10:00:00.000Z');
    let invoices = await invoicesOf(subscriptionId);
    expect(invoices).toHaveLength(2);
    expect(invoices[1]).toMatchObject({ status: 'paid', amount: 15000, attempt_count: 1, description: 'Unlimited (renewal)' });
    expect(invoices[1]!.period_end.toISOString()).toBe('2024-03-31T10:00:00.000Z');
    expect(await paymentsOf(invoices[1]!.id)).toMatchObject([{ status: 'succeeded', provider: 'fake', idempotency_key: `inv_${invoices[1]!.id}_a1` }]);

    // The same instant again, twice at once: already billed.
    await Promise.all([h.runJob('billing.renewals', FEB_29), h.runJob('billing.renewals', FEB_29)]);
    expect(await invoicesOf(subscriptionId)).toHaveLength(2);
    expect((await subscriptionRow(subscriptionId)).current_period_end.toISOString()).toBe('2024-03-31T10:00:00.000Z');
    const renewed = await events(owner.orgId, 'subscription.renewed');
    expect(renewed.map((e) => e.payload)).toEqual([{ subscriptionId, personId, periodEnd: '2024-03-31T10:00:00.000Z' }]);
    expect(await events(owner.orgId, 'invoice.paid')).toHaveLength(2);

    await h.runJob('billing.renewals', at('2024-03-31T10:00:00Z'));
    sub = await subscriptionRow(subscriptionId);
    expect(sub.current_period_end.toISOString()).toBe('2024-04-30T10:00:00.000Z');
    invoices = await invoicesOf(subscriptionId);
    expect(invoices.map((i) => i.status)).toEqual(['paid', 'paid', 'paid']);
  });

  it('two workers renewing at once bill one period', async () => {
    const { subscriptionId } = await monthlyMember();
    await Promise.all([h.runJob('billing.renewals', FEB_29), h.runJob('billing.renewals', FEB_29), h.runJob('billing.renewals', FEB_29)]);
    const invoices = await invoicesOf(subscriptionId);
    expect(invoices).toHaveLength(2);
    expect(await paymentsOf(invoices[1]!.id)).toHaveLength(1);
  });

  it('keeps charging the price the membership was sold at', async () => {
    const { owner, plan, subscriptionId } = await monthlyMember();
    await h.app.inject({ method: 'PATCH', url: `/v1/orgs/${owner.orgId}/plans/${plan.id}`, headers: owner.headers, payload: { priceAmount: 19900 } });
    await h.runJob('billing.renewals', FEB_29);
    expect((await invoicesOf(subscriptionId))[1]).toMatchObject({ status: 'paid', amount: 15000 });
  });

  it('leaves an open invoice for a membership paid outside OpenJim', async () => {
    const owner = await gym(null);
    const personId = await addPerson(owner.orgId);
    const plan = await createPlan(owner);
    const subscriptionId = (await sell(owner, personId, plan.id, { type: 'manual' })).json().subscription.id as string;
    await backdate(subscriptionId, JAN_31, FEB_29);

    await h.runJob('billing.renewals', FEB_29);
    expect(await subscriptionRow(subscriptionId)).toMatchObject({ status: 'active' });
    const [, invoice] = await invoicesOf(subscriptionId);
    expect(invoice).toMatchObject({ status: 'open', attempt_count: 0, next_attempt_at: null });
    expect(await events(owner.orgId, 'subscription.renewed')).toHaveLength(1);

    const open = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/invoices?status=open`, headers: owner.headers });
    expect(open.json().map((i: Json) => i.id)).toEqual([invoice!.id]);
    const all = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/invoices`, headers: owner.headers });
    expect(all.json()).toHaveLength(2);
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/invoices?status=nope`, headers: owner.headers })).statusCode).toBe(400);

    // Nothing to charge, so retrying is refused; staff mark it paid.
    expect((await post(owner, `/orgs/${owner.orgId}/invoices/${invoice!.id}/retry`)).statusCode).toBe(409);
    const paid = await post(owner, `/orgs/${owner.orgId}/invoices/${invoice!.id}/mark-paid`, { note: 'Bank transfer' });
    expect(paid.statusCode).toBe(200);
    expect(paid.json()).toMatchObject({ status: 'paid', payments: [{ provider: 'manual', status: 'succeeded', amount: 15000 }] });
    expect((await post(owner, `/orgs/${owner.orgId}/invoices/${invoice!.id}/mark-paid`)).statusCode).toBe(409);
    expect(await paymentsOf(invoice!.id)).toHaveLength(1);
  });
});

describe('failed renewals', () => {
  it('goes past due, retries after 3, 5 and 7 days, then writes the invoice off and cancels', async () => {
    expect(RETRY_SCHEDULE_DAYS).toEqual([3, 5, 7]);
    const { owner, personId, subscriptionId } = await monthlyMember();
    const bad = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.decline);
    await useMethod(subscriptionId, bad.id);

    await h.runJob('billing.renewals', FEB_29);
    expect(await subscriptionRow(subscriptionId)).toMatchObject({ status: 'past_due', ended_at: null });
    let [, invoice] = await invoicesOf(subscriptionId);
    expect(invoice).toMatchObject({ status: 'open', attempt_count: 1 });
    expect(invoice!.next_attempt_at).toEqual(days(FEB_29, 3));
    expect((await events(owner.orgId, 'invoice.payment_failed')).map((e) => e.payload)).toEqual([
      { invoiceId: invoice!.id, personId, reason: 'card_declined', attempt: 1, willRetry: true },
    ]);
    expect((await events(owner.orgId, 'subscription.past_due')).map((e) => e.payload)).toEqual([{ subscriptionId, personId, invoiceId: invoice!.id }]);
    expect(await events(owner.orgId, 'subscription.renewed')).toHaveLength(0);

    // A past-due membership is not renewed again, and nothing is retried early.
    await h.runJob('billing.renewals', days(FEB_29, 2));
    await h.runJob('billing.retries', new Date(days(FEB_29, 3).getTime() - 1000));
    expect(await invoicesOf(subscriptionId)).toHaveLength(2);
    expect(await paymentsOf(invoice!.id)).toHaveLength(1);

    let when = FEB_29;
    for (const [index, wait] of RETRY_SCHEDULE_DAYS.entries()) {
      when = days(when, wait);
      await h.runJob('billing.retries', when);
      await h.runJob('billing.retries', when);
      [, invoice] = await invoicesOf(subscriptionId);
      expect(invoice!.attempt_count).toBe(index + 2);
      const next = RETRY_SCHEDULE_DAYS[index + 1];
      if (next !== undefined) {
        expect(invoice).toMatchObject({ status: 'open' });
        expect(invoice!.next_attempt_at).toEqual(days(when, next));
        expect((await subscriptionRow(subscriptionId)).status).toBe('past_due');
      }
    }

    expect(invoice).toMatchObject({ status: 'uncollectible', attempt_count: 4, next_attempt_at: null, paid_at: null });
    const sub = await subscriptionRow(subscriptionId);
    expect(sub.status).toBe('canceled');
    expect(sub.ended_at).toEqual(when);
    const attempts = await paymentsOf(invoice!.id);
    expect(attempts.map((p) => p.status)).toEqual(['failed', 'failed', 'failed', 'failed']);
    expect(new Set(attempts.map((p) => p.idempotency_key)).size).toBe(4);

    const failures = (await events(owner.orgId, 'invoice.payment_failed')).map((e) => [e.payload.attempt, e.payload.willRetry]);
    expect(failures).toEqual([[1, true], [2, true], [3, true], [4, false]]);
    expect((await events(owner.orgId, 'invoice.uncollectible')).map((e) => e.payload)).toEqual([{ invoiceId: invoice!.id, personId }]);
    expect((await events(owner.orgId, 'subscription.ended')).map((e) => e.payload)).toEqual([{ subscriptionId, personId, reason: 'payment_failed' }]);
    expect(await events(owner.orgId, 'subscription.past_due')).toHaveLength(1);

    await h.runJob('billing.retries', days(when, 30));
    await h.runJob('billing.renewals', days(when, 30));
    expect(await paymentsOf(invoice!.id)).toHaveLength(4);
    expect(await invoicesOf(subscriptionId)).toHaveLength(2);
  });

  it('lets a member switch to a working card, which settles the overdue invoice at once', async () => {
    const { owner, personId, ok, subscriptionId } = await monthlyMember();
    const bad = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.expired);
    await useMethod(subscriptionId, bad.id);
    await h.runJob('billing.renewals', FEB_29);
    expect((await subscriptionRow(subscriptionId)).status).toBe('past_due');

    // Someone else's card cannot be used.
    const otherPerson = await addPerson(owner.orgId);
    const others = await saveMethod(owner, staffBase(owner, otherPerson), FAKE_METHODS.pending);
    const url = `/v1/orgs/${owner.orgId}/subscriptions/${subscriptionId}/payment-method`;
    const wrong = await h.app.inject({ method: 'PUT', url, headers: owner.headers, payload: { paymentMethodId: others.id } });
    expect(wrong.statusCode).toBe(404);

    const res = await h.app.inject({ method: 'PUT', url, headers: owner.headers, payload: { paymentMethodId: ok.id } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: subscriptionId, status: 'active' });
    const [, invoice] = await invoicesOf(subscriptionId);
    expect(invoice).toMatchObject({ status: 'paid', next_attempt_at: null });
    expect(await events(owner.orgId, 'subscription.recovered')).toHaveLength(1);
  });

  /** A membership that went past due on Feb 29, and what changing its card does. */
  async function overdue() {
    const m = await monthlyMember();
    const save = async (providerMethodId: string) => (await saveMethod(m.owner, staffBase(m.owner, m.personId), providerMethodId)).id as string;
    const [declining, poor] = [await save(FAKE_METHODS.decline), await save(FAKE_METHODS.insufficientFunds)];
    await rows('update subscriptions set payment_method_id = $2 where id = $1', [m.subscriptionId, declining]);
    await h.runJob('billing.renewals', FEB_29);
    const change = async (paymentMethodId: string) => {
      const url = `/v1/orgs/${m.owner.orgId}/subscriptions/${m.subscriptionId}/payment-method`;
      const res = await h.app.inject({ method: 'PUT', url, headers: m.owner.headers, payload: { paymentMethodId } });
      expect(res.statusCode).toBe(200);
      return res.json().status as string;
    };
    const invoice = async () => (await invoicesOf(m.subscriptionId))[1]!;
    const attempts = async () => paymentsOf((await invoice()).id);
    return { ...m, save, declining, poor, change, invoice, attempts };
  }

  it('keeps the retry schedule where it was, however many cards are tried and declined', async () => {
    const { owner, subscriptionId, declining, poor, change, invoice, attempts } = await overdue();
    for (const card of [poor, declining, poor, declining]) expect(await change(card)).toBe('past_due');
    expect(await invoice()).toMatchObject({ status: 'open', attempt_count: 5, next_attempt_at: days(FEB_29, 3) });
    expect((await events(owner.orgId, 'invoice.payment_failed')).map((e) => [e.payload.attempt, e.payload.willRetry])).toEqual([1, 2, 3, 4, 5].map((n) => [n, true]));

    // All three retries are still to come. Staff trying the charge by hand use one up, as ever.
    await h.runJob('billing.retries', days(FEB_29, 3));
    expect((await invoice()).next_attempt_at).toEqual(days(FEB_29, 8));
    await change(poor);
    expect((await invoice()).next_attempt_at).toEqual(days(FEB_29, 8));
    const before = Date.now();
    expect((await post(owner, `/orgs/${owner.orgId}/invoices/${(await invoice()).id}/retry`)).json()).toMatchObject({ status: 'open' });
    const { next_attempt_at: last } = await invoice();
    expect(last.getTime()).toBeGreaterThanOrEqual(before + 7 * DAY);
    expect(await change(declining)).toBe('past_due');
    await h.runJob('billing.retries', last);
    expect(await invoice()).toMatchObject({ status: 'uncollectible', attempt_count: 10 });
    expect((await subscriptionRow(subscriptionId)).status).toBe('canceled');
    const { id } = await invoice();
    expect((await attempts()).map((p) => p.idempotency_key)).toEqual(Array.from({ length: 10 }, (_, i) => `inv_${id}_a${i + 1}`));
  });

  it('keeps the schedule also when it takes days to learn that the new account did not pay, and charges nothing meanwhile', async () => {
    const { subscriptionId, save, change, invoice, attempts } = await overdue();
    expect(await change(await save(FAKE_METHODS.pending))).toBe('past_due');
    // A retry comes due while the bank debit is on its way.
    await h.runJob('billing.retries', days(FEB_29, 3));
    expect((await attempts()).map((p) => p.status)).toEqual(['failed', 'pending']);
    const [, debit] = await attempts();
    const { headers, rawBody } = h.fake.signWebhook([{ type: 'payment.failed', providerPaymentId: debit!.provider_payment_id, reason: 'insufficient_funds', retryable: true, metadata: {} }]);
    await h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/fake', headers: { 'content-type': 'application/json', ...(headers as Record<string, string>) }, payload: rawBody });
    expect(await invoice()).toMatchObject({ status: 'open', attempt_count: 2, next_attempt_at: days(FEB_29, 3) });
    expect((await subscriptionRow(subscriptionId)).status).toBe('past_due');
    await h.runJob('billing.retries', days(FEB_29, 4));
    expect(await attempts()).toHaveLength(3);
  });

  it('keeps the schedule also when the answer about the new card was lost', async () => {
    const { poor, change, invoice, attempts } = await overdue();
    expect(await losingTheAnswerOf(h.fake, 'charge', () => change(poor))).toBe('past_due');
    expect((await attempts()).map((p) => p.status)).toEqual(['failed', 'pending']);
    await rows("update payments set created_at = '2024-02-29' where invoice_id = $1 and status = 'pending'", [(await invoice()).id]);
    await h.runJob('billing.retries', days(FEB_29, 1));
    expect((await attempts()).map((p) => p.status)).toEqual(['failed', 'failed']);
    expect(await invoice()).toMatchObject({ status: 'open', attempt_count: 2, next_attempt_at: days(FEB_29, 3) });
  });

  it('lets two people in one gym save the same provider method, and hides a declined purchase from membership lists', async () => {
    const owner = await gym();
    const [a, b] = [await addPerson(owner.orgId), await addPerson(owner.orgId)];
    await saveMethod(owner, staffBase(owner, a), FAKE_METHODS.ok);
    await saveMethod(owner, staffBase(owner, b), FAKE_METHODS.ok);

    const plan = await createPlan(owner);
    const declining = await saveMethod(owner, staffBase(owner, a), FAKE_METHODS.decline);
    expect((await sell(owner, a, plan.id, { type: 'method', paymentMethodId: declining.id })).statusCode).toBe(402);
    const list = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/people/${a}/subscriptions`, headers: owner.headers });
    expect(list.json()).toEqual([]);
  });

  it('recovers when a retry succeeds', async () => {
    const { owner, personId, ok, subscriptionId } = await monthlyMember();
    const bad = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.expired);
    await useMethod(subscriptionId, bad.id);
    await h.runJob('billing.renewals', FEB_29);
    expect((await subscriptionRow(subscriptionId)).status).toBe('past_due');

    await useMethod(subscriptionId, ok.id);
    await h.runJob('billing.retries', days(FEB_29, 3));
    const sub = await subscriptionRow(subscriptionId);
    expect(sub).toMatchObject({ status: 'active', ended_at: null });
    expect(sub.current_period_end.toISOString()).toBe('2024-03-31T10:00:00.000Z');
    const [, invoice] = await invoicesOf(subscriptionId);
    expect(invoice).toMatchObject({ status: 'paid', attempt_count: 2, next_attempt_at: null });
    expect(invoice!.paid_at).toEqual(days(FEB_29, 3));
    expect((await paymentsOf(invoice!.id)).map((p) => p.status)).toEqual(['failed', 'succeeded']);
    expect((await events(owner.orgId, 'subscription.recovered')).map((e) => e.payload)).toEqual([{ subscriptionId, personId }]);
    expect(await events(owner.orgId, 'invoice.paid')).toHaveLength(2);
    expect(await events(owner.orgId, 'subscription.ended')).toHaveLength(0);

    await h.runJob('billing.retries', days(FEB_29, 30));
    expect(await paymentsOf(invoice!.id)).toHaveLength(2);
  });

  it('recovers when staff retry the charge or mark the invoice paid', async () => {
    const first = await monthlyMember();
    const bad = await saveMethod(first.owner, staffBase(first.owner, first.personId), FAKE_METHODS.decline);
    await useMethod(first.subscriptionId, bad.id);
    await h.runJob('billing.renewals', FEB_29);
    const [, invoice] = await invoicesOf(first.subscriptionId);
    const retryUrl = `/orgs/${first.owner.orgId}/invoices/${invoice!.id}/retry`;

    const coach = await addStaff(h, first.owner, 'Coach');
    expect((await post(coach, retryUrl)).statusCode).toBe(403);
    // Still the bad card: the attempt is recorded and the schedule moves on.
    const failed = await post(first.owner, retryUrl);
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toMatchObject({ status: 'open', attemptCount: 2, payments: [{ status: 'failed' }, { status: 'failed', failureReason: 'card_declined' }] });
    expect(failed.json().nextAttemptAt).not.toBeNull();

    await useMethod(first.subscriptionId, first.ok.id);
    const paid = await post(first.owner, retryUrl);
    expect(paid.json()).toMatchObject({ status: 'paid', attemptCount: 3, nextAttemptAt: null });
    expect((await subscriptionRow(first.subscriptionId)).status).toBe('active');
    expect(await events(first.owner.orgId, 'subscription.recovered')).toHaveLength(1);
    expect((await post(first.owner, retryUrl)).statusCode).toBe(409);

    const second = await monthlyMember();
    const bad2 = await saveMethod(second.owner, staffBase(second.owner, second.personId), FAKE_METHODS.decline);
    await useMethod(second.subscriptionId, bad2.id);
    await h.runJob('billing.renewals', FEB_29);
    const [, owed] = await invoicesOf(second.subscriptionId);
    const marked = await post(second.owner, `/orgs/${second.owner.orgId}/invoices/${owed!.id}/mark-paid`, { note: 'Paid cash at the desk' });
    expect(marked.json()).toMatchObject({ status: 'paid', nextAttemptAt: null, payments: [{ provider: 'fake', status: 'failed' }, { provider: 'manual', status: 'succeeded' }] });
    expect((await subscriptionRow(second.subscriptionId)).status).toBe('active');
    expect(await events(second.owner.orgId, 'subscription.recovered')).toHaveLength(1);
    await h.runJob('billing.retries', days(FEB_29, 30));
    expect(await paymentsOf(owed!.id)).toHaveLength(2);
  });

  it('finishes a charge whose outcome was never recorded, without charging twice', async () => {
    const { owner, subscriptionId } = await monthlyMember();
    // The provider goes down for one call: the charge is written down but its outcome is unknown.
    const charge = h.fake.charge.bind(h.fake);
    h.fake.charge = async () => {
      throw new Error('connection reset');
    };
    try {
      await h.runJob('billing.renewals', FEB_29);
    } finally {
      h.fake.charge = charge;
    }
    const [, invoice] = await invoicesOf(subscriptionId);
    expect(invoice).toMatchObject({ status: 'open', attempt_count: 1 });
    expect(await paymentsOf(invoice!.id)).toMatchObject([{ status: 'pending', provider_payment_id: null }]);
    expect((await subscriptionRow(subscriptionId)).status).toBe('active');

    // Too recent to be called interrupted; later it is replayed with the same key.
    await h.db.pool.query('update payments set created_at = $2 where invoice_id = $1', [invoice!.id, FEB_29]);
    await h.runJob('billing.retries', new Date(FEB_29.getTime() + 60_000));
    expect(await paymentsOf(invoice!.id)).toMatchObject([{ status: 'pending' }]);
    await h.runJob('billing.retries', new Date(FEB_29.getTime() + 10 * 60_000));
    expect((await invoicesOf(subscriptionId))[1]).toMatchObject({ status: 'paid', attempt_count: 1 });
    expect(await paymentsOf(invoice!.id)).toMatchObject([{ status: 'succeeded', idempotency_key: `inv_${invoice!.id}_a1` }]);
    expect(await events(owner.orgId, 'subscription.renewed')).toHaveLength(1);
  });
  it('answers 502 when the provider is unreachable during a purchase, then completes or drops the sale once it answers', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId, 'lead');
    const plan = await createPlan(owner);
    const card = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.ok);
    const charge = h.fake.charge.bind(h.fake);
    h.fake.charge = async () => {
      throw new Error('connection reset');
    };
    let res;
    try {
      res = await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: card.id });
    } finally {
      h.fake.charge = charge;
    }
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe('payment_provider_unavailable');

    // Until the outcome is known the membership admits nobody and nothing has been announced.
    const [sub] = await rows('select * from subscriptions where person_id = $1', [personId]);
    expect(sub).toMatchObject({ status: 'past_due' });
    expect(await personStatus(personId)).toBe('lead');
    expect(await events(owner.orgId, 'subscription.started')).toHaveLength(0);
    const [invoice] = await invoicesOf(sub!.id);

    const longAgo = at('2024-01-01T00:00:00Z');
    await h.db.pool.query('update payments set created_at = $2 where invoice_id = $1', [invoice!.id, longAgo]);
    await h.runJob('billing.retries', days(longAgo, 1));
    expect((await subscriptionRow(sub!.id)).status).toBe('active');
    expect((await invoicesOf(sub!.id))[0]).toMatchObject({ status: 'paid', attempt_count: 1 });
    expect(await paymentsOf(invoice!.id)).toMatchObject([{ status: 'succeeded' }]);
    expect(await personStatus(personId)).toBe('active');
    expect(await events(owner.orgId, 'subscription.started')).toHaveLength(1);
  });
});

describe('canceling', () => {
  it('ends a membership at the period end, unless the member changes their mind', async () => {
    const owner = await gym();
    const mia = await addMemberWithAccount(h, owner.orgId);
    const stranger = await addMemberWithAccount(h, owner.orgId);
    const plan = await createPlan(owner);
    const my = `/my/orgs/${owner.orgId}`;
    const card = await saveMethod(mia, `/v1${my}`, FAKE_METHODS.ok);
    const bought = await post(mia, `${my}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: card.id } });
    const subscriptionId = bought.json().subscription.id as string;
    await backdate(subscriptionId, JAN_31, FEB_29);
    const url = `${my}/subscriptions/${subscriptionId}`;

    expect((await post(stranger, `${url}/cancel`)).statusCode).toBe(404);
    expect((await post(mia, `${url}/cancel`, { atPeriodEnd: false })).statusCode).toBe(403);
    const scheduled = await post(mia, `${url}/cancel`);
    expect(scheduled.statusCode).toBe(200);
    expect(scheduled.json()).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    await post(mia, `${url}/cancel`);
    expect((await events(owner.orgId, 'subscription.cancel_scheduled')).map((e) => e.payload)).toEqual([
      { subscriptionId, personId: mia.personId, endsAt: '2024-02-29T10:00:00.000Z' },
    ]);

    expect((await post(stranger, `${url}/resume`)).statusCode).toBe(404);
    expect((await post(mia, `${url}/resume`)).json()).toMatchObject({ cancelAtPeriodEnd: false });
    expect(await events(owner.orgId, 'subscription.cancel_reverted')).toHaveLength(1);
    expect((await post(mia, `${url}/cancel`)).json().cancelAtPeriodEnd).toBe(true);

    await h.runJob('billing.renewals', FEB_29);
    const sub = await subscriptionRow(subscriptionId);
    expect(sub.status).toBe('canceled');
    expect(sub.ended_at).toEqual(FEB_29);
    expect(await invoicesOf(subscriptionId)).toHaveLength(1);
    expect((await events(owner.orgId, 'subscription.ended')).map((e) => e.payload)).toEqual([
      { subscriptionId, personId: mia.personId, reason: 'canceled' },
    ]);
    expect((await post(mia, `${url}/resume`)).statusCode).toBe(409);
    expect((await post(mia, `${url}/cancel`)).statusCode).toBe(409);
  });

  it('lets staff end a membership now, which stops its billing', async () => {
    const { owner, personId, subscriptionId } = await monthlyMember();
    const bad = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.decline);
    await useMethod(subscriptionId, bad.id);
    await h.runJob('billing.renewals', FEB_29);
    const coach = await addStaff(h, owner, 'Coach');
    const url = `/orgs/${owner.orgId}/subscriptions/${subscriptionId}`;

    expect((await post(coach, `${url}/cancel`, { atPeriodEnd: false })).statusCode).toBe(403);
    const scheduled = await post(owner, `${url}/cancel`, {});
    expect(scheduled.json()).toMatchObject({ status: 'past_due', cancelAtPeriodEnd: true });
    expect((await post(owner, `${url}/resume`)).json().cancelAtPeriodEnd).toBe(false);

    const ended = await post(owner, `${url}/cancel`, { atPeriodEnd: false });
    expect(ended.statusCode).toBe(200);
    expect(ended.json()).toMatchObject({ status: 'canceled' });
    expect(ended.json().endedAt).not.toBeNull();
    expect((await events(owner.orgId, 'subscription.ended')).map((e) => e.payload.reason)).toEqual(['canceled']);
    const [, owed] = await invoicesOf(subscriptionId);
    expect(owed).toMatchObject({ status: 'void', next_attempt_at: null });

    await h.runJob('billing.retries', days(FEB_29, 30));
    expect(await paymentsOf(owed!.id)).toHaveLength(1);
    expect((await post(owner, `${url}/cancel`, { atPeriodEnd: false })).statusCode).toBe(409);
  });

  /** An overdue membership whose card works again, and a transaction in which something else can be locked. */
  const dueForRetry = async () => {
    const m = await monthlyMember();
    const bad = await saveMethod(m.owner, staffBase(m.owner, m.personId), FAKE_METHODS.decline);
    const chargeTo = (methodId: string) => rows('update subscriptions set payment_method_id = $2 where id = $1', [m.subscriptionId, methodId]);
    await chargeTo(bad.id);
    await h.runJob('billing.renewals', FEB_29);
    await chargeTo(m.ok.id);
    const [, renewal] = await invoicesOf(m.subscriptionId);
    const cancel = () => post(m.owner, `/orgs/${m.owner.orgId}/subscriptions/${m.subscriptionId}/cancel`, { atPeriodEnd: false });
    const attempts = async () => (await paymentsOf(renewal!.id)).map((p) => p.status);
    const other = await h.db.pool.connect();
    await other.query('begin');
    const letGo = async () => {
      await other.query('commit');
      other.release();
    };
    return { ...m, cancel, attempts, other, letGo, invoice: async () => (await invoicesOf(m.subscriptionId))[1]!.status };
  };

  it('waits for a retry that is just starting, so that nobody pays for a membership that has ended', async () => {
    const { other, letGo, cancel, attempts, invoice } = await dueForRetry();
    const waiting = () => expect.poll(async () => (await rows("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'", [])).length);
    // Stops the retry between finding the invoice due and writing its payment down.
    await other.query('lock table payments in share mode');
    const retries = h.runJob('billing.retries', days(FEB_29, 3));
    await waiting().toBe(1);
    const canceling = cancel();
    await waiting().toBe(2);
    await letGo();
    await retries;

    // Whichever of the two is recorded first, the outcome of the payment or the cancellation, the invoice is not void.
    expect([200, 409]).toContain((await canceling).statusCode);
    expect(await attempts()).toEqual(['failed', 'succeeded']);
    expect(await invoice()).toBe('paid');
  });

  it('does not hold up the retry job, which passes over a membership somebody is changing until the next time', async () => {
    const { other, letGo, subscriptionId, attempts } = await dueForRetry();
    await other.query('select 1 from subscriptions where id = $1 for update', [subscriptionId]);
    await h.runJob('billing.retries', days(FEB_29, 3));
    expect(await attempts()).toEqual(['failed']);
    await letGo();
    await h.runJob('billing.retries', days(FEB_29, 3));
    expect(await attempts()).toEqual(['failed', 'succeeded']);
  });
});

describe('packs', () => {
  it('never renew and expire with their unused credits', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId);
    const pack = await createPlan(owner, { name: '10 pack', kind: 'pack', priceAmount: 18000, classCredits: 10, expiresAfterDays: 30, intervalUnit: undefined });
    const dropIn = await createPlan(owner, { name: 'Drop-in', kind: 'drop_in', priceAmount: 2500, classCredits: 1, intervalUnit: undefined });
    const card = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.ok);

    const sold = await sell(owner, personId, pack.id, { type: 'method', paymentMethodId: card.id });
    expect(sold.statusCode).toBe(201);
    const { subscription } = sold.json();
    expect(subscription).toMatchObject({ kind: 'pack', status: 'active', creditsRemaining: 10 });
    expect(Date.parse(subscription.currentPeriodEnd) - Date.parse(subscription.startedAt)).toBe(30 * DAY);
    const forever = (await sell(owner, personId, dropIn.id, { type: 'manual' })).json().subscription;
    expect(forever).toMatchObject({ kind: 'drop_in', currentPeriodEnd: null, creditsRemaining: 1 });

    // "Cancel at period end" means nothing for a pack.
    expect((await post(owner, `/orgs/${owner.orgId}/subscriptions/${subscription.id}/cancel`, {})).statusCode).toBe(409);

    await backdate(subscription.id, JAN_31, FEB_29);
    await h.runJob('billing.renewals', FEB_29);
    await h.runJob('billing.retries', FEB_29);
    expect(await subscriptionRow(subscription.id)).toMatchObject({ status: 'active', credits_remaining: 10 });
    expect(await invoicesOf(subscription.id)).toHaveLength(1);

    await h.runJob('billing.expirations', new Date(FEB_29.getTime() - 1000));
    expect((await subscriptionRow(subscription.id)).status).toBe('active');
    await h.runJob('billing.expirations', FEB_29);
    await h.runJob('billing.expirations', FEB_29);
    const expired = await subscriptionRow(subscription.id);
    expect(expired.status).toBe('expired');
    expect(expired.ended_at).toEqual(FEB_29);
    expect((await events(owner.orgId, 'subscription.ended')).map((e) => e.payload)).toEqual([
      { subscriptionId: subscription.id, personId, reason: 'expired' },
    ]);
    // A pack with no expiry is untouched.
    expect((await subscriptionRow(forever.id)).status).toBe('active');
  });

  it('does not expire a recurring membership', async () => {
    const { subscriptionId } = await monthlyMember();
    await h.runJob('billing.expirations', FEB_29);
    expect((await subscriptionRow(subscriptionId)).status).toBe('active');
  });
});

describe('refunds', () => {
  it('refunds part, then the rest, and never more than was paid', async () => {
    const owner = await gym();
    const coach = await addStaff(h, owner, 'Coach');
    const personId = await addPerson(owner.orgId);
    const plan = await createPlan(owner);
    const card = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.ok);
    const { invoice } = (await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: card.id })).json();
    const [payment] = await paymentsOf(invoice.id);
    const url = `/orgs/${owner.orgId}/payments/${payment!.id}/refund`;
    const refund = (body: object = {}, actor: Actor = owner) => post(actor, url, { requestId: randomUUID(), ...body });

    expect((await refund({}, coach)).statusCode).toBe(403);
    expect((await refund({ amount: 15001 })).statusCode).toBe(400);
    expect((await refund({ amount: 0 })).statusCode).toBe(400);

    const partial = await refund({ amount: 5000, reason: 'Missed two weeks' });
    expect(partial.statusCode).toBe(200);
    expect(partial.json()).toMatchObject({ id: payment!.id, status: 'succeeded', amount: 15000, refundedAmount: 5000 });
    expect((await refund({ amount: 10001 })).statusCode).toBe(400);
    const requestId = randomUUID();
    expect((await refund({ requestId, amount: 1000 })).statusCode).toBe(200);
    const changed = await refund({ requestId, amount: 100 });
    expect([changed.statusCode, changed.json().error.code]).toEqual([409, 'already_sent']);
    expect((await refund({ requestId, amount: 1000 })).json().refundedAmount).toBe(6000);

    const rest = await refund();
    expect(rest.json().refundedAmount).toBe(15000);
    const over = await refund({ amount: 1 });
    expect(over.statusCode).toBe(400);
    expect((await refund()).statusCode).toBe(400);

    expect((await events(owner.orgId, 'payment.refunded')).map((e) => e.payload)).toEqual([
      { paymentId: payment!.id, invoiceId: invoice.id, amount: 5000, taxAmount: 0, currency: 'USD' },
      { paymentId: payment!.id, invoiceId: invoice.id, amount: 1000, taxAmount: 0, currency: 'USD' },
      { paymentId: payment!.id, invoiceId: invoice.id, amount: 9000, taxAmount: 0, currency: 'USD' },
    ]);
    const stored = await rows('select amount, status, reason, provider from refunds where payment_id = $1 order by created_at', [payment!.id]);
    expect(stored).toMatchObject([
      { amount: 5000, status: 'succeeded', reason: 'Missed two weeks', provider: 'fake' },
      { amount: 1000, status: 'succeeded', reason: null },
      { amount: 9000, status: 'succeeded', reason: null },
    ]);
    expect((await paymentsOf(invoice.id))[0]!.refunded_amount).toBe(15000);
  });

  it('records the refund of a payment taken outside OpenJim, and refuses a payment that did not succeed', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId);
    const plan = await createPlan(owner);
    const { invoice } = (await sell(owner, personId, plan.id, { type: 'manual' })).json();
    const [cash] = await paymentsOf(invoice.id);
    const refunded = await post(owner, `/orgs/${owner.orgId}/payments/${cash!.id}/refund`, { requestId: randomUUID(), amount: 2500 });
    expect(refunded.json()).toMatchObject({ provider: 'manual', refundedAmount: 2500 });
    expect(await events(owner.orgId, 'payment.refunded')).toHaveLength(1);

    const other = await addPerson(owner.orgId);
    const bad = await saveMethod(owner, staffBase(owner, other), FAKE_METHODS.decline);
    expect((await sell(owner, other, plan.id, { type: 'method', paymentMethodId: bad.id })).statusCode).toBe(402);
    const [failed] = await rows("select id from payments where org_id = $1 and status = 'failed'", [owner.orgId]);
    expect((await post(owner, `/orgs/${owner.orgId}/payments/${failed!.id}/refund`, { requestId: randomUUID() })).statusCode).toBe(409);
    expect((await post(owner, `/orgs/${owner.orgId}/payments/${owner.orgId}/refund`, { requestId: randomUUID() })).statusCode).toBe(404);
  });
});

describe('provider webhooks', () => {
  function deliver(events: Parameters<Harness['fake']['signWebhook']>[0], tamper?: (headers: Record<string, string>) => void) {
    const signed = h.fake.signWebhook(events);
    const headers = { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) };
    tamper?.(headers);
    return h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/fake', headers, payload: signed.rawBody });
  }

  async function pendingPurchase() {
    const owner = await gym();
    const personId = await addPerson(owner.orgId, 'lead');
    const plan = await createPlan(owner);
    const bank = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.pending);
    const res = await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: bank.id });
    expect(res.statusCode).toBe(201);
    const { subscription, invoice } = res.json();
    const [payment] = await paymentsOf(invoice.id);
    return { owner, personId, subscription, invoice, payment: payment! };
  }

  const USD = (amount: number) => ({ amount, currency: 'USD' });

  it('settles a pending payment once, and rejects a bad signature', async () => {
    const { owner, personId, subscription, invoice, payment } = await pendingPurchase();
    // A bank debit starts the membership while the money is on its way.
    expect(subscription.status).toBe('active');
    expect(invoice).toMatchObject({ status: 'open', attemptCount: 1, paidAt: null });
    expect(payment).toMatchObject({ status: 'pending', provider: 'fake' });
    expect(await personStatus(personId)).toBe('active');
    expect(await events(owner.orgId, 'subscription.started')).toHaveLength(1);
    expect(await events(owner.orgId, 'invoice.paid')).toHaveLength(0);
    // Money in flight: neither staff shortcut applies.
    expect((await post(owner, `/orgs/${owner.orgId}/invoices/${invoice.id}/mark-paid`)).statusCode).toBe(409);
    expect((await post(owner, `/orgs/${owner.orgId}/invoices/${invoice.id}/retry`)).statusCode).toBe(409);

    const event = { type: 'payment.succeeded', providerPaymentId: payment.provider_payment_id, amount: USD(15000), metadata: {} } as const;
    const forged = await deliver([event], (headers) => (headers['x-fake-signature'] = '0'.repeat(64)));
    expect(forged.statusCode).toBe(400);
    expect((await deliver([event], (headers) => delete headers['x-fake-signature'])).statusCode).toBe(400);
    expect((await invoicesOf(subscription.id))[0]!.status).toBe('open');
    expect((await h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/nope', payload: '{}' })).statusCode).toBe(404);

    const ok = await deliver([event]);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ received: true });
    expect((await invoicesOf(subscription.id))[0]).toMatchObject({ status: 'paid' });
    expect((await paymentsOf(invoice.id))[0]!.status).toBe('succeeded');
    const settled = await events(owner.orgId);
    expect(settled.filter((e) => e.type === 'invoice.paid')).toHaveLength(1);

    // The provider delivers again, and later contradicts itself: nothing changes.
    expect((await deliver([event, event])).statusCode).toBe(200);
    await deliver([{ type: 'payment.failed', providerPaymentId: payment.provider_payment_id, reason: 'unknown', retryable: false, metadata: {} }]);
    expect(await events(owner.orgId)).toHaveLength(settled.length);
    expect((await subscriptionRow(subscription.id)).status).toBe('active');
    expect((await paymentsOf(invoice.id))[0]!.status).toBe('succeeded');
  });

  it('ends a membership whose first bank debit bounces', async () => {
    const { owner, personId, subscription, invoice, payment } = await pendingPurchase();
    const event = {
      type: 'payment.failed',
      providerPaymentId: payment.provider_payment_id,
      reason: 'insufficient_funds',
      retryable: true,
      metadata: {},
    } as const;
    expect((await deliver([event])).statusCode).toBe(200);
    await deliver([event]);

    expect((await subscriptionRow(subscription.id)).status).toBe('canceled');
    expect((await invoicesOf(subscription.id))[0]).toMatchObject({ status: 'void' });
    expect((await paymentsOf(invoice.id))[0]).toMatchObject({ status: 'failed', failure_reason: 'insufficient_funds' });
    expect((await events(owner.orgId, 'subscription.ended')).map((e) => e.payload)).toEqual([
      { subscriptionId: subscription.id, personId, reason: 'payment_failed' },
    ]);
    expect(await events(owner.orgId, 'invoice.payment_failed')).toHaveLength(1);
  });

  it('puts a renewal past due when its bank debit bounces, on the usual retry schedule', async () => {
    const { owner, subscription } = await pendingPurchase();
    await backdate(subscription.id, JAN_31, FEB_29);
    await h.runJob('billing.renewals', FEB_29);
    const [, renewal] = await invoicesOf(subscription.id);
    expect(renewal).toMatchObject({ status: 'open', attempt_count: 1, next_attempt_at: null });
    expect((await subscriptionRow(subscription.id)).status).toBe('active');
    expect(await events(owner.orgId, 'subscription.renewed')).toHaveLength(1);

    const [payment] = await paymentsOf(renewal!.id);
    const before = Date.now();
    await deliver([{ type: 'payment.failed', providerPaymentId: payment!.provider_payment_id, reason: 'insufficient_funds', retryable: true, metadata: {} }]);
    expect((await subscriptionRow(subscription.id)).status).toBe('past_due');
    const [, failed] = await invoicesOf(subscription.id);
    expect(failed!.status).toBe('open');
    expect(failed!.next_attempt_at.getTime()).toBeGreaterThanOrEqual(before + 3 * DAY);
    expect(await events(owner.orgId, 'subscription.past_due')).toHaveLength(1);
  });

  it('finds the payment by its metadata when the webhook overtakes the direct answer, and ignores a wrong amount', async () => {
    const { owner, subscription, invoice, payment } = await pendingPurchase();
    // Put the payment back to how it is before the provider's answer is recorded.
    await h.db.pool.query('update payments set provider_payment_id = null where id = $1', [payment.id]);
    const metadata = { orgId: owner.orgId, invoiceId: invoice.id, paymentId: payment.id };

    await deliver([{ type: 'payment.succeeded', providerPaymentId: 'pay_fake_early', amount: USD(100), metadata }]);
    expect((await paymentsOf(invoice.id))[0]).toMatchObject({ status: 'pending', provider_payment_id: null });

    await deliver([{ type: 'payment.succeeded', providerPaymentId: `pay_fake_early_${payment.id}`, amount: USD(15000), metadata }]);
    expect((await paymentsOf(invoice.id))[0]).toMatchObject({ status: 'succeeded', provider_payment_id: `pay_fake_early_${payment.id}` });
    expect((await invoicesOf(subscription.id))[0]!.status).toBe('paid');
    expect(await events(owner.orgId, 'invoice.paid')).toHaveLength(1);
  });

  it('records refunds made at the provider once, and ignores events it keeps no record of', async () => {
    const owner = await gym();
    const personId = await addPerson(owner.orgId);
    const plan = await createPlan(owner);
    const card = await saveMethod(owner, staffBase(owner, personId), FAKE_METHODS.ok);
    const { invoice } = (await sell(owner, personId, plan.id, { type: 'method', paymentMethodId: card.id })).json();
    const [payment] = await paymentsOf(invoice.id);
    const providerPaymentId = payment!.provider_payment_id as string;
    const refund = { type: 'refund.updated', providerRefundId: `re_dash_${payment!.id}`, providerPaymentId, status: 'succeeded', amount: USD(4000) } as const;

    expect((await deliver([refund])).statusCode).toBe(200);
    await deliver([refund]);
    expect((await paymentsOf(invoice.id))[0]!.refunded_amount).toBe(4000);
    expect(await events(owner.orgId, 'payment.refunded')).toHaveLength(1);

    // The provider later reports that refund as failed: the amount is refundable again.
    await deliver([{ ...refund, status: 'failed' }]);
    await deliver([{ ...refund, status: 'failed' }]);
    expect((await paymentsOf(invoice.id))[0]!.refunded_amount).toBe(0);

    const before = (await events(owner.orgId)).length;
    const ignored = await deliver([
      { type: 'dispute.opened', providerDisputeId: 'dp_1', providerPaymentId, amount: USD(15000) },
      { type: 'method.removed', providerMethodId: FAKE_METHODS.ok },
      { type: 'payment.succeeded', providerPaymentId: 'pay_fake_unknown', amount: USD(1), metadata: {} },
      { type: 'refund.updated', providerRefundId: 're_unknown', providerPaymentId: 'pay_fake_unknown', status: 'succeeded', amount: USD(1) },
    ]);
    expect(ignored.statusCode).toBe(200);
    expect(await events(owner.orgId)).toHaveLength(before);
    expect(await rows('select 1 from payment_methods where id = $1', [card.id])).toHaveLength(1);
  });
});

describe('api description', () => {
  it('documents the billing routes', async () => {
    const res = await h.app.inject({ url: '/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const paths = Object.keys(res.json().paths);
    for (const path of [
      '/v1/orgs/{orgId}/plans',
      '/v1/orgs/{orgId}/people/{personId}/subscriptions',
      '/v1/orgs/{orgId}/invoices/{invoiceId}/retry',
      '/v1/orgs/{orgId}/payments/{paymentId}/refund',
      '/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/cancel',
      '/v1/webhooks/payments/{provider}',
    ]) {
      expect(paths).toContain(path);
    }
  });
});

describe('tenancy', () => {
  it("answers 404 for another organization's billing records", async () => {
    const a = await gym();
    const personId = await addPerson(a.orgId);
    const plan = await createPlan(a);
    const card = await saveMethod(a, staffBase(a, personId), FAKE_METHODS.ok);
    const { subscription, invoice } = (await sell(a, personId, plan.id, { type: 'method', paymentMethodId: card.id })).json();
    const [payment] = await paymentsOf(invoice.id);

    const b = await gym();
    const bPerson = await addPerson(b.orgId);
    const at = `/orgs/${b.orgId}`;
    const get = async (path: string) => (await h.app.inject({ url: `/v1${path}`, headers: b.headers })).statusCode;

    expect(await get(`${at}/invoices/${invoice.id}`)).toBe(404);
    expect((await h.app.inject({ url: `/v1${at}/invoices`, headers: b.headers })).json()).toEqual([]);
    expect(await get(`${at}/people/${personId}/subscriptions`)).toBe(404);
    expect(await get(`${at}/people/${personId}/invoices`)).toBe(404);
    expect(await get(`${at}/people/${personId}/payment-methods`)).toBe(404);
    expect((await post(b, `${at}/subscriptions/${subscription.id}/cancel`, { atPeriodEnd: false })).statusCode).toBe(404);
    expect((await post(b, `${at}/subscriptions/${subscription.id}/resume`)).statusCode).toBe(404);
    expect((await post(b, `${at}/invoices/${invoice.id}/mark-paid`)).statusCode).toBe(404);
    expect((await post(b, `${at}/invoices/${invoice.id}/retry`)).statusCode).toBe(404);
    expect((await post(b, `${at}/payments/${payment!.id}/refund`, { requestId: randomUUID() })).statusCode).toBe(404);
    // B cannot sell A's plan or charge A's card, even to its own people.
    expect((await sell(b, bPerson, plan.id, { type: 'manual' })).statusCode).toBe(400);
    const bPlan = await createPlan(b);
    expect((await sell(b, bPerson, bPlan.id, { type: 'method', paymentMethodId: card.id })).statusCode).toBe(400);
    // And B has no way into A at all.
    expect(await get(`/orgs/${a.orgId}/invoices/${invoice.id}`)).toBe(404);

    expect(await subscriptionRow(subscription.id)).toMatchObject({ status: 'active' });
    expect((await paymentsOf(invoice.id))[0]!.refunded_amount).toBe(0);
    expect(await rows('select 1 from subscriptions where org_id = $1', [b.orgId])).toHaveLength(0);
  });
});
