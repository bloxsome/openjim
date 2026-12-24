import { randomUUID } from 'node:crypto';
import type { OutsideItem } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addStaff, startHarness, type Harness } from '../../test/harness.js';
import { openShop, type Shop } from '../../test/shop.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const message = (res: { json(): any }) => res.json().error.message as string;
const settings = (shop: Shop, owner: 'openjim' | 'outside') => ({ provider: 'fake-register', owner, locations: [{ locationId: shop.locationId, externalId: 'main' }] });

/** A gym with something on both sides, not connected yet, and shorthands for what the sync does. */
async function gym() {
  const shop = await openShop(h);
  const { orgId } = shop;
  const sync = () => h.syncCommerce(orgId);
  const connect = async (owner: 'openjim' | 'outside') => {
    await shop.ok('PUT', '/commerce', settings(shop, owner));
    await sync();
  };
  const log = async (show = 'all'): Promise<any[]> => shop.ok('GET', `/commerce/log?show=${show}`);
  const said = async (): Promise<string[]> => (await log()).map((e) => e.message);
  const open = () => log('open');
  const named = async (name: string) => (await shop.ok('GET', '/products')).find((p: any) => p.name === name);
  const outside = (item: OutsideItem, i = 0) => h.register.onHand(orgId, item.variants[i]!.id);
  const ledger = (variantId: string) => shop.rows('select kind, quantity, source, external_id, reason from stock_movements where variant_id = $1 order by created_at, quantity', [variantId]);
  /** The other side changed something in its catalogue, and a report of it arrives. */
  const lookAgain = async () => {
    await shop.ok('POST', '/commerce/sync');
    await sync();
  };
  return { ...shop, shop, sync, connect, log, said, open, named, outside, ledger, lookAgain };
}
type Gym = Awaited<ReturnType<typeof gym>>;

/** Connected, with water on both sides: ten here, ten there. */
async function withWater(owner: 'openjim' | 'outside') {
  const g = await gym();
  const water = await g.product({ name: 'Water', variants: [{ priceAmount: 500 }] }, 10);
  const item = h.register.addItem(g.orgId, { name: 'water' }, 10);
  await g.connect(owner);
  expect(await g.open()).toEqual([]);
  return { ...g, variantId: water.variants[0].id as string, productId: water.id as string, item, itemVariant: item.variants[0]!.id };
}

const both = async (g: Gym & { variantId: string; item: OutsideItem }) => [await g.onHand(g.variantId), g.outside(g.item)];

