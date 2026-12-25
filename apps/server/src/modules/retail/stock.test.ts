import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addStaff, startHarness, type Harness } from '../../test/harness.js';
import { openShop, type Shop } from '../../test/shop.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const secondLocation = async (shop: Shop): Promise<string> => (await shop.ok('POST', '/locations', { name: 'Annex', timezone: 'Europe/Berlin' })).id;
const message = (res: { json(): any }) => res.json().error.message as string;

describe('products', () => {
  it('have variants with a price, a tax and codes of their own', async () => {
    const shop = await openShop(h);
    const tax = await shop.ok('POST', '/tax-rates', { name: 'Sales tax', percentage: 10, inclusive: false });
    const category = await shop.ok('POST', '/product-categories', { name: 'Clothing' });
    const shirt = await shop.product({
      name: 'T-shirt',
      categoryId: category.id,
      variants: [
        { size: 'M', color: 'Black', sku: 'TS-M', barcode: '4001', priceAmount: 2500, taxRateId: tax.id, lowStockThreshold: 2 },
        { size: 'L', color: 'Black', sku: '', barcode: ' ', priceAmount: 2600 },
      ],
    });
    expect(shirt).toMatchObject({ name: 'T-shirt', category: { name: 'Clothing' }, currency: 'USD', trackStock: true, allowOversell: false, active: true });
    expect(shirt.variants).toMatchObject([
      { size: 'M', sku: 'TS-M', priceAmount: 2500, totalAmount: 2750, lowStockThreshold: 2, stock: [] },
      { size: 'L', sku: null, barcode: null, priceAmount: 2600, totalAmount: 2600 },
    ]);
    // A tax in use cannot be retired from under it.
    const retired = await shop.call('PATCH', `/tax-rates/${tax.id}`, { active: false });
    expect(retired.statusCode).toBe(409);
    expect(message(retired)).toBe('Choose another tax for these products first: T-shirt');
  });

  it('refuse codes, names of variants and references that do not fit', async () => {
    const shop = await openShop(h);
    await shop.product({ name: 'Bar', variants: [{ sku: 'BAR', barcode: '123', priceAmount: 100 }] });
    const refusal = async (body: object) => {
      const res = await shop.call('POST', '/products', { name: 'New', variants: [{ priceAmount: 100 }], ...body });
      return [res.statusCode, message(res)];
    };
    expect(await refusal({ variants: [{ priceAmount: 1, barcode: '123' }] })).toEqual([409, 'Barcode 123 already belongs to Bar']);
    expect(await refusal({ variants: [{ priceAmount: 1, sku: 'bar' }] })).toEqual([409, 'SKU BAR already belongs to Bar']);
    expect(await refusal({ variants: [{ priceAmount: 1, size: 'S', sku: 'x' }, { priceAmount: 1, size: 'M', sku: 'x' }] })).toEqual([409, 'Two variants have the same barcode or SKU']);
    expect(await refusal({ variants: [{ priceAmount: 1, size: 'M' }, { priceAmount: 1, size: 'm' }] })).toEqual([409, 'There are two variants called m']);
    expect(await refusal({ variants: [{ priceAmount: 1 }, { priceAmount: 1 }] })).toEqual([409, 'Give each variant a size or a color, to tell them apart']);
    expect(await refusal({ categoryId: randomUUID() })).toEqual([400, 'Unknown category']);
    expect(await refusal({ variants: [{ priceAmount: 1, taxRateId: randomUUID() }] })).toEqual([400, 'Unknown or inactive tax rate']);
    expect(await refusal({ variants: [{ id: randomUUID(), priceAmount: 1 }] })).toEqual([400, 'Unknown variant']);
  });

  it('can change, swap codes between variants, and drop a variant that comes back with its stock', async () => {
    const shop = await openShop(h);
    const shoe = await shop.product({ name: 'Shoe', variants: [{ size: '41', barcode: 'a', priceAmount: 100 }, { size: '42', barcode: 'b', priceAmount: 100 }] });
    const [small, large] = shoe.variants;
    await shop.receive(large.id, 4);
    const put = (body: object) => shop.call('PUT', `/products/${shoe.id}`, { name: 'Shoe', active: true, ...body });
    const swapped = await put({ variants: [{ ...small, barcode: 'b' }, { ...large, barcode: 'a' }] });
    expect(swapped.json().variants).toMatchObject([{ id: small.id, barcode: 'b' }, { id: large.id, barcode: 'a' }]);

    expect((await put({ variants: [{ id: small.id, size: '41', priceAmount: 200 }] })).json().variants).toMatchObject([{ id: small.id, priceAmount: 200 }]);
    const again = (await put({ variants: [{ id: small.id, size: '41', priceAmount: 200 }, { size: '42', priceAmount: 300 }] })).json();
    expect(again.variants[1]).toMatchObject({ id: large.id, priceAmount: 300, stock: [{ locationId: shop.locationId, onHand: 4 }] });
    expect((await put({ variants: [{ id: small.id, size: '41', priceAmount: 1 }, { id: small.id, size: '43', priceAmount: 1 }] })).statusCode).toBe(400);
    expect((await shop.call('PUT', `/products/${randomUUID()}`, { name: 'x', active: true, variants: [{ priceAmount: 1 }] })).statusCode).toBe(404);
  });

  it('are kept in categories, which can be renamed and removed', async () => {
    const shop = await openShop(h);
    const drinks = await shop.ok('POST', '/product-categories', { name: 'Drinks' });
    expect((await shop.call('POST', '/product-categories', { name: 'drinks' })).statusCode).toBe(409);
    const water = await shop.product({ categoryId: drinks.id });
    expect(await shop.ok('PATCH', `/product-categories/${drinks.id}`, { name: 'Cold drinks' })).toEqual({ id: drinks.id, name: 'Cold drinks' });
    expect(await shop.ok('GET', '/product-categories')).toEqual([{ id: drinks.id, name: 'Cold drinks' }]);
    await shop.ok('DELETE', `/product-categories/${drinks.id}`);
    expect((await shop.ok('GET', `/products/${water.id}`)).category).toBeNull();
    expect((await shop.call('DELETE', `/product-categories/${drinks.id}`)).statusCode).toBe(404);
    expect((await shop.call('PATCH', `/product-categories/${drinks.id}`, { name: 'x' })).statusCode).toBe(404);
  });
});

