import { randomUUID } from 'node:crypto';
import { memberCode } from '@openjim/checkin-code';
import { FAKE_METHODS, FAKE_READERS, type PaymentEvent } from '@openjim/provider-kit';
import { describe, expect, it } from 'vitest';
import { addMemberWithAccount, harnessForFile, eventsOf } from '../../test/harness.js';
import { losingTheAnswerOf } from '../../test/outages.js';
import { openShop, type Shop } from '../../test/shop.js';
import { spread } from './cart.js';

const h = harnessForFile();

type Json = Record<string, any>;
const MINUTE = 60_000;
const DAY = 86_400_000;
const later = (ms: number, from = new Date()) => new Date(from.getTime() + ms);
const message = (res: { json(): any }) => res.json().error.message as string;

/** A shop with one thing on the shelf, and a member. */
async function shopWithWater(stock = 10, body: Json = {}) {
  const shop = await openShop(h);
  const variantId = (await shop.product({ name: 'Water', ...body }, stock)).variants[0].id as string;
  const mia = await addMemberWithAccount(h, shop.orgId);
  const one = { lines: [{ variantId, quantity: 1 }] };
  const detail = (saleId: string): Promise<Json> => shop.ok('GET', `/sales/${saleId}`);
  const invoice = async (saleId: string): Promise<Json> => shop.ok('GET', `/invoices/${(await detail(saleId)).invoiceId}`);
  const events = (type: string) => eventsOf(h, shop.orgId, type);
  const latest = async () => (await shop.ok('GET', '/sales'))[0] as Json;
  return { ...shop, variantId, mia, one, detail, invoice, events, latest, left: () => shop.onHand(variantId) };
}