describe('connecting', () => {
  it('says beforehand what would happen, changes nothing by saying so, and then does it', async () => {
    const g = await gym();
    await g.product({ name: 'Water', variants: [{ priceAmount: 500 }] }, 3);
    h.register.addItem(g.orgId, { name: 'Water', variants: [{ price: 600 }] }, 7);
    h.register.addItem(g.orgId, { name: 'Socks' });
    const forward = await g.ok('POST', '/commerce/preview', settings(g.shop, 'outside'));
    expect(forward).toEqual({ linked: 1, created: ['Socks'], changes: ['Water: price $5.00 → $6.00'], questions: [] });
    const backward = await g.ok('POST', '/commerce/preview', settings(g.shop, 'openjim'));
    expect(backward).toEqual({ linked: 1, created: [], changes: ['Water: price $6.00 → $5.00'], questions: [] });
    expect((await g.ok('GET', '/commerce')).connection).toBeNull();
    expect((await g.ok('GET', '/products')).length).toBe(1);

    await g.connect('outside');
    expect(await g.named('Water')).toMatchObject({ keptIn: 'fake-register', variants: [{ priceAmount: 600 }] });
    expect(await g.named('Socks')).toMatchObject({ keptIn: 'fake-register', trackStock: true });
    expect((await g.ok('GET', '/commerce')).connection).toMatchObject({ owner: 'outside', busy: false, problems: 0, linked: 2, nextAttemptAt: null });
  });

  it('refuses locations that do not fit', async () => {
    const g = await gym();
    h.register.register(g.orgId).locations = [
      { id: 'main', name: 'Main register', currency: 'USD', active: true },
      { id: 'euro', name: 'Berlin', currency: 'EUR', active: true },
      { id: 'old', name: 'Old shop', currency: 'USD', active: false },
    ];
    const at = async (...externalIds: string[]) => {
      const locations = externalIds.map((externalId) => ({ locationId: g.locationId, externalId }));
      const res = await g.call('PUT', '/commerce', { ...settings(g.shop, 'outside'), locations });
      return [res.statusCode, message(res)];
    };
    expect(await at('euro')).toEqual([400, 'Berlin sells in EUR in Fake register, and your gym’s prices are in USD']);
    expect(await at('old')).toEqual([400, 'Old shop is not open in Fake register. Choose another one']);
    expect(await at('main', 'euro')).toEqual([400, 'Each location can be chosen once']);
    const foreign = await openShop(h);
    const res = await g.call('PUT', '/commerce', { ...settings(g.shop, 'outside'), locations: [{ locationId: foreign.locationId, externalId: 'main' }] });
    expect([res.statusCode, message(res)]).toEqual([400, 'Unknown location']);
  });

  it('is for those who may configure payments, and looking after it for those who manage products', async () => {
    const g = await withWater('outside');
    const desk = g.as(await addStaff(h, g.owner, 'Front desk'));
    for (const path of ['', '/log', '/links']) expect((await desk('GET', `/commerce${path}`)).statusCode).toBe(403);
    expect((await desk('POST', '/commerce/sync')).statusCode).toBe(403);
    await g.ok('POST', '/roles', { name: 'Buyer', permissions: ['retail.manage'] });
    const buyer = g.as(await addStaff(h, g.owner, 'Buyer'));
    expect((await buyer('GET', '/commerce')).statusCode).toBe(200);
    expect((await buyer('POST', '/commerce/sync')).statusCode).toBe(204);
    expect((await buyer('PUT', '/commerce', settings(g.shop, 'openjim'))).statusCode).toBe(403);
    expect((await buyer('POST', '/commerce/preview', settings(g.shop, 'openjim'))).statusCode).toBe(403);
    expect((await buyer('GET', '/commerce/fake-register/locations')).statusCode).toBe(403);
    expect((await buyer('PUT', '/commerce/fake-register/keys', { credentials: {} })).statusCode).toBe(403);
    expect((await buyer('DELETE', '/commerce')).statusCode).toBe(403);
  });

  it('keeps gyms apart', async () => {
    const [a, b] = [await withWater('outside'), await withWater('outside')];
    const [link] = await a.ok('GET', '/commerce/links');
    expect((await b.call('PUT', `/commerce/links/${link.id}`, { excluded: true })).statusCode).toBe(404);
    const [entry] = await a.log();
    expect((await b.call('POST', `/commerce/log/${entry.id}/resolve`, { action: 'exclude' })).statusCode).toBe(404);
    h.register.sell(a.orgId, a.itemVariant);
    await a.lookAgain();
    expect(await both(a)).toEqual([9, 9]);
    expect(await both(b)).toEqual([10, 10]);
    for (const table of ['commerce_connections', 'commerce_locations', 'commerce_links', 'commerce_variants', 'commerce_stock', 'commerce_log']) {
      const { rows } = await h.db.withOrg(b.orgId, (tx) => tx.execute(`select distinct org_id from ${table}`));
      expect(rows, table).toEqual([{ org_id: b.orgId }]);
    }
  });

  it('can be undone, and leaves products and the ledger as they are', async () => {
    const g = await withWater('outside');
    h.register.sell(g.orgId, g.itemVariant, 2);
    await g.lookAgain();
    await g.ok('DELETE', '/commerce');
    expect((await g.ok('GET', '/commerce')).connection).toBeNull();
    expect(await g.named('water')).toMatchObject({ keptIn: null, active: true });
    expect(await g.onHand(g.variantId)).toBe(8);
    await g.receive(g.variantId, 5);
    await g.sync();
    expect(await both(g)).toEqual([13, 8]);
    // Connected again, the sale from before is in the count already and is not taken off twice.
    await g.connect('outside');
    expect(await both(g)).toEqual([8, 8]);
    expect((await g.call('DELETE', '/commerce')).statusCode).toBe(204);
    expect((await g.call('DELETE', '/commerce')).statusCode).toBe(404);
  });

  it('shows nothing of itself to a gym that did not connect', async () => {
    const g = await gym();
    const water = await g.product({ name: 'Water' }, 2);
    const calls = h.register.calls.length;
    await g.sync();
    expect(h.register.calls.length).toBe(calls);
    expect(water.keptIn).toBeNull();
    const res = await g.call('POST', '/commerce/sync');
    expect(res.statusCode).toBe(204);
    expect(await g.log()).toEqual([]);
  });
});