describe('the stock ledger', () => {
  it('says who did what and why, and on hand is always its sum', async () => {
    const shop = await openShop(h);
    const annex = await secondLocation(shop);
    const water = await shop.product({ name: 'Water' });
    const variantId = water.variants[0].id as string;
    const change = (body: object) => shop.call('POST', '/stock-changes', { requestId: randomUUID(), locationId: shop.locationId, ...body });
    const lines = (quantity: number) => ({ lines: [{ variantId, quantity }] });
    expect((await change({ kind: 'receive', ...lines(10), reason: 'Delivery 17' })).statusCode).toBe(204);
    expect((await change({ kind: 'transfer', toLocationId: annex, ...lines(4) })).statusCode).toBe(204);
    expect((await change({ kind: 'adjust', variantId, quantity: -1, reason: 'Broken' })).statusCode).toBe(204);

    const { stock } = (await shop.ok('GET', `/products/${water.id}`)).variants[0];
    expect(new Map(stock.map((s: any) => [s.locationId, s.onHand]))).toEqual(new Map([[shop.locationId, 5], [annex, 4]]));
    const ledger = await shop.ok('GET', `/stock-movements?variantId=${variantId}`);
    expect(ledger).toHaveLength(4);
    expect(ledger.reduce((sum: number, m: any) => sum + m.quantity, 0)).toBe(9);
    expect(ledger[0]).toMatchObject({ kind: 'adjusted', quantity: -1, reason: 'Broken', by: 'Olive Owner', productName: 'Water', variantName: null });
    expect(await shop.ok('GET', `/stock-movements?locationId=${annex}`)).toMatchObject([{ kind: 'transferred', quantity: 4, location: { name: 'Annex' } }]);

    const refusal = async (body: object) => message(await change(body));
    expect(await refusal({ kind: 'adjust', variantId, quantity: -6, reason: 'Broken' })).toBe('Only 5 left of Water');
    expect(await refusal({ kind: 'transfer', toLocationId: annex, ...lines(6) })).toBe('Only 5 left of Water');
    expect(await refusal({ kind: 'transfer', toLocationId: shop.locationId, ...lines(1) })).toBe('Choose two different locations');
    expect(await refusal({ kind: 'receive', lines: [{ variantId, quantity: 1 }, { variantId, quantity: 1 }] })).toBe('Each product can be listed once');
    expect(await refusal({ kind: 'receive', lines: [{ variantId: randomUUID(), quantity: 1 }] })).toBe('Product not found');
    expect(await refusal({ kind: 'receive', locationId: randomUUID(), ...lines(1) })).toBe('Unknown location');
    expect((await change({ kind: 'adjust', variantId, quantity: -1 })).statusCode).toBe(400);
    expect(await shop.onHand(variantId)).toBe(5);
  });

  it('takes a repeated request once, also when both arrive together', async () => {
    const shop = await openShop(h);
    const variantId = (await shop.product({})).variants[0].id as string;
    const body = { kind: 'receive', requestId: randomUUID(), locationId: shop.locationId, lines: [{ variantId, quantity: 3 }] };
    const sent = await Promise.all([1, 2, 3].map(() => shop.call('POST', '/stock-changes', body)));
    expect(sent.map((r) => r.statusCode)).toEqual([204, 204, 204]);
    expect(await shop.onHand(variantId)).toBe(3);
  });

  it('says so when a request is repeated with something else in it', async () => {
    const shop = await openShop(h);
    const annex = await secondLocation(shop);
    const { locationId } = shop;
    const [a, b] = [(await shop.product({}, 10)).variants[0].id, (await shop.product({ name: 'Bars' }, 10)).variants[0].id] as [string, string];
    const [first, second] = [{ variantId: a, quantity: 3 }, { variantId: b, quantity: 1 }];
    const twice = async (body: object, again: object) => {
      const send = (what: object) => shop.call('POST', '/stock-changes', what);
      const sent = { requestId: randomUUID(), locationId, ...body };
      expect((await send(sent)).statusCode).toBe(204);
      const before = [await shop.onHand(a), await shop.onHand(b)];
      const res = await send({ ...sent, ...again });
      expect([await shop.onHand(a), await shop.onHand(b)]).toEqual(before);
      return res.statusCode === 409 ? res.json().error.code : res.statusCode;
    };
    const receive = { kind: 'receive', lines: [first, second], reason: 'Delivery 17' };
    expect(await twice(receive, { lines: [second, first] })).toBe(204);
    for (const again of [{ lines: [{ ...first, quantity: 30 }, second] }, { lines: [first] }, { reason: undefined }, { locationId: annex }]) {
      expect(await twice(receive, again)).toBe('already_sent');
    }
    const transfer = { kind: 'transfer', toLocationId: annex, lines: [second] };
    expect(await twice(transfer, {})).toBe(204);
    expect(await twice(transfer, { locationId: annex, toLocationId: locationId })).toBe('already_sent');
    const adjust = { kind: 'adjust', variantId: a, quantity: 2, reason: 'Found' };
    expect(await twice(adjust, {})).toBe(204);
    expect(await twice(adjust, { quantity: -2 })).toBe('already_sent');
    expect(await twice(adjust, { kind: 'receive', lines: [{ variantId: a, quantity: 2 }] })).toBe('already_sent');
  });

  it('cannot be changed or thinned out, not even by code that has a bug', async () => {
    const shop = await openShop(h);
    const variantId = (await shop.product({}, 3)).variants[0].id as string;
    for (const statement of ['update stock_movements set quantity = 5', 'delete from stock_movements']) {
      const refused = h.db.withOrg(shop.orgId, (tx) => tx.execute(statement));
      await expect(refused).rejects.toMatchObject({ cause: { message: expect.stringContaining('permission denied') } });
    }
    expect(await shop.onHand(variantId)).toBe(3);
  });

  it('leaves out what is not counted', async () => {
    const shop = await openShop(h);
    const coffee = await shop.product({ name: 'Coffee', trackStock: false });
    const variantId = coffee.variants[0].id as string;
    const res = await shop.call('POST', '/stock-changes', { kind: 'receive', requestId: randomUUID(), locationId: shop.locationId, lines: [{ variantId, quantity: 3 }] });
    expect([res.statusCode, message(res)]).toEqual([409, 'The stock of Coffee is not counted']);
    await shop.sold({ lines: [{ variantId, quantity: 2 }] });
    expect(await shop.onHand(variantId)).toBe(0);
    expect((await shop.ok('GET', `/till?locationId=${shop.locationId}`)).items[0]).toMatchObject({ name: 'Coffee', onHand: null });
  });
});

