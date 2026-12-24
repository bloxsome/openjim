import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, startHarness, type Harness } from '../test/harness.js';
import { openShop } from '../test/shop.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

type Role = 'Admin' | 'Front desk' | 'Coach';
const ALL: Role[] = ['Admin', 'Front desk'];
const some = randomUUID();
const person = `/people/${some}`;

/** Everything that moves money or stock, or decides how it moves, and the default roles that may do it next to the owner. */
const ACTIONS: Array<[method: 'POST' | 'PUT', path: string, body: object, roles: Role[]]> = [
  ['POST', `${person}/subscriptions`, { requestId: some, planId: some, payment: { type: 'manual' } }, ALL],
  ['POST', `/subscriptions/${some}/cancel`, { atPeriodEnd: false }, ALL],
  ['PUT', `/subscriptions/${some}/payment-method`, { paymentMethodId: some }, ALL],
  ['POST', `${person}/payment-methods/setup`, {}, ALL],
  ['POST', `/invoices/${some}/mark-paid`, {}, ALL],
  ['POST', `/invoices/${some}/retry`, {}, ALL],
  ['POST', `/payments/${some}/refund`, { requestId: some }, ALL],
  ['POST', '/sales', { requestId: some, locationId: some, personId: null, lines: [{ variantId: some, quantity: 1 }], payment: { type: 'cash' }, expectedAmount: 1 }, ALL],
  ['POST', `/sales/${some}/returns`, { requestId: some, lines: [{ lineId: some, quantity: 1, restock: true }] }, ALL],
  ['POST', `/sales/${some}/cancel-payment`, {}, ALL],
  ['POST', '/stock-changes', { kind: 'receive', requestId: some, locationId: some, lines: [{ variantId: some, quantity: 1 }] }, ['Admin']],
  ['POST', '/card-readers', { locationId: some, label: 'Desk', reader: { registrationCode: 'x' } }, ['Admin']],
  ['POST', '/plans', { name: 'Plan', kind: 'recurring', priceAmount: 1, intervalUnit: 'month' }, ['Admin']],
  ['PUT', '/payment-provider', { provider: null }, []],
];

it('money and stock are moved only by the roles meant to', async () => {
  const { owner, as, call } = await openShop(h);
  const staff = { Admin: await addStaff(h, owner, 'Admin'), 'Front desk': await addStaff(h, owner, 'Front desk'), Coach: await addStaff(h, owner, 'Coach') };
  const member = await addMemberWithAccount(h, owner.orgId);
  for (const [method, path, body, roles] of ACTIONS) {
    const allowed: string[] = [];
    for (const [role, actor] of Object.entries(staff)) if ((await as(actor)(method, path, body)).statusCode !== 403) allowed.push(role);
    expect([path, allowed]).toEqual([path, roles]);
    expect([path, [403, 404].includes((await as(member)(method, path, body)).statusCode)]).toEqual([path, true]);
    expect([path, (await call(method, path, body)).statusCode]).not.toEqual([path, 403]);
  }
});

it('nothing of one gym can be paid with, sold, charged or refunded by another', async () => {
  const [mine, theirs] = [await openShop(h), await openShop(h)];
  const mia = await addMemberWithAccount(h, theirs.orgId);
  const card = await theirs.saveMethod(mia.personId, FAKE_METHODS.ok);
  const variantId = (await theirs.product({}, 5)).variants[0].id as string;
  const readerId = await theirs.reader('fake-reader-ok');
  const sale = await theirs.sold({ lines: [{ variantId, quantity: 1 }], personId: mia.personId }, { type: 'method', paymentMethodId: card });
  const [payment] = (await theirs.ok('GET', `/invoices/${sale.invoiceId}`)).payments;
  const plan = await theirs.ok('POST', '/plans', { name: 'Theirs', kind: 'recurring', priceAmount: 100, intervalUnit: 'month' });

  const own = (await mine.product({}, 5)).variants[0].id as string;
  const buyer = await addMemberWithAccount(h, mine.orgId);
  const sell = (extra: object) =>
    mine.call('POST', '/sales', { requestId: randomUUID(), locationId: mine.locationId, personId: null, lines: [{ variantId: own, quantity: 1 }], payment: { type: 'cash' }, expectedAmount: 500, ...extra });
  const requestId = randomUUID();
  const refused = [
    sell({ lines: [{ variantId, quantity: 1 }] }),
    sell({ locationId: theirs.locationId }),
    sell({ personId: mia.personId }),
    sell({ personId: buyer.personId, payment: { type: 'method', paymentMethodId: card } }),
    sell({ payment: { type: 'reader', readerId } }),
    mine.call('POST', `/sales/${sale.id}/returns`, { requestId, lines: [{ lineId: sale.lines[0].id, quantity: 1, restock: true }] }),
    mine.call('POST', `/payments/${payment.id}/refund`, { requestId }),
    mine.call('POST', `/invoices/${sale.invoiceId}/retry`),
    mine.call('POST', `/people/${buyer.personId}/subscriptions`, { requestId, planId: plan.id, payment: { type: 'manual' } }),
    mine.call('POST', `/people/${mia.personId}/payment-methods/setup`, {}),
  ];
  for (const [i, answer] of refused.entries()) expect([i, [400, 404].includes((await answer).statusCode)]).toEqual([i, true]);
  expect([await mine.onHand(own), await theirs.onHand(variantId)]).toEqual([5, 4]);
  expect(await mine.rows('select 1 from invoices where org_id = $1', [mine.orgId])).toEqual([]);
});