describe('products kept outside', () => {
  it('are created here, follow renames and prices, and keep what is only known here', async () => {
    const g = await gym();
    const tax = await g.ok('POST', '/tax-rates', { name: 'Sales tax', percentage: 10, inclusive: false });
    const item = h.register.addItem(g.orgId, { name: 'Shirt', variants: [{ name: 'M, black', price: 2000, sku: 'S-M', barcode: '4001' }, { name: 'L, black', price: 2000 }] }, 4);
    await g.connect('outside');
    const shirt = await g.named('Shirt');
    expect(shirt.variants).toMatchObject([
      { size: 'M', color: 'black', sku: 'S-M', barcode: '4001', priceAmount: 2000, stock: [{ onHand: 4 }] },
      { size: 'L', color: 'black', priceAmount: 2000, stock: [{ onHand: 4 }] },
    ]);
    // Taxes, costs, warnings and overselling are decided here.
    const variants = shirt.variants.map(({ id, size, color, sku, barcode, priceAmount }: any) => ({ id, size, color, sku, barcode, priceAmount, taxRateId: tax.id, costAmount: 900, lowStockThreshold: 2 }));
    const form = { name: 'Shirt', description: null, categoryId: null, trackStock: true, allowOversell: true, active: true, variants };
    await g.ok('PUT', `/products/${shirt.id}`, form);
    // What is decided there is not.
    for (const change of [{ name: 'Tee' }, { active: false }, { trackStock: false }, { variants: [{ ...variants[0], priceAmount: 1 }, variants[1]] }, { variants: [variants[0]] }]) {
      const res = await g.call('PUT', `/products/${shirt.id}`, { ...form, ...change });
      expect([res.statusCode, message(res)]).toEqual([409, 'Shirt is kept in Fake register. Change its name, price, variants or whether it is sold there, and it changes here too']);
    }

    item.name = 'Gym shirt';
    item.variants[0]!.price = { amount: 2200, currency: 'USD' };
    item.variants.push(h.register.variant({ name: 'XL, black', price: 2400 }));
    await g.lookAgain();
    const after = await g.named('Gym shirt');
    expect(after).toMatchObject({ id: shirt.id, allowOversell: true });
    expect(after.variants).toMatchObject([
      { id: shirt.variants[0].id, priceAmount: 2200, taxRateId: tax.id, costAmount: 900, lowStockThreshold: 2 },
      { id: shirt.variants[1].id, priceAmount: 2000, taxRateId: tax.id },
      { size: 'XL', priceAmount: 2400, taxRateId: tax.id, costAmount: null },
    ]);
    expect((await g.said())[0]).toBe('Changed Shirt to how it is in Fake register: name “Shirt” → “Gym shirt”, price of M, black $20.00 → $22.00, added XL, black.');
    // Nothing changed, so nothing is written or said again.
    const entries = (await g.log()).length;
    await g.lookAgain();
    expect((await g.log()).length).toBe(entries);
  });

  it('are retired when they were deleted there, and only then', async () => {
    const g = await withWater('outside');
    const register = h.register.register(g.orgId);
    // Missing from the list for whatever reason, but not deleted.
    const { items } = register;
    register.items = [];
    await g.lookAgain();
    expect((await g.named('water')).active).toBe(true);
    register.items = items;
    h.register.deleteItem(g.orgId, g.item.id);
    await g.lookAgain();
    expect(await g.named('water')).toMatchObject({ active: false, keptIn: null });
    expect(await g.onHand(g.variantId)).toBe(10);
    expect((await g.said())[0]).toBe('water was deleted in Fake register, so it is no longer sold here. What it sold and its stock history stay.');
    expect(await g.ok('GET', '/commerce/links')).toEqual([]);
  });

  it('are never matched by a guess: a person decides, and can say that they are the same', async () => {
    const g = await gym();
    const one = await g.product({ name: 'Bar', variants: [{ priceAmount: 300 }] });
    await g.product({ name: 'bar', variants: [{ priceAmount: 300 }] });
    const item = h.register.addItem(g.orgId, { name: 'Bar', variants: [{ price: 350 }] }, 5);
    await g.connect('outside');
    const [problem, ...others] = await g.open();
    expect(others).toEqual([]);
    expect(problem).toMatchObject({ message: 'Bar in Fake register could be more than one product here, or more than one item there could be the same product.', problem: { actions: ['link', 'create', 'exclude'] } });
    expect(problem.problem.candidates.map((c: any) => c.name).toSorted()).toEqual(['Bar', 'bar'].toSorted());
    // Found again, it stays one entry.
    await g.lookAgain();
    expect((await g.open()).map((p) => p.id)).toEqual([problem.id]);

    const wrong = await g.call('POST', `/commerce/log/${problem.id}/resolve`, { action: 'link', candidateId: randomUUID() });
    expect([wrong.statusCode, message(wrong)]).toEqual([400, 'Choose one of the products listed']);
    await g.ok('POST', `/commerce/log/${problem.id}/resolve`, { action: 'link', candidateId: one.id });
    await g.sync();
    expect(await g.open()).toEqual([]);
    expect(await g.onHand(one.variants[0].id)).toBe(5);
    expect(await g.rows('select price_amount from product_variants where product_id = $1', [one.id])).toEqual([{ price_amount: 350 }]);
    expect((await g.log()).find((e) => e.id === problem.id).problem).toMatchObject({ resolvedBy: 'Olive Owner' });
    const again = await g.call('POST', `/commerce/log/${problem.id}/resolve`, { action: 'exclude' });
    expect([again.statusCode, message(again)]).toEqual([409, 'This has been settled already']);
    h.register.sell(g.orgId, item.variants[0]!.id);
    await g.lookAgain();
    expect(await g.onHand(one.variants[0].id)).toBe(4);
  });

  it('that a person calls new or leaves out are created or left alone', async () => {
    const g = await gym();
    for (const name of ['Bar', 'bar', 'Gel', 'gel']) await g.product({ name });
    h.register.addItem(g.orgId, { name: 'Bar' }, 5);
    const gel = h.register.addItem(g.orgId, { name: 'Gel' }, 5);
    await g.connect('outside');
    const about = async (name: string) => (await g.open()).find((p) => p.message.startsWith(name));
    await g.ok('POST', `/commerce/log/${(await about('Bar')).id}/resolve`, { action: 'create' });
    await g.ok('POST', `/commerce/log/${(await about('Gel')).id}/resolve`, { action: 'exclude' });
    await g.sync();
    expect(await g.open()).toEqual([]);
    expect((await g.ok('GET', '/products')).map((p: any) => p.name.toLowerCase()).toSorted()).toEqual(['bar', 'bar', 'bar', 'gel', 'gel']);
    // Taken in again it is matched like on the first day, and so is a question again.
    const link = (await g.ok('GET', '/commerce/links')).find((l: any) => l.name === 'Gel');
    expect(link.state).toBe('excluded');
    await g.ok('PUT', `/commerce/links/${link.id}`, { excluded: false });
    await g.sync();
    expect((await g.open()).length).toBe(1);
    // The question goes away by itself when there is nothing left to ask.
    gel.name = 'Energy gel';
    await g.lookAgain();
    expect(await g.open()).toEqual([]);
    expect(await g.named('Energy gel')).toBeTruthy();
  });

  it('that cannot be sold here are named with the reason', async () => {
    const g = await gym();
    await g.product({ name: 'Towel', variants: [{ priceAmount: 100, barcode: '77' }] });
    const add = (name: string, item: object) => h.register.addItem(g.orgId, { name, ...item });
    add('Rice', { unsupported: 'It is sold by weight.' });
    add('Donation', { variants: [{ price: null }] });
    add('Tea', { variants: [{ price: 'varies' }] });
    add('Bread', { variants: [{ price: { amount: 100, currency: 'EUR' } }] });
    add('x'.repeat(121), {});
    add('Mat', { variants: [{ name: 'A', barcode: '9' }, { name: 'B', barcode: '9' }] });
    // Matched by barcode, whatever it is called.
    add('Gym towel', { variants: [{ barcode: '77', price: 150 }] });
    await g.connect('outside');
    const problems = (await g.open()).map((p) => p.message);
    expect(problems).toHaveLength(6);
    expect(problems).toEqual(
      expect.arrayContaining([
        'Rice cannot be kept alike. It is sold by weight.',
        'Donation cannot be kept alike. The price of it is typed in at the register in Fake register, and OpenJim needs a fixed one.',
        'Tea cannot be kept alike. The price of it differs between your locations in Fake register, and OpenJim has one price for all.',
        'Bread cannot be kept alike. The price of it in Fake register is in EUR, and your gym’s prices are in USD.',
        expect.stringMatching(/^x+ cannot be kept alike\. Its name in Fake register is longer than 120 characters\. Shorten it there\.$/),
        expect.stringMatching(/^Mat cannot be kept alike\. /),
      ]),
    );
    expect((await g.ok('GET', '/products')).map((p: any) => p.name)).toEqual(['Gym towel']);
  });
});