describe('a stocktake', () => {
  it('records the difference as an adjustment, and sales during the count do no harm', async () => {
    const shop = await openShop(h);
    const water = (await shop.product({ name: 'Water' }, 10)).variants[0].id as string;
    const bar = (await shop.product({ name: 'Bar' }, 5)).variants[0].id as string;
    const untouched = (await shop.product({ name: 'Towel' }, 7)).variants[0].id as string;
    const take = await shop.ok('POST', '/stocktakes', { locationId: shop.locationId });
    expect((await shop.call('POST', '/stocktakes', { locationId: shop.locationId })).statusCode).toBe(409);
    const count = (variantId: string, counted: number | null) => shop.call('PUT', `/stocktakes/${take.id}/counts/${variantId}`, { counted });

    await shop.sold({ lines: [{ variantId: water, quantity: 1 }] });
    expect((await count(water, 8)).json().counts).toEqual([{ variantId: water, counted: 8, expected: 9 }]);
    await shop.sold({ lines: [{ variantId: water, quantity: 2 }] });
    await count(bar, 1);
    expect((await count(bar, 5)).json()).toMatchObject({ countedVariants: 2 });
    await count(untouched, 0);
    expect((await count(untouched, null)).json()).toMatchObject({ countedVariants: 2 });

    const done = await shop.ok('POST', `/stocktakes/${take.id}/finish`);
    expect(done).toMatchObject({ status: 'finished', startedBy: 'Olive Owner', finishedAt: expect.any(String) });
    expect([await shop.onHand(water), await shop.onHand(bar), await shop.onHand(untouched)]).toEqual([6, 5, 7]);
    expect((await shop.ok('GET', `/stock-movements?variantId=${water}`))[0]).toMatchObject({ kind: 'adjusted', quantity: -1, reason: 'Stocktake' });
    expect((await count(water, 1)).statusCode).toBe(409);
    expect((await shop.call('POST', `/stocktakes/${take.id}/finish`)).statusCode).toBe(409);
    expect(await shop.ok('GET', '/stocktakes')).toMatchObject([{ id: take.id, countedVariants: 2 }]);
  });

  it('can be dropped, and refuses what it cannot count', async () => {
    const shop = await openShop(h);
    const water = (await shop.product({}, 10)).variants[0].id as string;
    const coffee = (await shop.product({ name: 'Coffee', trackStock: false })).variants[0].id as string;
    const take = await shop.ok('POST', '/stocktakes', { locationId: shop.locationId });
    const count = (variantId: string) => shop.call('PUT', `/stocktakes/${take.id}/counts/${variantId}`, { counted: 1 });
    expect((await count(coffee)).statusCode).toBe(409);
    expect((await count(randomUUID())).statusCode).toBe(404);
    await count(water);
    expect(await shop.ok('POST', `/stocktakes/${take.id}/cancel`)).toMatchObject({ status: 'canceled' });
    expect(await shop.onHand(water)).toBe(10);
    await shop.ok('POST', '/stocktakes', { locationId: shop.locationId });
    expect((await shop.call('GET', `/stocktakes/${randomUUID()}`)).statusCode).toBe(404);
    expect((await shop.call('POST', `/stocktakes/${randomUUID()}/finish`)).statusCode).toBe(404);
  });
});