/** Give someone a monthly membership charged to this method. */
async function membership(shop: Shop, personId: string, providerMethodId: string = FAKE_METHODS.ok) {
  const plan = await shop.ok('POST', '/plans', { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month' });
  const methodId = await shop.saveMethod(personId, providerMethodId);
  const { subscription } = await shop.ok('POST', `/people/${personId}/subscriptions`, {
    requestId: randomUUID(),
    planId: plan.id,
    payment: { type: 'method', paymentMethodId: methodId },
  });
  return { methodId, subscriptionId: subscription.id as string, renewsAt: new Date(subscription.currentPeriodEnd) };
}

/** The payment provider reports something. */
const deliver = (event: PaymentEvent) => {
  const { headers, rawBody } = h.fake.signWebhook([event]);
  return h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/fake', headers: { 'content-type': 'application/json', ...(headers as Record<string, string>) }, payload: rawBody });
};

describe('what a cart costs', () => {
  it('shares a discount without losing or inventing a cent', () => {
    expect(spread(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(spread(5, [0, 3, 7])).toEqual([0, 2, 3]);
    expect(spread(10, [3, 7])).toEqual([3, 7]);
    expect(spread(0, [0, 0])).toEqual([0, 0]);
    for (let i = 0; i < 200; i++) {
      const sizes = Array.from({ length: 1 + (i % 7) }, (_, k) => (i * 7919 + k * 104729) % 5000);
      const total = sizes.reduce((a, b) => a + b, 0);
      const amount = total ? (i * 611953) % (total + 1) : 0;
      const shares = spread(amount, sizes);
      expect(shares.reduce((a, b) => a + b, 0)).toBe(amount);
      expect(shares.every((s, k) => s >= 0 && s <= sizes[k]!)).toBe(true);
    }
  });

  it('takes tax on what is left after discounts, per line and per sale', async () => {
    const shop = await openShop(h);
    const tax = await shop.ok('POST', '/tax-rates', { name: 'Sales tax', percentage: 10, inclusive: false });
    const shirt = (await shop.product({ name: 'T-shirt', variants: [{ size: 'M', color: 'black', priceAmount: 3000, taxRateId: tax.id }] }, 1)).variants[0].id;
    const water = (await shop.product({ name: 'Water' }, 5)).variants[0].id;
    const cart = {
      lines: [{ variantId: shirt, quantity: 1, discount: { amount: 1000, reason: 'Last season' } }, { variantId: water, quantity: 2 }],
      discount: { amount: 300, reason: 'Birthday' },
    };
    expect(await shop.ok('POST', '/till/quote', { locationId: shop.locationId, personId: null, ...cart })).toEqual({
      lines: [
        { variantId: shirt, name: 'T-shirt (M, black)', quantity: 1, listedAmount: 3000, discountAmount: 1200, amount: 1980, onlyLeft: null },
        { variantId: water, name: 'Water', quantity: 2, listedAmount: 1000, discountAmount: 100, amount: 900, onlyLeft: null },
      ],
      discountAmount: 1300,
      taxAmount: 180,
      amount: 2880,
      currency: 'USD',
    });
    const sale = await shop.sold(cart);
    expect(sale).toMatchObject({ status: 'paid', paidWith: 'cash', amount: 2880, taxAmount: 180, person: null, soldBy: 'Olive Owner', description: 'T-shirt (M, black) and 1 more' });
    const invoice = await shop.ok('GET', `/invoices/${sale.invoiceId}`);
    expect(invoice).toMatchObject({ personId: null, status: 'paid', saleId: sale.id, amount: 2880, payments: [{ tender: 'cash', amount: 2880 }] });
    expect(invoice.lines).toMatchObject([
      { kind: 'product', variantId: shirt, unitAmount: 3000, discountAmount: 1200, discountReason: 'Last season; Birthday', taxAmount: 180, amount: 1980, returnedQuantity: 0 },
      { variantId: water, quantity: 2, discountReason: 'Birthday', amount: 900 },
    ]);
  });

  it('refuses what makes no sense, and prices nobody was told', async () => {
    const { variantId, call, buy, product, rows, locationId, left, ok } = await shopWithWater();
    const lines = [{ variantId, quantity: 1 }];
    const quoted = async (cart: object) => {
      const res = await call('POST', '/till/quote', { locationId, personId: null, lines, ...cart });
      return [res.statusCode, message(res)];
    };
    const reason = 'x';
    expect(await quoted({ discount: { amount: 501, reason } })).toEqual([400, 'A discount cannot be more than the price']);
    expect(await quoted({ lines: [{ ...lines[0], discount: { amount: 501, reason } }] })).toEqual([400, 'A discount cannot be more than the price']);
    expect(await quoted({ lines: [{ variantId: randomUUID(), quantity: 1 }] })).toEqual([400, 'Unknown product']);
    const gold = (await product({ name: 'Gold', variants: [{ priceAmount: 90_000_000 }] })).variants[0].id;
    expect(await quoted({ lines: [{ variantId: gold, quantity: 2 }] })).toEqual([400, 'This is more than one sale can be. Split it up']);
    const euro = await product({ name: 'Euro' });
    await rows("update products set currency = 'EUR' where id = $1", [euro.id]);
    expect(await quoted({ lines: [...lines, { variantId: euro.variants[0].id, quantity: 1 }] })).toEqual([400, 'Sell products in different currencies separately']);
    await ok('PUT', `/products/${euro.id}`, { name: 'Euro', active: false, variants: euro.variants });
    expect(await quoted({ lines: [{ variantId: euro.variants[0].id, quantity: 1 }] })).toEqual([409, 'Euro is no longer sold']);

    const changed = await buy({ lines }, { type: 'cash' }, { expectedAmount: 400 });
    expect([changed.statusCode, message(changed)]).toEqual([409, 'A price has changed. Look at the total again before you take the payment']);
    expect(await left()).toBe(10);
  });
});

describe('selling', () => {
  it('takes cash or a card on a terminal OpenJim does not know, from a member or a walk-in', async () => {
    const { sold, one, mia, left, detail, events } = await shopWithWater();
    const walkIn = await sold(one);
    const member = await sold({ ...one, personId: mia.personId }, { type: 'terminal', note: 'Slip 12' });
    expect(walkIn).toMatchObject({ status: 'paid', paidWith: 'cash', person: null });
    expect(member).toMatchObject({ status: 'paid', paidWith: 'terminal', person: { id: mia.personId, name: 'Mia Member' }, problem: null });
    expect(await left()).toBe(8);
    expect(await events('sale.created')).toHaveLength(2);
    expect(await events('invoice.paid')).toMatchObject([{ personId: null }, { personId: mia.personId }]);
    expect((await detail(member.id)).lines[0]).toMatchObject({ quantity: 1, refundableAmount: 500 });

    // Members see it with their other invoices, and nobody else's.
    const my = (path: string) => h.app.inject({ url: `/v1/my/orgs/${mia.orgId}/invoices${path}`, headers: mia.headers });
    expect((await my('')).json()).toMatchObject([{ id: member.invoiceId, description: 'Water', amount: 500 }]);
    expect((await my(`/${member.invoiceId}`)).json().lines).toMatchObject([{ description: 'Water', amount: 500 }]);
    expect((await my(`/${walkIn.invoiceId}`)).statusCode).toBe(404);
  });

  it('gives away what costs nothing, without a payment', async () => {
    const { sold, variantId, left } = await shopWithWater();
    const free = await sold({ lines: [{ variantId, quantity: 1, discount: { amount: 500, reason: 'Prize' } }] });
    expect(free).toMatchObject({ status: 'paid', amount: 0, paidWith: null });
    expect(await left()).toBe(9);
  });

  it('never sells the last one twice, however many tills try at once', async () => {
    const { buy, one, left, ok } = await shopWithWater(1);
    const tried = await Promise.all(Array.from({ length: 6 }, () => buy(one)));
    expect(tried.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    expect(message(tried.find((r) => r.statusCode === 409)!)).toBe('Water is out of stock');
    expect(await left()).toBe(0);
    expect(await ok('GET', '/sales')).toHaveLength(1);
    // Nothing is left of the refused ones, not even an invoice.
    expect(await ok('GET', '/invoices')).toHaveLength(1);
  });

  it('counts the same product on two lines together, and says how many are left', async () => {
    const { buy, call, variantId, locationId, left } = await shopWithWater(3);
    const lines = [{ variantId, quantity: 2 }, { variantId, quantity: 2 }];
    const res = await buy({ lines });
    expect([res.statusCode, message(res)]).toEqual([409, 'Only 1 left of Water']);
    expect((await call('POST', '/till/quote', { locationId, personId: null, lines })).json().lines).toMatchObject([{ onlyLeft: 3 }, { onlyLeft: 3 }]);
    expect(await left()).toBe(3);
  });

  it('oversells only what may be oversold', async () => {
    const { buy, sold, one, left, ok, locationId } = await shopWithWater(1, { allowOversell: true });
    expect((await Promise.all([buy(one), buy(one), buy(one)])).map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(await left()).toBe(-2);
    await sold(one);
    expect((await ok('GET', `/till?locationId=${locationId}`)).items[0]).toMatchObject({ onHand: -3, allowOversell: true });
  });

  it('does not lock up when carts name the same products in a different order', async () => {
    const { product, variantId, buy, onHand } = await shopWithWater(40);
    const bar = (await product({ name: 'Bar' }, 40)).variants[0].id as string;
    const there = [{ variantId, quantity: 1 }, { variantId: bar, quantity: 1 }];
    const tried = await Promise.all(Array.from({ length: 16 }, (_, i) => buy({ lines: i % 2 ? there : [...there].reverse() })));
    expect(new Set(tried.map((r) => r.statusCode))).toEqual(new Set([201]));
    expect([await onHand(variantId), await onHand(bar)]).toEqual([24, 24]);
  });

  it('answers a repeated request with the first sale, also when both arrive together', async () => {
    const { buy, one, left, product } = await shopWithWater();
    const requestId = randomUUID();
    const sent = await Promise.all([1, 2, 3].map(() => buy(one, { type: 'cash' }, { requestId })));
    expect(sent.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(sent.map((r) => r.json().id)).size).toBe(1);
    expect(await left()).toBe(9);
    const bar = (await product({ name: 'Bar', variants: [{ priceAmount: 100 }] }, 1)).variants[0].id;
    const variantId = one.lines[0]!.variantId;
    const changed = [
      buy({ lines: [{ variantId: bar, quantity: 1 }] }, { type: 'cash' }, { requestId }),
      buy({ lines: [{ variantId: bar, quantity: 5 }] }, { type: 'cash' }, { requestId }), // As much money.
      buy({ lines: [{ variantId, quantity: 2 }] }, { type: 'cash' }, { requestId }),
      buy(one, { type: 'terminal' }, { requestId }),
    ];
    for (const res of await Promise.all(changed)) expect([res.statusCode, res.json().error.code]).toEqual([409, 'already_sent']);
  });
});

describe('a stored method', () => {
  it('is charged at once; a decline sells nothing and puts the stock back', async () => {
    const { sold, buy, one, mia, saveMethod, left, latest, detail, events, orgId } = await shopWithWater();
    const good = await saveMethod(mia.personId, FAKE_METHODS.ok);
    const bad = await saveMethod(mia.personId, FAKE_METHODS.insufficientFunds);
    const cart = { ...one, personId: mia.personId };
    expect(await sold(cart, { type: 'method', paymentMethodId: good })).toMatchObject({ status: 'paid', paidWith: 'method' });

    const requestId = randomUUID();
    const refused = await buy(cart, { type: 'method', paymentMethodId: bad }, { requestId });
    expect([refused.statusCode, message(refused)]).toEqual([402, 'The payment was declined: insufficient funds']);
    expect((await buy(cart, { type: 'method', paymentMethodId: bad }, { requestId })).statusCode).toBe(402);
    expect(await left()).toBe(9);
    expect(await detail((await latest()).id)).toMatchObject({ status: 'void', problem: 'The payment was declined: insufficient funds' });
    expect(await events('sale.voided')).toHaveLength(1);

    // The buyer was standing there: only the receipt of what was sold is news.
    await h.processEvents(orgId);
    await h.deliverMessages(orgId);
    expect(h.email.sent.map((m) => m.input).filter((m) => m.to.address === mia.email).map((m) => m.subject)).toEqual([expect.stringContaining('$5.00')]);
  });

  it('has to belong to the buyer', async () => {
    const { buy, one, mia, saveMethod, orgId, left } = await shopWithWater();
    const other = await addMemberWithAccount(h, orgId);
    const theirs = { type: 'method', paymentMethodId: await saveMethod(other.personId, FAKE_METHODS.ok) };
    expect((await buy({ ...one, personId: mia.personId }, theirs)).statusCode).toBe(400);
    expect((await buy(one, theirs)).statusCode).toBe(400);
    expect((await buy({ ...one, personId: randomUUID() }, theirs)).statusCode).toBe(404);
    expect(await left()).toBe(10);
  });

  it('of whoever pays for the family can be charged too, and the receipt goes to them', async () => {
    const { ok, sold, buy, one, mia, saveMethod, orgId, locationId } = await shopWithWater();
    const paymentMethodId = await saveMethod(mia.personId, FAKE_METHODS.ok);
    const family = await ok('POST', '/families', { personId: mia.personId, role: 'guardian', with: { newPerson: { firstName: 'Kim', lastName: 'Lee' }, role: 'child' } });
    const kim = family.people.find((p: Json) => p.role === 'child').personId;
    const charge = () => buy({ ...one, personId: kim }, { type: 'method', paymentMethodId });
    expect((await charge()).statusCode).toBe(400);
    await ok('PUT', `/families/${family.id}/payer`, { payerId: mia.personId });
    const [found] = await ok('GET', `/till/customers?locationId=${locationId}&q=kim`);
    expect(found.paymentMethods).toEqual([expect.objectContaining({ id: paymentMethodId, owner: 'Mia Member' })]);
    expect((await ok('GET', `/till/customers?locationId=${locationId}&q=mia`))[0].paymentMethods).toEqual([expect.objectContaining({ owner: null })]);
    expect((await charge()).statusCode).toBe(201);

    // Nor is it hidden from staff that a purchase on account is charged to them.
    const plan = await ok('POST', '/plans', { name: 'Kids', kind: 'recurring', priceAmount: 0, intervalUnit: 'month' });
    const renewing = async (personId: string, q: string) => {
      await ok('POST', `/people/${personId}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId } });
      return (await ok('GET', `/till/customers?locationId=${locationId}&q=${q}`))[0];
    };
    expect(await renewing(kim, 'kim')).toMatchObject({ nextRenewal: expect.any(String), renewalPaidBy: 'Mia Member' });
    expect(await renewing(mia.personId, 'mia')).toMatchObject({ nextRenewal: expect.any(String), renewalPaidBy: null });

    await h.processEvents(orgId);
    await h.deliverMessages(orgId);
    expect(h.email.sent.filter((m) => m.input.to.address === mia.email).map((m) => m.input.subject)).toEqual([expect.stringContaining('$5.00')]);
    expect(await sold({ ...one, personId: mia.personId }, { type: 'method', paymentMethodId })).toMatchObject({ status: 'paid' });
  });

  it.each(['the same request', 'the job'])('is asked for once when the answer is lost, and %s finds out', async (who) => {
    const { buy, one, mia, saveMethod, left, latest, rows, orgId } = await shopWithWater();
    const payment = { type: 'method', paymentMethodId: await saveMethod(mia.personId, FAKE_METHODS.ok) };
    const extra = { requestId: randomUUID() };
    const cart = { ...one, personId: mia.personId };
    expect((await losingTheAnswerOf(h.fake, 'charge', () => buy(cart, payment, extra))).statusCode).toBe(502);
    expect(await latest()).toMatchObject({ status: 'settling' });
    expect(await left()).toBe(9);
    if (who === 'the job') await h.runJob('billing.retries', later(10 * MINUTE));
    expect((await buy(cart, payment, extra)).statusCode).toBe(201);
    expect(await latest()).toMatchObject({ status: 'paid' });
    expect(await left()).toBe(9);
    expect(await rows('select 1 from payments where org_id = $1', [orgId])).toHaveLength(1);
  });

  it('puts the stock back when the lost answer turns out to be no', async () => {
    const { buy, one, mia, saveMethod, left, latest } = await shopWithWater();
    const payment = { type: 'method', paymentMethodId: await saveMethod(mia.personId, FAKE_METHODS.decline) };
    await losingTheAnswerOf(h.fake, 'charge', () => buy({ ...one, personId: mia.personId }, payment), false);
    expect(await left()).toBe(9);
    await h.runJob('billing.retries', later(10 * MINUTE));
    expect(await latest()).toMatchObject({ status: 'void' });
    expect(await left()).toBe(10);
  });

  it('that is a bank debit lets the goods go, and leaves a debt when it bounces', async () => {
    const { sold, one, mia, saveMethod, left, detail, rows, ok, giveBack } = await shopWithWater();
    const debit = await saveMethod(mia.personId, FAKE_METHODS.pending);
    const sale = await sold({ ...one, personId: mia.personId }, { type: 'method', paymentMethodId: debit });
    expect(sale.status).toBe('settling');
    expect((await giveBack(sale.id, [{ lineId: sale.lines[0].id }])).statusCode).toBe(409);
    const [payment] = await rows('select provider_payment_id from payments where invoice_id = $1', [sale.invoiceId]);
    const signed = h.fake.signWebhook([{ type: 'payment.failed', providerPaymentId: payment!.provider_payment_id, reason: 'insufficient_funds', retryable: false, metadata: {} }]);
    const headers = { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) };
    const res = await h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/fake', headers, payload: signed.rawBody });
    expect(res.statusCode).toBeLessThan(300);
    expect(await detail(sale.id)).toMatchObject({ status: 'unpaid', problem: 'The payment was declined: insufficient funds' });
    expect(await left()).toBe(9);
    await ok('POST', `/invoices/${sale.invoiceId}/mark-paid`, { note: 'Cash later' });
    expect(await detail(sale.id)).toMatchObject({ status: 'paid', paidWith: 'method' });
  });
});

describe('on account', () => {
  it('needs a member whose membership renews', async () => {
    const { buy, one, mia } = await shopWithWater();
    const account = { type: 'account' };
    expect(message(await buy(one, account))).toBe('Choose a member to put this on their account');
    expect(message(await buy({ ...one, personId: mia.personId }, account))).toBe('They have no membership that is charged when it renews, so there is nothing to collect this with');
  });

  it('is not offered to someone who pays their membership by hand, as it would never be collected', async () => {
    const { ok, buy, one, mia } = await shopWithWater();
    const plan = await ok('POST', '/plans', { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month' });
    await ok('POST', `/people/${mia.personId}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } });
    expect((await buy({ ...one, personId: mia.personId }, { type: 'account' })).statusCode).toBe(409);
  });

  it('is charged with the next renewal, once, as invoices of their own', async () => {
    const shop = await shopWithWater();
    const { sold, one, mia, detail, invoice, left, rows } = shop;
    const { renewsAt, subscriptionId } = await membership(shop, mia.personId);
    const cart = { ...one, personId: mia.personId };
    const [first, second] = [await sold(cart, { type: 'account' }), await sold(cart, { type: 'account' })];
    expect(first).toMatchObject({ status: 'on_account', paidWith: 'account' });
    expect(await left()).toBe(8);
    await h.runJob('billing.renewals', later(-DAY, renewsAt));
    expect(await detail(first.id)).toMatchObject({ status: 'on_account' });
    await h.runJob('billing.renewals', later(MINUTE, renewsAt));
    await h.runJob('billing.renewals', later(2 * MINUTE, renewsAt));
    for (const sale of [first, second]) {
      expect(await detail(sale.id)).toMatchObject({ status: 'paid', paidWith: 'account' });
      expect((await invoice(sale.id)).payments).toMatchObject([{ status: 'succeeded', amount: 500, tender: null }]);
    }
    expect(await rows("select amount from invoices where subscription_id = $1 and status = 'paid'", [subscriptionId])).toHaveLength(2);
  });

  it('is also charged when the membership ends instead of renewing', async () => {
    const shop = await shopWithWater();
    const { sold, one, mia, detail, ok, rows } = shop;
    const { renewsAt, subscriptionId } = await membership(shop, mia.personId);
    const sale = await sold({ ...one, personId: mia.personId }, { type: 'account' });
    await ok('POST', `/subscriptions/${subscriptionId}/cancel`, { atPeriodEnd: true });
    await h.runJob('billing.renewals', later(MINUTE, renewsAt));
    expect(await rows('select status from subscriptions where id = $1', [subscriptionId])).toEqual([{ status: 'canceled' }]);
    expect(await detail(sale.id)).toMatchObject({ status: 'paid' });
  });

  it('that cannot be collected is tried again and written off, and costs nobody their membership', async () => {
    const shop = await shopWithWater();
    const { sold, one, mia, detail, rows, left, events, orgId, ok, saveMethod } = shop;
    const { renewsAt, subscriptionId, methodId } = await membership(shop, mia.personId);
    const sale = await sold({ ...one, personId: mia.personId }, { type: 'account' });
    const recoverable = await sold({ ...one, personId: mia.personId }, { type: 'account' });
    const broken = await saveMethod(mia.personId, FAKE_METHODS.decline);
    const billTo = (id: string) => rows('update subscriptions set payment_method_id = $2 where id = $1', [subscriptionId, id]);
    // Renewing costs nothing, so that only the purchases can fail.
    await rows('update plans set price_amount = 0 where org_id = $1', [orgId]);
    await rows('update subscriptions set price_amount = 0 where id = $1', [subscriptionId]);
    await billTo(broken);
    let now = later(MINUTE, renewsAt);
    await h.runJob('billing.renewals', now);
    expect(await detail(sale.id)).toMatchObject({ status: 'on_account', problem: 'The payment was declined' });
    const told = async () => {
      await h.processEvents(orgId);
      return (await rows("select body_text from messages where org_id = $1 and template_key = 'billing.payment_failed'", [orgId])).map((m) => m.body_text as string);
    };
    expect((await told())[0]).toContain('We will try again on');

    // Staff can charge one right away once there is a card that works.
    await billTo(methodId);
    expect(await ok('POST', `/invoices/${recoverable.invoiceId}/retry`)).toMatchObject({ status: 'paid' });
    await billTo(broken);
    for (const days of [3, 5, 7]) {
      now = later(days * DAY + MINUTE, now);
      await h.runJob('billing.retries', now);
    }
    expect(await detail(sale.id)).toMatchObject({ status: 'written_off' });
    expect(await events('invoice.uncollectible')).toEqual([{ invoiceId: sale.invoiceId, personId: mia.personId }]);
    expect(await rows('select status from subscriptions where id = $1', [subscriptionId])).toEqual([{ status: 'active' }]);
    expect(await left()).toBe(8);
    expect((await told()).some((text) => text.includes('get in touch with us to arrange the payment'))).toBe(true);
    expect((await told()).some((text) => text.includes('membership has ended'))).toBe(false);
  });

  it('falls back on the usual method of someone whose membership is gone, or asks staff', async () => {
    const shop = await shopWithWater();
    const { sold, one, mia, call, ok, rows } = shop;
    const { subscriptionId } = await membership(shop, mia.personId);
    const sale = await sold({ ...one, personId: mia.personId }, { type: 'account' });
    const other = await sold({ ...one, personId: mia.personId }, { type: 'account' });
    await ok('POST', `/subscriptions/${subscriptionId}/cancel`, { atPeriodEnd: false });
    expect(await ok('POST', `/invoices/${sale.invoiceId}/retry`)).toMatchObject({ status: 'paid' });
    await rows('update subscriptions set payment_method_id = null where id = $1', [subscriptionId]);
    await rows('delete from payment_methods where person_id = $1', [mia.personId]);
    expect(message(await call('POST', `/invoices/${other.invoiceId}/retry`))).toBe('This invoice has no payment method to charge; mark it paid instead');
  });
});

describe('returns', () => {
  it('put back what can be sold again and refund exactly what was paid, in parts', async () => {
    const { sold, giveBack, variantId, left, invoice, events, detail } = await shopWithWater(10, { variants: [{ priceAmount: 333 }] });
    const sale = await sold({ lines: [{ variantId, quantity: 3, discount: { amount: 1, reason: 'Rounding' } }] });
    expect(sale.amount).toBe(998);
    const lineId = sale.lines[0].id as string;
    expect((await giveBack(sale.id, [{ lineId }], { reason: 'Too much' })).json()).toMatchObject({
      status: 'paid',
      refundedAmount: 333,
      lines: [{ returnedQuantity: 1, refundableAmount: 665 }],
    });
    expect(await left()).toBe(8);
    expect((await giveBack(sale.id, [{ lineId, restock: false }])).json()).toMatchObject({ refundedAmount: 665 });
    expect(await left()).toBe(8);
    const tooMany = await giveBack(sale.id, [{ lineId, quantity: 2 }]);
    expect([tooMany.statusCode, message(tooMany)]).toEqual([409, 'Only 1 of Water can still be returned']);
    expect((await giveBack(sale.id, [{ lineId }])).json()).toMatchObject({ refundedAmount: 998 });
    expect(message(await giveBack(sale.id, [{ lineId }]))).toBe('Water has already been returned');
    expect(await invoice(sale.id)).toMatchObject({ lines: [{ returnedQuantity: 3 }], payments: [{ refundedAmount: 998 }] });
    expect(await events('sale.returned')).toHaveLength(3);
    expect((await detail(sale.id)).lines[0].refundableAmount).toBe(0);
  });

  it('give back the tax of what came back, not a share of all the tax in the sale', async () => {
    const { ok, product, sold, giveBack, invoice } = await shopWithWater();
    const rate = await ok('POST', '/tax-rates', { name: 'Sales tax', percentage: 10, inclusive: false });
    const taxed = (await product({ variants: [{ priceAmount: 1000, taxRateId: rate.id }] }, 10)).variants[0].id;
    const exempt = (await product({ variants: [{ priceAmount: 1000 }] }, 10)).variants[0].id;
    const cart = { lines: [{ variantId: taxed, quantity: 3 }, { variantId: exempt, quantity: 1 }] };
    const taxAfter = async (saleId: string) => (await invoice(saleId)).payments[0].refundedTaxAmount;

    const sale = await sold(cart);
    const [a, b] = sale.lines.map((l: Json) => l.id);
    await giveBack(sale.id, [{ lineId: b }]);
    expect(await taxAfter(sale.id)).toBe(0);
    await giveBack(sale.id, [{ lineId: a }]);
    expect(await taxAfter(sale.id)).toBe(100);
    // Half of what two more are worth, so half of their tax.
    await giveBack(sale.id, [{ lineId: a, quantity: 2 }], { refundAmount: 1100 });
    expect(await taxAfter(sale.id)).toBe(200);
    const [payment] = (await invoice(sale.id)).payments;
    await ok('POST', `/payments/${payment.id}/refund`, { requestId: randomUUID() });
    expect(await taxAfter(sale.id)).toBe(300);

    // Money given back without goods took some of the tax along: never more than the sale had.
    const other = await sold(cart);
    const [paid] = (await invoice(other.id)).payments;
    await ok('POST', `/payments/${paid.id}/refund`, { requestId: randomUUID(), amount: 1000 });
    expect(await taxAfter(other.id)).toBe(70);
    await giveBack(other.id, [{ lineId: other.lines[0].id, quantity: 3 }]);
    expect(await taxAfter(other.id)).toBe(300);
  });

  it('can give back less, but never more than was paid or is left', async () => {
    const { sold, giveBack, variantId, ok, invoice, left } = await shopWithWater();
    const sale = await sold({ lines: [{ variantId, quantity: 2 }] });
    const lineId = sale.lines[0].id as string;
    expect(message(await giveBack(sale.id, [{ lineId }], { refundAmount: 501 }))).toBe('That is more than was paid for these');
    expect((await giveBack(sale.id, [{ lineId }], { refundAmount: 400 })).json()).toMatchObject({ refundedAmount: 400 });
    // Money can also go back on its own; the goods that follow then bring only the rest.
    const [payment] = (await invoice(sale.id)).payments;
    await ok('POST', `/payments/${payment.id}/refund`, { requestId: randomUUID(), amount: 500 });
    expect(message(await giveBack(sale.id, [{ lineId }], { refundAmount: 200 }))).toBe('A refund cannot exceed what is left of the payment');
    expect((await giveBack(sale.id, [{ lineId }])).json()).toMatchObject({ refundedAmount: 1000 });
    expect(await left()).toBe(10);
    for (const lines of [[{ lineId: randomUUID() }], [{ lineId }, { lineId }]]) expect((await giveBack(sale.id, lines)).statusCode).toBe(400);
    expect((await giveBack(randomUUID(), [{ lineId }])).statusCode).toBe(404);
  });

  it('of something free give back nothing but the goods', async () => {
    const { sold, giveBack, variantId, left } = await shopWithWater();
    const sale = await sold({ lines: [{ variantId, quantity: 1, discount: { amount: 500, reason: 'Prize' } }] });
    expect((await giveBack(sale.id, [{ lineId: sale.lines[0].id }])).json()).toMatchObject({ refundedAmount: 0, lines: [{ returnedQuantity: 1 }] });
    expect(await left()).toBe(10);
  });

  it('count once when they are sent twice', async () => {
    const { sold, giveBack, variantId, left } = await shopWithWater();
    const sale = await sold({ lines: [{ variantId, quantity: 2 }] });
    const other = await sold({ lines: [{ variantId, quantity: 1 }] });
    const requestId = randomUUID();
    const sent = await Promise.all([1, 2].map(() => giveBack(sale.id, [{ lineId: sale.lines[0].id }], { requestId })));
    expect(sent.map((r) => [r.statusCode, r.json().refundedAmount])).toEqual([[201, 500], [201, 500]]);
    expect(await left()).toBe(8);
    expect((await giveBack(other.id, [{ lineId: other.lines[0].id }], { requestId })).statusCode).toBe(409);
  });

  it('say so when a request is repeated with something else in it', async () => {
    const { sold, giveBack, variantId, left } = await shopWithWater();
    const sale = await sold({ lines: [{ variantId, quantity: 3 }] });
    const [line] = sale.lines;
    const sent = { requestId: randomUUID(), refundAmount: 300, reason: 'Leaking' };
    const again = (extra: object, of: object = {}) => giveBack(sale.id, [{ lineId: line.id, quantity: 1, ...of }], { ...sent, ...extra });
    expect((await again({})).statusCode).toBe(201);
    for (const res of [await again({ refundAmount: 200 }), await again({ reason: 'Too warm' }), await again({}, { quantity: 2 }), await again({}, { restock: false })]) {
      expect([res.statusCode, res.json().error.code]).toEqual([409, 'already_sent']);
    }
    // Another return since makes no difference to the first being repeated.
    expect((await giveBack(sale.id, [{ lineId: line.id, quantity: 1 }])).statusCode).toBe(201);
    expect((await again({})).json()).toMatchObject({ refundedAmount: 800, lines: [{ returnedQuantity: 2 }] });
    expect(await left()).toBe(9);
  });

  it('of two sales with one request id count once, also at the same time', async () => {
    const { sold, giveBack, one, left } = await shopWithWater();
    const [a, b] = [await sold(one), await sold(one)];
    const requestId = randomUUID();
    const sent = await Promise.all([a, b].map((s) => giveBack(s.id, [{ lineId: s.lines[0].id }], { requestId })));
    expect(sent.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await left()).toBe(9);
  });

  it('that find the payment going through at that moment are answered in words', async () => {
    const shop = await shopWithWater();
    await membership(shop, shop.mia.personId);
    const sale = await shop.sold({ ...shop.one, personId: shop.mia.personId }, { type: 'account' });
    const other = await h.db.pool.connect();
    try {
      await other.query('begin');
      await other.query("update invoices set status = 'paid', paid_at = now() where id = $1", [sale.invoiceId]);
      await other.query(
        `insert into payments (org_id, invoice_id, provider, status, amount, currency, idempotency_key) values ($1, $2::uuid, 'manual', 'succeeded', 500, 'USD', $2::text)`,
        [shop.orgId, sale.invoiceId],
      );
      const waiting = shop.giveBack(sale.id, [{ lineId: sale.lines[0].id }]);
      await expect.poll(async () => (await h.db.pool.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount).toBe(1);
      await other.query('commit');
      expect((await waiting).statusCode).toBe(409);
    } finally {
      other.release(true);
    }
    expect(await shop.left()).toBe(9);
    expect((await shop.giveBack(sale.id, [{ lineId: sale.lines[0].id }])).json()).toMatchObject({ refundedAmount: 500 });
  });

  const soldByCard = async () => {
    const shop = await shopWithWater();
    const card = await shop.saveMethod(shop.mia.personId, FAKE_METHODS.ok);
    const sale = await shop.sold({ ...shop.one, personId: shop.mia.personId }, { type: 'method', paymentMethodId: card });
    return { ...shop, sale, bringBack: (extra: object = {}) => shop.giveBack(sale.id, [{ lineId: sale.lines[0].id }], extra) };
  };

  it('are undone when the payment provider rejects the refund', async () => {
    const { sale, bringBack, left, rows, detail } = await soldByCard();
    const [payment] = await rows('select provider_payment_id as id from payments where invoice_id = $1', [sale.invoiceId]);
    await rows("update payments set provider_payment_id = 'gone-' || id where invoice_id = $1", [sale.invoiceId]);
    const requestId = randomUUID();
    const rejected = await bringBack({ requestId });
    expect([rejected.statusCode, message(rejected)]).toEqual([409, 'The payment provider rejected the refund: Unknown payment']);
    expect((await bringBack({ requestId })).statusCode).toBe(409);
    expect(await left()).toBe(9);
    expect(await detail(sale.id)).toMatchObject({ refundedAmount: 0, lines: [{ returnedQuantity: 0, refundableAmount: 500 }] });
    await rows('update payments set provider_payment_id = $2 where invoice_id = $1', [sale.invoiceId, payment!.id]);
    expect((await bringBack()).statusCode).toBe(201);
    expect(await left()).toBe(10);
  });

  it('that are undone leave a stock change with the same request id alone', async () => {
    const { sale, bringBack, product, ok, locationId, onHand, rows, left } = await soldByCard();
    const other = (await product({ name: 'Bars' })).variants[0].id as string;
    const requestId = randomUUID();
    await ok('POST', '/stock-changes', { kind: 'receive', requestId, locationId, lines: [{ variantId: other, quantity: 7 }] });
    await rows("update payments set provider_payment_id = 'gone-' || id where invoice_id = $1", [sale.invoiceId]);
    expect((await bringBack({ requestId })).statusCode).toBe(409);
    expect([await onHand(other), await left()]).toEqual([7, 9]);
  });

  it('finish a refund whose answer was lost when they are sent again', async () => {
    const { sale, bringBack, left, rows } = await soldByCard();
    const requestId = randomUUID();
    expect((await losingTheAnswerOf(h.fake, 'refund', () => bringBack({ requestId }))).statusCode).toBe(502);
    expect((await bringBack({ requestId })).json()).toMatchObject({ refundedAmount: 500 });
    expect(await rows('select status from refunds where payment_id in (select id from payments where invoice_id = $1)', [sale.invoiceId])).toEqual([{ status: 'succeeded' }]);
    expect(await left()).toBe(10);
  });

  it('of what is not paid for call the whole sale off', async () => {
    const shop = await shopWithWater();
    const { sold, giveBack, variantId, mia, left } = shop;
    await membership(shop, mia.personId);
    const sale = await sold({ lines: [{ variantId, quantity: 2 }], personId: mia.personId }, { type: 'account' });
    const lineId = sale.lines[0].id;
    expect(message(await giveBack(sale.id, [{ lineId }]))).toContain('Take all of it back');
    expect(message(await giveBack(sale.id, [{ lineId, quantity: 2 }], { refundAmount: 100 }))).toContain('nothing to give back');
    expect((await giveBack(sale.id, [{ lineId, quantity: 2 }])).json()).toMatchObject({ status: 'void', lines: [{ returnedQuantity: 2 }] });
    expect(await left()).toBe(10);
    expect(message(await giveBack(sale.id, [{ lineId, quantity: 2 }]))).toBe('This sale was called off. There is nothing to return');
  });
});

describe('a card reader', () => {
  const atReader = async (code: string) => {
    const shop = await shopWithWater();
    const payment = { type: 'reader', readerId: await shop.reader(code) };
    const sale = await shop.sold(shop.one, payment);
    const paymentId = async () => (await shop.rows('select provider_payment_id as id from payments where invoice_id = $1', [sale.invoiceId]))[0]!.id as string;
    const send = (verb: string) => () => shop.ok('POST', `/sales/${sale.id}/${verb}`);
    return { ...shop, payment, sale, paymentId, look: send('refresh'), cancel: send('cancel-payment') };
  };

  it('is asked for the card, and the sale is paid once the buyer holds it there', async () => {
    const { sale, look, left, paymentId, cancel, giveBack, invoice } = await atReader(FAKE_READERS.wait);
    expect(sale).toMatchObject({ status: 'at_reader', paidWith: 'reader' });
    expect((await look()).status).toBe('at_reader');
    h.fake.presentCard(await paymentId());
    expect((await look()).status).toBe('paid');
    expect((await cancel()).status).toBe('paid');
    expect(await left()).toBe(9);
    expect((await invoice(sale.id)).payments).toMatchObject([{ tender: 'reader', status: 'succeeded' }]);
    expect((await giveBack(sale.id, [{ lineId: sale.lines[0].id }])).json()).toMatchObject({ refundedAmount: 500 });
  });

  it('that declines, or is canceled, leaves nothing sold', async () => {
    const declining = await atReader(FAKE_READERS.decline);
    expect(await declining.look()).toMatchObject({ status: 'void', problem: 'The payment was declined' });
    expect(await declining.left()).toBe(10);
    const waiting = await atReader(FAKE_READERS.wait);
    expect(await waiting.cancel()).toMatchObject({ status: 'void', problem: 'The payment was canceled' });
    expect(await waiting.left()).toBe(10);
  });

  it('that is busy, offline or out of reach is reported at once, and nothing is sold', async () => {
    const { buy, one, payment, left, reader, latest, rows } = await atReader(FAKE_READERS.wait);
    const busy = await buy(one, payment);
    expect([busy.statusCode, message(busy)]).toEqual([409, 'The card reader is busy with another payment']);
    const down = await losingTheAnswerOf(h.fake, 'beginInPersonPayment', () => buy(one, payment), false);
    expect([down.statusCode, message(down)]).toEqual([502, expect.stringContaining('no card was asked for')]);
    const offline = await buy(one, { type: 'reader', readerId: await reader(FAKE_READERS.offline) });
    expect([offline.statusCode, message(offline)]).toEqual([409, 'The card reader is offline']);
    await rows("update products set currency = 'XPF' where name = 'Water'", []);
    const foreign = await buy(one, payment);
    expect([foreign.statusCode, message(foreign)]).toEqual([409, expect.stringContaining('cannot take XPF on a card reader')]);
    expect(await latest()).toMatchObject({ status: 'void' });
    expect((await buy(one, { type: 'reader', readerId: randomUUID() })).statusCode).toBe(404);
    expect(await left()).toBe(9); // The first sale is still waiting.
  });

  it('that may or may not be asking for the card is followed, not given up on', async () => {
    const { buy, one, reader, ok } = await shopWithWater();
    const payment = { type: 'reader', readerId: await reader(FAKE_READERS.approve) };
    const requestId = randomUUID();
    const unsure = await losingTheAnswerOf(h.fake, 'presentOnReader', () => buy(one, payment, { requestId }));
    expect(unsure.json()).toMatchObject({ status: 'at_reader' });
    expect((await buy(one, payment, { requestId })).json().id).toBe(unsure.json().id);
    expect(await ok('POST', `/sales/${unsure.json().id}/refresh`)).toMatchObject({ status: 'paid' });
  });

  it('canceled while the card is read is either paid or puts the stock back', async () => {
    const shop = await shopWithWater(20);
    const readerId = await shop.reader(FAKE_READERS.wait);
    for (let i = 0; i < 8; i++) {
      const before = await shop.left();
      const sale = await shop.sold(shop.one, { type: 'reader', readerId });
      const [payment] = await shop.rows('select provider_payment_id as ref from payments where invoice_id = $1', [sale.invoiceId]);
      const card = new Promise<void>((done) => setTimeout(() => done(h.fake.presentCard(payment!.ref)), i * 2));
      const press = (what: string) => shop.call('POST', `/sales/${sale.id}/${what}`);
      await Promise.all([press('refresh'), press('cancel-payment'), card, press('cancel-payment'), press('refresh')]);
      const { amount } = (await h.fake.readerPaymentState({ orgId: shop.orgId, account: {} }, { providerPaymentId: payment!.ref, providerReaderId: '' })) as { amount?: object };
      expect([(await shop.detail(sale.id)).status, before - (await shop.left())]).toEqual(amount ? ['paid', 1] : ['void', 0]);
    }
  });

  it('says so when the payment provider does not answer, and keeps waiting', async () => {
    const { sale, call, detail } = await atReader(FAKE_READERS.wait);
    expect((await losingTheAnswerOf(h.fake, 'readerPaymentState', () => call('POST', `/sales/${sale.id}/refresh`), false)).statusCode).toBe(502);
    expect(await detail(sale.id)).toMatchObject({ status: 'at_reader' });
  });

  it('that declines one card, as a webhook reports, may still take another', async () => {
    const { sale, paymentId, detail, left } = await atReader(FAKE_READERS.wait);
    const providerPaymentId = await paymentId();
    const declined = { type: 'payment.failed', providerPaymentId, reason: 'card_declined', retryable: false, metadata: {} } as const;
    expect((await deliver(declined)).statusCode).toBe(200);
    expect((await detail(sale.id)).status).toBe('at_reader');
    // Not known while the provider cannot be asked. It sends again what was not accepted.
    expect((await losingTheAnswerOf(h.fake, 'readerPaymentState', () => deliver(declined), false)).statusCode).toBe(502);
    h.fake.presentCard(providerPaymentId);
    await deliver({ type: 'payment.succeeded', providerPaymentId, amount: { amount: 500, currency: 'USD' }, metadata: {} });
    await deliver(declined);
    expect((await detail(sale.id)).status).toBe('paid');
    expect(await left()).toBe(9);
  });

  it('that has given up, as a webhook reports, leaves nothing sold', async () => {
    const { sale, paymentId, detail, left } = await atReader(FAKE_READERS.wait);
    const providerPaymentId = await paymentId();
    h.fake.presentCard(providerPaymentId, false);
    await deliver({ type: 'payment.failed', providerPaymentId, reason: 'card_declined', retryable: false, metadata: {} });
    expect(await detail(sale.id)).toMatchObject({ status: 'void', problem: 'The payment was declined' });
    expect(await left()).toBe(10);
  });

  it('whose payment was called failed and then goes through leaves money that staff can see and give back', async () => {
    const { sale, paymentId, look, left, detail, invoice, events, ok, call } = await atReader(FAKE_READERS.wait);
    const providerPaymentId = await paymentId();
    const state = h.fake.readerPaymentState;
    h.fake.readerPaymentState = async () => ({ status: 'failed', reason: 'card_declined', retryable: false });
    try {
      expect(await look()).toMatchObject({ status: 'void' });
    } finally {
      h.fake.readerPaymentState = state;
    }
    h.fake.presentCard(providerPaymentId);
    const paid = (amount: number): PaymentEvent => ({ type: 'payment.succeeded', providerPaymentId, amount: { amount, currency: 'USD' }, metadata: {} });
    await deliver(paid(499));
    expect(await events('payment.unexpected')).toEqual([]);
    await Promise.all([deliver(paid(500)), deliver(paid(500))]);
    await deliver(paid(500));

    // The goods went back on the shelf when the sale was called off, and stay there.
    expect(await detail(sale.id)).toMatchObject({ status: 'void', problem: null });
    expect(await left()).toBe(10);
    const { payments, unexpectedAmount } = await invoice(sale.id);
    expect(unexpectedAmount).toBe(500);
    expect(payments).toMatchObject([{ status: 'succeeded', failureReason: null }]);
    expect(await events('payment.unexpected')).toEqual([{ paymentId: payments[0].id, invoiceId: sale.invoiceId, personId: null, amount: 500, currency: 'USD' }]);
    expect(await ok('GET', '/invoices?unexpectedMoney=true')).toMatchObject([{ id: sale.invoiceId, unexpectedAmount: 500 }]);
    expect((await call('POST', `/payments/${payments[0].id}/refund`, { requestId: randomUUID() })).json()).toMatchObject({ refundedAmount: 500 });
    await deliver(paid(500));
    expect(await ok('GET', '/invoices?unexpectedMoney=true')).toEqual([]);
  });

  it('nobody came back to is freed by the job, unless the card was read', async () => {
    const [left, paid, lost] = [await atReader(FAKE_READERS.wait), await atReader(FAKE_READERS.wait), await atReader(FAKE_READERS.wait)];
    h.fake.presentCard(await paid.paymentId());
    // The server stopped before the reader was asked.
    await lost.rows('update payments set provider_payment_id = null where invoice_id = $1', [lost.sale.invoiceId]);
    await h.runJob('billing.retries', later(MINUTE));
    expect(await left.detail(left.sale.id)).toMatchObject({ status: 'at_reader' });
    await h.runJob('billing.retries', later(10 * MINUTE));
    expect(await left.detail(left.sale.id)).toMatchObject({ status: 'void' });
    expect(await paid.detail(paid.sale.id)).toMatchObject({ status: 'paid' });
    expect(await lost.detail(lost.sale.id)).toMatchObject({ status: 'void' });
    expect([await left.left(), await paid.left(), await lost.left()]).toEqual([10, 9, 10]);
  });

  it('is connected in Settings, and offered only where the provider can drive one', async () => {
    const shop = await shopWithWater();
    const till = async () => (await shop.ok('GET', `/till?locationId=${shop.locationId}`)).readers;
    const connect = (reader: object) => shop.call('POST', '/card-readers', { locationId: shop.locationId, label: 'Desk', reader });
    expect(await shop.ok('GET', '/card-readers')).toEqual({ supported: true, readers: [], available: [] });
    expect((await connect({ registrationCode: 'nonsense' })).statusCode).toBe(400);
    const { readers } = (await connect({ registrationCode: FAKE_READERS.approve })).json();
    expect(readers).toMatchObject([{ label: 'Desk', online: true, location: { name: 'Main' } }]);
    expect(await till()).toEqual([{ id: readers[0].id, name: 'Desk' }]);

    await shop.ok('DELETE', `/card-readers/${readers[0].id}`);
    expect((await shop.call('DELETE', `/card-readers/${readers[0].id}`)).statusCode).toBe(404);
    const { available } = await shop.ok('GET', '/card-readers');
    expect(available).toHaveLength(1);
    const { providerReaderId } = available[0];
    expect((await connect({ providerReaderId })).statusCode).toBe(201);
    expect(message(await connect({ providerReaderId }))).toBe('This reader is already connected');
    expect((await connect({ providerReaderId: 'other' })).statusCode).toBe(400);

    await shop.ok('PUT', '/payment-provider', { provider: null });
    expect(await shop.ok('GET', '/card-readers')).toEqual({ supported: false, readers: [], available: [] });
    expect(await till()).toEqual([]);
    expect((await connect({ registrationCode: FAKE_READERS.approve })).statusCode).toBe(409);
  });
});

describe('the till', () => {
  it('shows what sells best first, and finds buyers by name, by check-in and by code', async () => {
    const shop = await shopWithWater();
    const { ok, sold, product, variantId, locationId, mia, orgId, one, call } = shop;
    const bar = (await product({ name: 'Bar', variants: [{ size: 'Small', priceAmount: 200, barcode: '99' }] }, 10)).variants[0].id;
    await sold({ lines: [{ variantId: bar, quantity: 3 }] });
    await sold(one);
    const till = await ok('GET', `/till?locationId=${locationId}`);
    expect(till.items).toMatchObject([{ name: 'Bar (Small)', barcode: '99', totalAmount: 200, onHand: 7 }, { name: 'Water', onHand: 9 }]);
    expect(till.bestSellers).toEqual([bar, variantId]);

    const customers = (q = '') => ok('GET', `/till/customers?locationId=${locationId}${q}`);
    expect(await customers()).toEqual([]);
    const { renewsAt } = await membership(shop, mia.personId);
    expect(await customers('&q=mia%20m')).toMatchObject([{ id: mia.personId, paymentMethods: [{ last4: '4242' }], nextRenewal: renewsAt.toISOString() }]);
    expect(await customers('&q=%25')).toEqual([]);
    await h.db.pool.query("insert into checkins (org_id, person_id, location_id, method) values ($1, $2, $3, 'staff')", [orgId, mia.personId, locationId]);
    expect(await customers()).toMatchObject([{ id: mia.personId }]);

    const credential = (await h.app.inject({ method: 'POST', url: `/v1/my/orgs/${orgId}/checkin-code`, headers: mia.headers })).json();
    const code = memberCode(credential, Date.now());
    expect((await call('POST', '/till/customers/identify', { code })).json()).toMatchObject({ id: mia.personId, firstName: 'Mia' });
    expect((await call('POST', '/till/customers/identify', { code })).statusCode).toBe(403);
  });

  it('adds up a day by how it was paid, in the time zone of the location', async () => {
    const shop = await shopWithWater(20);
    const { ok, sold, one, giveBack, mia, rows, buy, saveMethod, locationId, variantId } = shop;
    const { methodId } = await membership(shop, mia.personId);
    const personId = mia.personId;
    const cash = await sold({ lines: [{ variantId, quantity: 2, discount: { amount: 100, reason: 'Friend' } }] });
    await sold(one, { type: 'terminal' });
    await sold({ ...one, personId }, { type: 'account' });
    const card = await sold({ ...one, personId }, { type: 'method', paymentMethodId: methodId });
    await buy({ ...one, personId }, { type: 'method', paymentMethodId: await saveMethod(personId, FAKE_METHODS.decline) });
    await giveBack(cash.id, [{ lineId: cash.lines[0].id }]);
    await giveBack(card.id, [{ lineId: card.lines[0].id }]);
    const summary = await ok('GET', `/sales/summary?locationId=${locationId}`);
    expect(summary).toMatchObject({ salesCount: 4, itemsSold: 5, soldAmount: 2400, discountAmount: 100, taxAmount: 0, refundedAmount: 950, outstandingAmount: 500, currency: 'USD' });
    expect(summary.byPayment).toEqual([
      { type: 'cash', salesCount: 1, soldAmount: 900, refundedAmount: 450 },
      { type: 'terminal', salesCount: 1, soldAmount: 500, refundedAmount: 0 },
      { type: 'method', salesCount: 1, soldAmount: 500, refundedAmount: 500 },
      { type: 'account', salesCount: 1, soldAmount: 500, refundedAmount: 0 },
    ]);

    // 11 pm on March 1 in New York is already March 2 in UTC.
    await rows("update sales set created_at = '2024-03-02T04:00:00Z' where id = $1", [cash.id]);
    expect(await ok('GET', `/sales/summary?locationId=${locationId}&date=2024-03-01`)).toMatchObject({ salesCount: 1, soldAmount: 900, refundedAmount: 0 });
    expect(await ok('GET', `/sales/summary?locationId=${locationId}&date=2024-03-02`)).toMatchObject({ salesCount: 0, byPayment: [] });
    expect(await ok('GET', `/sales?locationId=${locationId}&date=2024-03-01`)).toMatchObject([{ id: cash.id }]);
    expect(await ok('GET', `/sales?personId=${personId}`)).toHaveLength(3);
    expect((await shop.call('GET', '/sales?date=2024-03-01')).statusCode).toBe(400);
  });

  it('emails a receipt to whoever wants one', async () => {
    const { ok, call, sold, one, variantId, giveBack, orgId, reader } = await shopWithWater();
    const sale = await sold({ lines: [{ variantId, quantity: 2, discount: { amount: 50, reason: 'Friend' } }] });
    const email = `walk-in-${randomUUID()}@example.com`;
    const send = (id: string) => ok('POST', `/sales/${id}/receipt`, { email: email.toUpperCase() });
    expect(await send(sale.id)).toEqual({ problem: null });
    await send(sale.id);
    await h.deliverMessages(orgId);
    const received = () => h.email.sent.map((m) => m.input).filter((m) => m.to.address === email);
    expect(received()).toHaveLength(1);
    expect(received()[0]).toMatchObject({ subject: 'Receipt from Iron Works: $9.50', text: expect.stringContaining('- 2 × Water: $9.50 ($0.50 off: Friend)') });
    await giveBack(sale.id, [{ lineId: sale.lines[0].id }]);
    await send(sale.id);
    await h.deliverMessages(orgId);
    expect(received().at(-1)!.text).toContain('Refunded: $4.75');

    await ok('PATCH', '/message-templates/retail.receipt', { enabled: false });
    expect(await send((await sold(one)).id)).toEqual({ problem: 'Receipts are switched off under Messages' });
    const waiting = await sold(one, { type: 'reader', readerId: await reader(FAKE_READERS.wait) });
    const unpaid = await call('POST', `/sales/${waiting.id}/receipt`, { email });
    expect([unpaid.statusCode, message(unpaid)]).toEqual([409, 'There is no receipt until this has been paid']);
  });
});