describe('products kept in OpenJim', () => {
  it('are created there once, even when the answer is lost, and follow changes made here', async () => {
    const g = await gym();
    const shirt = await g.product({ name: 'Shirt', variants: [{ size: 'M', color: 'black', priceAmount: 2000, sku: 'S-M' }, { size: 'L', color: 'black', priceAmount: 2000 }] }, 4);
    h.register.addItem(g.orgId, { name: 'Coffee' });
    h.register.loseNextAnswer();
    await g.connect('openjim');
    await g.lookAgain();
    const items = () => h.register.register(g.orgId).items;
    expect(items().map((i) => i.name).toSorted()).toEqual(['Coffee', 'Shirt']);
    const item = h.register.item(g.orgId, 'Shirt');
    expect(item.variants).toMatchObject([{ name: 'M, black', sku: 'S-M', price: { amount: 2000 }, counted: 'all' }, { name: 'L, black' }]);
    expect(g.outside(item)).toBe(4);
    // What is only sold there is left alone there.
    expect((await g.ok('GET', '/products')).length).toBe(1);

    const [m, l] = shirt.variants;
    const own = { description: null, categoryId: null, trackStock: true, allowOversell: false, active: true };
    await g.ok('PUT', `/products/${shirt.id}`, { ...own, name: 'Gym shirt', variants: [{ id: m.id, size: 'M', color: 'black', priceAmount: 2500 }, { size: 'S', color: 'black', priceAmount: 2500 }] });
    await g.sync();
    expect(item.name).toBe('Gym shirt');
    expect(item.variants.map((v) => [v.name, v.active, (v.price as any).amount])).toEqual([['M, black', true, 2500], ['L, black', false, 2000], ['S, black', true, 2500]]);
    expect(l.id).toBe(item.variants[1]!.reference);
    await g.ok('PUT', `/products/${shirt.id}`, { ...own, name: 'Gym shirt', active: false, variants: [{ id: m.id, size: 'M', color: 'black', priceAmount: 2500 }] });
    await g.sync();
    expect(item.active).toBe(false);
  });

  it('are changed back when they were changed there, and the gym can read that', async () => {
    const g = await withWater('openjim');
    expect(g.item.name).toBe('Water');
    g.item.name = 'Aqua';
    g.item.variants[0]!.price = { amount: 900, currency: 'USD' };
    await g.lookAgain();
    expect(g.item.name).toBe('Water');
    expect((await g.said())[0]).toBe('Water was changed in Fake register, and changed back: name “Aqua” → “Water”, price $9.00 → $5.00.');
    const saves = () => h.register.calls.filter((c) => c.method === 'saveItem').length;
    const before = saves();
    await g.lookAgain();
    expect(saves()).toBe(before);
  });

  it('that were deleted there are a question, which adding again or leaving out answers', async () => {
    const g = await withWater('openjim');
    h.register.deleteItem(g.orgId, g.item.id);
    await g.lookAgain();
    const [problem] = await g.open();
    expect(problem).toMatchObject({ message: 'Water was deleted in Fake register.', problem: { actions: ['create', 'exclude'] }, product: { name: 'Water' } });
    expect(await g.named('Water')).toMatchObject({ active: true });
    await g.ok('POST', `/commerce/log/${problem.id}/resolve`, { action: 'create' });
    await g.sync();
    const again = h.register.item(g.orgId, 'Water');
    expect(again.id).not.toBe(g.item.id);
    expect(g.outside(again)).toBe(10);
    expect(await g.open()).toEqual([]);
  });

  it('that are turned down there are a problem until they are accepted', async () => {
    const g = await withWater('openjim');
    h.register.refuse(g.item.id, 'The name contains a forbidden word');
    const form = { name: 'Bad water', description: null, categoryId: null, trackStock: true, allowOversell: false, active: true, variants: [{ id: g.variantId, priceAmount: 500 }] };
    await g.ok('PUT', `/products/${g.productId}`, form);
    await g.sync();
    expect((await g.open()).map((p) => p.message)).toEqual(['Bad water could not be saved in Fake register. The name contains a forbidden word']);
    h.register.refuse(g.item.id);
    await g.lookAgain();
    expect(await g.open()).toEqual([]);
    expect(g.item.name).toBe('Bad water');
  });
});