describe('who may do what', () => {
  it('lets the front desk sell but not change products or stock, and coaches do neither', async () => {
    const shop = await openShop(h);
    const water = await shop.product({}, 5);
    const desk = shop.as(await addStaff(h, shop.owner, 'Front desk'));
    const coach = shop.as(await addStaff(h, shop.owner, 'Coach'));
    expect((await desk('GET', '/products')).statusCode).toBe(200);
    expect((await coach('GET', '/products')).statusCode).toBe(403);
    const sale = { requestId: randomUUID(), locationId: shop.locationId, personId: null, expectedAmount: 500, payment: { type: 'cash' }, lines: [{ variantId: water.variants[0].id, quantity: 1 }] };
    expect((await coach('POST', '/sales', sale)).statusCode).toBe(403);
    expect((await desk('POST', '/sales', sale)).statusCode).toBe(201);
    const managing = [
      ['POST', '/products', { name: 'x', variants: [{ priceAmount: 1 }] }],
      ['PUT', `/products/${water.id}`, { name: 'x', active: true, variants: [{ priceAmount: 1 }] }],
      ['POST', '/product-categories', { name: 'x' }],
      ['POST', '/stock-changes', { kind: 'receive', requestId: randomUUID(), locationId: shop.locationId, lines: [{ variantId: water.variants[0].id, quantity: 1 }] }],
      ['GET', '/stock-movements'],
      ['POST', '/stocktakes', { locationId: shop.locationId }],
      ['GET', '/card-readers'],
    ] as const;
    for (const [method, path, body] of managing) expect([path, (await desk(method, path, body)).statusCode]).toEqual([path, 403]);
    const admin = shop.as(await addStaff(h, shop.owner, 'Admin'));
    for (const [method, path, body] of managing.slice(3)) expect((await admin(method, path, body)).statusCode).toBeLessThan(300);
  });

  it('keeps gyms apart', async () => {
    const [ours, theirs] = [await openShop(h), await openShop(h)];
    const water = await theirs.product({ name: 'Theirs' }, 5);
    const variantId = water.variants[0].id as string;
    const sale = await theirs.sold({ lines: [{ variantId, quantity: 1 }] });
    const lines = [{ variantId, quantity: 1 }];
    expect(await ours.ok('GET', '/products')).toEqual([]);
    expect(await ours.ok('GET', '/sales')).toEqual([]);
    expect((await ours.call('GET', `/products/${water.id}`)).statusCode).toBe(404);
    expect((await ours.call('GET', `/sales/${sale.id}`)).statusCode).toBe(404);
    expect((await ours.call('POST', '/till/quote', { locationId: ours.locationId, personId: null, lines })).statusCode).toBe(400);
    expect((await ours.call('GET', `/till?locationId=${theirs.locationId}`)).statusCode).toBe(400);
    expect((await ours.giveBack(sale.id, [{ lineId: sale.lines[0].id }])).statusCode).toBe(404);
    expect((await ours.call('POST', '/stock-changes', { kind: 'receive', requestId: randomUUID(), locationId: ours.locationId, lines })).statusCode).toBe(404);
    expect((await theirs.as(ours.owner)('GET', '/products')).statusCode).toBeGreaterThanOrEqual(403);
    expect(await theirs.onHand(variantId)).toBe(4);
  });
});
