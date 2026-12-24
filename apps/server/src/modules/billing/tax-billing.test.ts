import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, type Actor, type Harness } from '../../test/harness.js';
import { createInvoice } from './invoices.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

type Json = Record<string, any>;
const at = (iso: string) => new Date(iso);

async function call(actor: Actor, method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, payload?: object) {
  const res = await h.app.inject({ method, url: `/v1${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() as any };
}
async function made(actor: Actor, path: string, payload: object): Promise<Json> {
  const { status, body } = await call(actor, 'POST', path, payload);
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}
const rows = async (sql: string, params: unknown[]): Promise<Json[]> => (await h.db.pool.query(sql, params)).rows;

async function gym(timezone?: string) {
  const owner = await registerOwner(h);
  expect((await call(owner, 'PUT', `/orgs/${owner.orgId}/payment-provider`, { provider: 'fake' })).status).toBe(200);
  if (timezone) await made(owner, `/orgs/${owner.orgId}/locations`, { name: 'Main', timezone });
  return owner;
}
const addRate = (g: Actor, name: string, percentage: number, inclusive = false) => made(g, `/orgs/${g.orgId}/tax-rates`, { name, percentage, inclusive });
const addPlan = (g: Actor, body: object = {}) =>
  made(g, `/orgs/${g.orgId}/plans`, { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month', ...body });

async function memberWithCard(g: Actor) {
  const member = await addMemberWithAccount(h, g.orgId);
  const base = `/my/orgs/${g.orgId}/payment-methods`;
  const setup = await call(member, 'POST', `${base}/setup`, {});
  h.fake.attachMethod({ providerCustomerId: setup.body.data.customerId }, FAKE_METHODS.ok);
  return { ...member, methodId: (await made(member, base, { providerMethodId: FAKE_METHODS.ok })).id as string };
}
type CardMember = Awaited<ReturnType<typeof memberWithCard>>;

const buy = (member: CardMember, planId: string) =>
  made(member, `/my/orgs/${member.orgId}/subscriptions`, { requestId: randomUUID(), planId, payment: { type: 'method', paymentMethodId: member.methodId } });
const myInvoice = async (member: Actor, id: string) => (await call(member, 'GET', `/my/orgs/${member.orgId}/invoices/${id}`)).body;

/** Move a membership back in time, with the period its first invoice paid for. */
async function backdate(subscriptionId: string, start: Date, end: Date) {
  await rows('update subscriptions set started_at = $2, current_period_start = $2, current_period_end = $3 where id = $1', [subscriptionId, start, end]);
  await rows('update invoices set period_start = $2, period_end = $3 where subscription_id = $1', [subscriptionId, start, end]);
}

describe('tax rates', () => {
  it('are managed by people who may change the organization, and stay within it', async () => {
    const g = await gym();
    const desk = await addStaff(h, g, 'Front desk');
    const base = `/orgs/${g.orgId}/tax-rates`;
    const rate = await addRate(g, 'Sales tax', 8.875);
    expect(rate).toEqual({ id: rate.id, orgId: g.orgId, name: 'Sales tax', percentage: 8.875, inclusive: false, active: true });
    expect((await call(desk, 'GET', base)).body).toEqual([rate]);
    expect((await call(desk, 'POST', base, { name: 'X', percentage: 1, inclusive: true })).status).toBe(403);
    expect((await call(desk, 'PATCH', `${base}/${rate.id}`, { percentage: 1 })).status).toBe(403);
    expect((await call(g, 'POST', base, { name: 'sales tax', percentage: 1, inclusive: true })).body.error.message).toBe('There is already a tax rate with this name');
    for (const percentage of [-1, 100.5, 8.87501]) expect((await call(g, 'POST', base, { name: 'Bad', percentage, inclusive: false })).status).toBe(400);

    const other = await gym();
    expect((await call(other, 'GET', `/orgs/${other.orgId}/tax-rates`)).body).toEqual([]);
    expect((await call(other, 'PATCH', `/orgs/${other.orgId}/tax-rates/${rate.id}`, { percentage: 1 })).status).toBe(404);
    const stolen = await call(other, 'POST', `/orgs/${other.orgId}/plans`, { name: 'X', kind: 'recurring', intervalUnit: 'month', priceAmount: 1, taxRateId: rate.id });
    expect(stolen.body.error.message).toBe('Unknown or inactive tax rate');
  });

  it('cannot be retired while a plan uses them', async () => {
    const g = await gym();
    const rate = await addRate(g, 'VAT', 19, true);
    const plan = await addPlan(g, { taxRateId: rate.id });
    const url = `/orgs/${g.orgId}/tax-rates/${rate.id}`;
    expect(await call(g, 'PATCH', url, { active: false })).toMatchObject({
      status: 409,
      body: { error: { message: 'Choose another tax for these plans first: Unlimited' } },
    });
    expect((await call(g, 'PATCH', `/orgs/${g.orgId}/plans/${plan.id}`, { taxRateId: null })).body).toMatchObject({ tax: null, taxAmount: 0 });
    expect((await call(g, 'PATCH', url, { active: false })).body.active).toBe(false);
    expect((await call(g, 'PATCH', `/orgs/${g.orgId}/plans/${plan.id}`, { taxRateId: rate.id })).status).toBe(400);
  });
});

describe('selling with tax', () => {
  it('adds an exclusive tax to the price: on the plan, the charge, the invoice and the receipt', async () => {
    const g = await gym();
    const rate = await addRate(g, 'Sales tax', 8.875);
    const plan = await addPlan(g, { taxRateId: rate.id });
    const tax = { id: rate.id, name: 'Sales tax', percentage: 8.875, inclusive: false };
    expect(plan).toMatchObject({ priceAmount: 15000, tax, taxAmount: 1331, totalAmount: 16331 });

    const member = await memberWithCard(g);
    const { subscription, invoice } = await buy(member, plan.id);
    expect(subscription).toMatchObject({ priceAmount: 15000, renewalAmount: 16331 });
    expect(invoice).toMatchObject({ status: 'paid', amount: 16331, taxAmount: 1331 });
    const detail = await myInvoice(member, invoice.id);
    expect(detail.lines).toMatchObject([
      { id: detail.lines[0].id, kind: 'plan', planId: plan.id, description: 'Unlimited', quantity: 1, unitAmount: 15000, tax, taxAmount: 1331, amount: 16331 },
    ]);
    expect(detail.payments).toMatchObject([{ status: 'succeeded', amount: 16331, refundedTaxAmount: 0 }]);

    await h.processEvents(g.orgId);
    const [receipt] = await rows("select subject, body_text from messages where org_id = $1 and template_key = 'billing.receipt'", [g.orgId]);
    expect(receipt!.subject).toContain('$163.31');
    expect(receipt!.body_text).toContain('Includes $13.31 Sales tax (8.875%)');

    // Nobody else's invoice.
    const other = await addMemberWithAccount(h, g.orgId);
    expect((await call(other, 'GET', `/my/orgs/${g.orgId}/invoices/${invoice.id}`)).status).toBe(404);
  });

  it('finds an inclusive tax inside the price', async () => {
    const g = await gym();
    const rate = await addRate(g, 'VAT', 19, true);
    const plan = await addPlan(g, { taxRateId: rate.id, priceAmount: 11900 });
    expect(plan).toMatchObject({ taxAmount: 1900, totalAmount: 11900 });
    const member = await memberWithCard(g);
    const { invoice } = await buy(member, plan.id);
    expect(invoice).toMatchObject({ amount: 11900, taxAmount: 1900 });
    expect((await myInvoice(member, invoice.id)).lines[0]).toMatchObject({ unitAmount: 11900, taxAmount: 1900, amount: 11900, tax: { inclusive: true } });
  });

  it('says nothing about tax where there is none', async () => {
    const g = await gym();
    const member = await memberWithCard(g);
    const { invoice } = await buy(member, (await addPlan(g)).id);
    expect((await myInvoice(member, invoice.id)).lines).toMatchObject([{ tax: null, taxAmount: 0, amount: 15000 }]);
    await h.processEvents(g.orgId);
    const [receipt] = await rows("select body_text, body_html from messages where org_id = $1 and template_key = 'billing.receipt'", [g.orgId]);
    expect(receipt!.body_text).not.toMatch(/tax|\n{3}/i);
    expect(receipt!.body_html).not.toContain('<p style="margin:0 0 16px"></p>');
  });

  it('renews at the agreed price with the rate of the day, and leaves old invoices as they were', async () => {
    const g = await gym();
    const rate = await addRate(g, 'Sales tax', 5);
    const plan = await addPlan(g, { taxRateId: rate.id });
    const member = await memberWithCard(g);
    const { subscription, invoice } = await buy(member, plan.id);
    await backdate(subscription.id, at('2024-01-31T10:00:00Z'), at('2024-02-29T10:00:00Z'));
    await call(g, 'PATCH', `/orgs/${g.orgId}/plans/${plan.id}`, { priceAmount: 20000 });
    await call(g, 'PATCH', `/orgs/${g.orgId}/tax-rates/${rate.id}`, { name: 'State tax', percentage: 10 });

    await h.runJob('billing.renewals', at('2024-02-29T10:00:00Z'));
    const all = (await call(member, 'GET', `/my/orgs/${g.orgId}/invoices`)).body as Json[];
    const renewal = all.find((i) => i.id !== invoice.id)!;
    expect(renewal).toMatchObject({ status: 'paid', amount: 16500, taxAmount: 1500 });
    expect((await myInvoice(member, renewal.id)).lines).toMatchObject([
      { description: 'Unlimited (renewal)', unitAmount: 15000, tax: { name: 'State tax', percentage: 10 } },
    ]);
    expect(await myInvoice(member, invoice.id)).toMatchObject({ amount: 15750, lines: [{ tax: { name: 'Sales tax', percentage: 5 }, taxAmount: 750 }] });
    expect((await call(member, 'GET', `/my/orgs/${g.orgId}/subscriptions`)).body[0].renewalAmount).toBe(16500);
    await call(member, 'POST', `/my/orgs/${g.orgId}/subscriptions/${subscription.id}/cancel`, {});
    expect((await call(member, 'GET', `/my/orgs/${g.orgId}/subscriptions`)).body[0].renewalAmount).toBeNull();
  });
});

describe('refunds with tax', () => {
  async function paidInvoice() {
    const g = await gym();
    const rate = await addRate(g, 'Sales tax', 8.875);
    const member = await memberWithCard(g);
    const { invoice } = await buy(member, (await addPlan(g, { taxRateId: rate.id })).id);
    const [payment] = await rows('select * from payments where invoice_id = $1', [invoice.id]);
    const refund = (amount?: number) => call(g, 'POST', `/orgs/${g.orgId}/payments/${payment!.id}/refund`, { requestId: randomUUID(), ...(amount === undefined ? {} : { amount }) });
    return { g, member, invoice, payment: payment!, refund };
  }

  it('give back tax in proportion, and exactly the invoice tax in the end', async () => {
    const { g, member, invoice, refund } = await paidInvoice();
    const taxes = [];
    for (const amount of [5000, 5000, undefined]) taxes.push((await refund(amount)).body.refundedTaxAmount);
    expect(taxes).toEqual([408, 815, 1331]);
    expect((await myInvoice(member, invoice.id)).payments).toMatchObject([{ refundedAmount: 16331, refundedTaxAmount: 1331 }]);

    await h.processEvents(g.orgId);
    const messages = await rows("select body_text from messages where org_id = $1 and template_key = 'billing.refund' order by created_at", [g.orgId]);
    expect(messages.some((m) => m.body_text.includes('Includes $4.08 tax'))).toBe(true);
  });

  it('do so for refunds made at the provider, and take the tax back when one is rejected', async () => {
    const { payment, invoice, member, refund } = await paidInvoice();
    const deliver = (status: 'succeeded' | 'failed') => {
      const signed = h.fake.signWebhook([
        { type: 'refund.updated', providerRefundId: `re_${payment.id}`, providerPaymentId: payment.provider_payment_id, status, amount: { amount: 8000, currency: 'USD' } },
      ]);
      const headers = { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) };
      return h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/fake', headers, payload: signed.rawBody });
    };
    const returned = async () => (await myInvoice(member, invoice.id)).payments[0].refundedTaxAmount;
    await deliver('succeeded');
    expect(await returned()).toBe(652);
    await deliver('failed');
    expect(await returned()).toBe(0);
    expect((await refund()).body).toMatchObject({ refundedAmount: 16331, refundedTaxAmount: 1331 });
  });
});

describe('invoice lines', () => {
  it('add up to the invoice, with several lines taxed differently and one that is a credit', async () => {
    const g = await gym();
    const member = await addMemberWithAccount(h, g.orgId);
    const rate = async (name: string, percentage: number, inclusive: boolean) => {
      const { id } = await addRate(g, name, percentage, inclusive);
      return { id, orgId: g.orgId, name, ratePpm: percentage * 10_000, inclusive, active: true, createdAt: new Date() };
    };
    const [added, included] = [await rate('Added', 7.25, false), await rate('Included', 20, true)];
    const invoice = await h.db.withOrg(g.orgId, (tx) =>
      createInvoice(tx, {
        orgId: g.orgId, personId: member.personId, subscriptionId: null, description: 'Shop', currency: 'USD', periodStart: null, periodEnd: null,
        sales: [
          { item: { kind: 'product' }, description: 'T-shirt', quantity: 3, unitAmount: 1999, taxRate: added },
          { item: { kind: 'product' }, description: 'Water', quantity: 1, unitAmount: 250, taxRate: included },
          { item: { kind: 'fee' }, description: 'Goodwill', quantity: 1, unitAmount: -1000, taxRate: added },
        ],
      }),
    );
    // 5997 + 435 (434.78 on the whole line, not 3 × 145), 250 containing 42, −1000 − 73 (72.5).
    expect(invoice).toMatchObject({ amount: 6432 + 250 - 1073, taxAmount: 435 + 42 - 73 });
  });

  it('are enforced by the database and cannot be rewritten', async () => {
    const g = await gym();
    const member = await memberWithCard(g);
    const { invoice } = await buy(member, (await addPlan(g)).id);
    await expect(rows('update invoices set amount = amount + 1 where id = $1', [invoice.id])).rejects.toThrow('does not equal the sum of its lines');
    await expect(rows('delete from invoice_lines where invoice_id = $1', [invoice.id])).rejects.toThrow('does not equal the sum of its lines');
    await expect(rows("insert into invoices (org_id, person_id, status, description, amount, currency) values ($1, $2, 'open', 'Bare', 5, 'USD')", [g.orgId, member.personId])).rejects.toThrow('does not equal');
    const asTenant = (statement: string) =>
      h.db.withOrg(g.orgId, async (tx) => tx.execute(statement)).then(
        () => 'allowed',
        (err: { cause?: { message?: string } }) => err.cause?.message,
      );
    expect(await asTenant("update invoice_lines set description = 'x'")).toMatch('permission denied');
    expect(await asTenant('delete from invoice_lines')).toMatch('permission denied');
  });
});

describe("billing days in the gym's time zone", () => {
  it('renew on the same local date and time all year, through month ends and clock changes', async () => {
    const g = await gym('America/New_York');
    const member = await memberWithCard(g);
    const { subscription } = await buy(member, (await addPlan(g)).id);
    expect(subscription.timezone).toBe('America/New_York');
    // Bought on January 31 at 8 pm in New York, when it was already February 1 in UTC.
    const [stored] = await rows('select billing_timezone from subscriptions where id = $1', [subscription.id]);
    expect(stored!.billing_timezone).toBe('America/New_York');
    await backdate(subscription.id, at('2023-02-01T01:00:00Z'), at('2023-03-01T01:00:00Z'));

    const ends = [];
    // A gym that moves its clocks (or adds a location) does not move anyone's billing day.
    await rows("update locations set timezone = 'Asia/Tokyo' where org_id = $1", [g.orgId]);
    for (const due of ['2023-03-01T01:00:00Z', '2023-04-01T00:00:00Z', '2023-05-01T00:00:00Z']) {
      await h.runJob('billing.renewals', new Date(at(due).getTime() - 1000));
      await h.runJob('billing.renewals', at(due));
      ends.push((await rows('select current_period_end from subscriptions where id = $1', [subscription.id]))[0]!.current_period_end.toISOString());
    }
    // March 31, April 30 and May 31 at 8 pm there.
    expect(ends).toEqual(['2023-04-01T00:00:00.000Z', '2023-05-01T00:00:00.000Z', '2023-06-01T00:00:00.000Z']);
    expect(await rows('select 1 from invoices where subscription_id = $1', [subscription.id])).toHaveLength(4);
  });

  it('leave memberships sold before on the UTC calendar they started on, so none is charged twice', async () => {
    const g = await gym('America/New_York');
    const member = await memberWithCard(g);
    const { subscription } = await buy(member, (await addPlan(g)).id);
    // As an older version sold it: January 30, 7:30 pm in New York, counted in UTC from the 31st.
    await rows("update subscriptions set billing_timezone = 'UTC' where id = $1", [subscription.id]);
    await backdate(subscription.id, at('2023-01-31T00:30:00Z'), at('2023-02-28T00:30:00Z'));
    await h.runJob('billing.renewals', at('2023-02-28T00:30:00Z'));
    await h.runJob('billing.renewals', at('2023-03-02T00:00:00Z'));
    const invoices = await rows('select period_end from invoices where subscription_id = $1 order by period_start', [subscription.id]);
    expect(invoices.map((i) => i.period_end.toISOString())).toEqual(['2023-02-28T00:30:00.000Z', '2023-03-31T00:30:00.000Z']);
  });

  it('count the days of a pack there too', async () => {
    const g = await gym('America/New_York');
    const member = await memberWithCard(g);
    const pack = await addPlan(g, { name: 'Pack', kind: 'pack', classCredits: 10, expiresAfterDays: 200 });
    const { subscription } = await buy(member, pack.id);
    const local = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York' });
    expect(local(subscription.currentPeriodEnd)).toBe(local(subscription.startedAt));
  });
});