describe('stock', () => {
  it.each(['openjim', 'outside'] as const)('sold and brought back on either side counts on both, when kept in %s', async (owner) => {
    const g = await withWater(owner);
    const sale = h.register.sell(g.orgId, g.itemVariant, 2);
    const ownSale = await g.sold({ lines: [{ variantId: g.variantId, quantity: 3 }] });
    await g.lookAgain();
    expect(await both(g)).toEqual([5, 5]);
    expect(await g.ledger(g.variantId)).toContainEqual({ kind: 'sold', quantity: -2, source: 'fake-register', external_id: sale.id, reason: null });
    h.register.sell(g.orgId, g.itemVariant, -1);
    expect((await g.giveBack(ownSale.id, [{ lineId: ownSale.lines[0].id }])).statusCode).toBeLessThan(300);
    await g.lookAgain();
    expect(await both(g)).toEqual([7, 7]);
    const sent = h.register.calls.filter((c) => c.method === 'changeStock' && (c.input as any).variantId === g.itemVariant).map((c) => [(c.input as any).as, (c.input as any).quantity]);
    expect(sent).toEqual([['sold', -3], ['returned', 1]]);
    // The stock history names the other till.
    const history = await g.ok('GET', `/stock-movements?variantId=${g.variantId}`);
    expect((history.movements ?? history).map((m: any) => m.source)).toContain('fake-register');
  });

  it('typed in there is taken over with its source when it is kept there', async () => {
    const g = await withWater('outside');
    h.register.sell(g.orgId, g.itemVariant, 1);
    h.register.recount(g.orgId, g.itemVariant, 20);
    await g.lookAgain();
    expect(await both(g)).toEqual([20, 20]);
    expect((await g.ledger(g.variantId)).slice(1)).toMatchObject([{ kind: 'sold', quantity: -1 }, { kind: 'adjusted', quantity: 11, source: 'fake-register', reason: 'Changed in Fake register' }]);
  });

  it('typed in there is put back when it is kept here, but what was sold there stays sold', async () => {
    const g = await withWater('openjim');
    h.register.sell(g.orgId, g.itemVariant, 1);
    h.register.recount(g.orgId, g.itemVariant, 20);
    await g.lookAgain();
    expect(await both(g)).toEqual([9, 9]);
    expect((await g.said())[0]).toBe('Someone changed the stock of Water at Main register in Fake register by +11. It was changed back, because the stock is kept in OpenJim.');
    await g.receive(g.variantId, 6);
    await g.sync();
    expect(await both(g)).toEqual([15, 15]);
  });

  it('kept there cannot be typed in here, while selling goes on', async () => {
    const g = await withWater('outside');
    const annex = (await g.ok('POST', '/locations', { name: 'Annex', timezone: 'America/New_York' })).id;
    const refusal = [409, 'The stock of water is kept in Fake register. Change it there, and it changes here too'];
    const change = async (body: object) => {
      const res = await g.call('POST', '/stock-changes', { requestId: randomUUID(), locationId: g.locationId, ...body });
      return [res.statusCode, message(res)];
    };
    const lines = [{ variantId: g.variantId, quantity: 1 }];
    expect(await change({ kind: 'receive', lines })).toEqual(refusal);
    expect(await change({ kind: 'adjust', variantId: g.variantId, quantity: -1, reason: 'Broken' })).toEqual(refusal);
    expect(await change({ kind: 'transfer', toLocationId: annex, lines })).toEqual(refusal);
    // A location that is not linked is counted here.
    await g.receive(g.variantId, 2, annex);
    const take = await g.ok('POST', '/stocktakes', { locationId: g.locationId });
    const counted = await g.call('PUT', `/stocktakes/${take.id}/counts/${g.variantId}`, { counted: 3 });
    expect([counted.statusCode, message(counted)]).toEqual(refusal);
    await g.sold({ lines });
    await g.sync();
    expect(await both(g)).toEqual([9, 9]);
  });

  it('is sent once when the answer is lost', async () => {
    const g = await withWater('outside');
    h.register.loseNextAnswer();
    await g.sold({ lines: [{ variantId: g.variantId, quantity: 4 }] });
    await g.sync();
    expect(g.outside(g.item)).toBe(6);
    // Meanwhile both sides sell on.
    h.register.sell(g.orgId, g.itemVariant, 1);
    await g.sold({ lines: [{ variantId: g.variantId, quantity: 1 }] });
    await g.lookAgain();
    expect(await both(g)).toEqual([4, 4]);
  });

  it('sold there while it is being compared is not counted twice or missed', async () => {
    const g = await withWater('outside');
    // Between the first list of sales and the counts, and between the counts and the second list.
    h.register.before('readStock', () => void h.register.sell(g.orgId, g.itemVariant, 1));
    await g.lookAgain();
    expect(await both(g)).toEqual([9, 9]);
    let lists = 0;
    const between = () => {
      lists += 1;
      if (lists === 1) h.register.before('listSales', between);
      else h.register.sell(g.orgId, g.itemVariant, 1);
    };
    h.register.before('listSales', between);
    await g.lookAgain();
    expect(lists).toBe(2);
    expect(await both(g)).toEqual([8, 8]);
    expect((await g.ledger(g.variantId)).filter((m) => m.source).map((m) => [m.kind, m.quantity])).toEqual([['sold', -1], ['sold', -1]]);
  });

  it('sold here while the counts are being read is not lost', async () => {
    const g = await withWater('outside');
    h.register.before('readStock', async () => void (await g.sold({ lines: [{ variantId: g.variantId, quantity: 2 }] })));
    await g.lookAgain();
    expect(await both(g)).toEqual([8, 8]);
  });

  it('comes out right when several workers compare at once', async () => {
    const g = await withWater('outside');
    h.register.sell(g.orgId, g.itemVariant, 1);
    await g.sold({ lines: [{ variantId: g.variantId, quantity: 2 }] });
    await g.ok('POST', '/commerce/sync');
    await Promise.all([g.sync(), g.sync(), g.sync()]);
    await g.lookAgain();
    expect(await both(g)).toEqual([7, 7]);
  });

  it('goes below zero rather than undoing a sale', async () => {
    const g = await withWater('outside');
    h.register.sell(g.orgId, g.itemVariant, 7);
    await g.sold({ lines: [{ variantId: g.variantId, quantity: 6 }] });
    await g.lookAgain();
    expect(await both(g)).toEqual([-3, -3]);
  });

  it('is not counted here when it is counted in part there, or is not a whole number', async () => {
    const g = await gym();
    h.register.addItem(g.orgId, { name: 'Shirt', variants: [{ name: 'M' }, { name: 'L', counted: 'none' }] }, 3);
    const nuts = h.register.addItem(g.orgId, { name: 'Nuts' }, 2.5);
    await g.connect('outside');
    expect((await g.named('Shirt')).trackStock).toBe(false);
    const problems = await g.open();
    expect(problems.map((p) => p.message).toSorted()).toEqual([
      'Fake register counts the stock of Shirt for some variations or locations only, so it is not counted here. Count all of them there, or none.',
      'The stock of Nuts at Main register in Fake register is not a whole number. Count it again there.',
    ]);
    h.register.recount(g.orgId, nuts.variants[0]!.id, 3);
    await g.lookAgain();
    expect((await g.open()).length).toBe(1);
    expect((await g.named('Nuts')).variants[0].stock).toMatchObject([{ onHand: 3 }]);
  });

  it('that cannot be changed there is a problem until it can', async () => {
    const g = await withWater('openjim');
    h.register.refuse(g.itemVariant, 'Stock is locked.');
    await g.receive(g.variantId, 5);
    await g.sync();
    expect((await g.open()).map((p) => p.message)).toEqual(['The stock of Water at Main register could not be changed in Fake register. Stock is locked.']);
    expect(await both(g)).toEqual([15, 10]);
    h.register.refuse(g.itemVariant);
    await g.lookAgain();
    expect(await both(g)).toEqual([15, 15]);
    expect(await g.open()).toEqual([]);
  });
});

describe('changing the settings', () => {
  it('hands over from one side to the other without moving stock', async () => {
    const g = await withWater('outside');
    h.register.sell(g.orgId, g.itemVariant, 1);
    await g.connect('openjim');
    expect(await both(g)).toEqual([9, 9]);
    expect((await g.named('water')).keptIn).toBeNull();
    await g.receive(g.variantId, 1);
    await g.sync();
    expect(await both(g)).toEqual([10, 10]);
  });

  it('stops a sync that began under the old ones', async () => {
    const g = await withWater('outside');
    h.register.recount(g.orgId, g.itemVariant, 30);
    h.register.before('readStock', async () => void (await g.ok('PUT', '/commerce', settings(g.shop, 'openjim'))));
    await g.lookAgain();
    // Under the old settings the thirty would have been taken over.
    expect(await both(g)).toEqual([10, 10]);
    expect((await g.ok('GET', '/commerce')).connection).toMatchObject({ owner: 'openjim', busy: false });
  });
});

describe('when something is wrong with the connection', () => {
  const minutes = (n: number) => new Date(Date.now() + n * 60_000);

  it('tries again later, tells after a few times, and catches up', async () => {
    const g = await withWater('outside');
    h.register.sell(g.orgId, g.itemVariant, 3);
    h.register.offline = true;
    try {
      await g.lookAgain();
      expect(await g.open()).toEqual([]);
      expect((await g.ok('GET', '/commerce')).connection.nextAttemptAt).not.toBeNull();
      await h.syncCommerce(g.orgId, minutes(5));
      await h.syncCommerce(g.orgId, minutes(15));
      expect((await g.open()).map((p) => p.message)).toEqual([expect.stringMatching(/^Products and stock could not be compared with Fake register 3 times in a row\./)]);
    } finally {
      h.register.offline = false;
    }
    await h.syncCommerce(g.orgId, minutes(60));
    expect(await both(g)).toEqual([7, 7]);
    expect(await g.open()).toEqual([]);
    expect((await g.ok('GET', '/commerce')).connection.nextAttemptAt).toBeNull();
  });

  it('says at once when the keys are no longer good or belong to another account, and touches nothing', async () => {
    const g = await withWater('outside');
    h.register.locked = true;
    try {
      await g.lookAgain();
    } finally {
      h.register.locked = false;
    }
    expect((await g.open()).map((p) => p.message)).toEqual(['The fake register no longer accepts the keys. Enter new ones.']);
    await g.lookAgain();
    expect(await g.open()).toEqual([]);

    const register = h.register.register(g.orgId);
    register.accountId = 'another';
    register.items = [];
    register.deleted.add(g.item.id);
    await g.lookAgain();
    expect((await g.open()).map((p) => p.message)).toEqual([expect.stringMatching(/^The keys now belong to another Fake register account, so nothing is kept alike\./)]);
    expect(await g.named('water')).toBeTruthy();
    const res = await g.call('PUT', '/commerce', settings(g.shop, 'openjim'));
    expect([res.statusCode, message(res)]).toEqual([409, 'This gym is connected to another Fake register account. Disconnect that one first']);
  });

  it('is picked up by another worker when the one at work died', async () => {
    const g = await withWater('outside');
    h.register.sell(g.orgId, g.itemVariant, 1);
    await g.rows("update commerce_connections set syncing_until = now() + interval '4 minutes', stock_due_at = null, catalogue_due_at = null where org_id = $1", [g.orgId]);
    await g.sync();
    expect(await g.onHand(g.variantId)).toBe(10);
    await h.syncCommerce(g.orgId, minutes(5));
    expect(await both(g)).toEqual([9, 9]);
  });

  it('compares now and then without being told, and forgets old entries but not open problems', async () => {
    const g = await withWater('outside');
    h.register.addItem(g.orgId, { name: 'Rice', unsupported: 'It is sold by weight.' });
    await g.lookAgain();
    h.register.sell(g.orgId, g.itemVariant, 1);
    await g.sync();
    expect(await g.onHand(g.variantId)).toBe(10);
    await g.rows("update commerce_log set created_at = now() - interval '91 days' where org_id = $1", [g.orgId]);
    await h.runJob('commerce.look-again');
    await g.sync();
    expect(await both(g)).toEqual([9, 9]);
    expect((await g.log()).map((e) => e.message)).toEqual(['Rice cannot be kept alike. It is sold by weight.']);
  });
});
