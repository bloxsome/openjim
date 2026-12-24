import { randomUUID } from 'node:crypto';
import type { api } from '@openjim/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { addStaff, startHarness, type Actor, type Harness } from '../../test/harness.js';
import { figuresOf, table, type Report } from '../../test/reporting.js';
import { openShop, type Shop } from '../../test/shop.js';

/**
 * Sales made at the till and then moved to 2024. A shirt is $20 plus 10% tax
 * and costs the gym $8, later $25 and $9. A bottle is $10, has no tax, and
 * nobody has said what it costs.
 */
let h: Harness;
let shop: Shop;
let shirt: string;
let bottle: string;
let march: Report;

const MARCH = { from: '2024-03-01', to: '2024-03-31' };
type Sale = z.infer<typeof api.Sale>;

const report = async (query: Record<string, string>, who: Actor = shop.owner): Promise<Report> => {
  const res = await shop.as(who)('GET', `/reports/shop?${new URLSearchParams(query)}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};
const set = (sql: string, ...params: unknown[]) => h.db.pool.query(sql, params);

/** Sell at the till, and make it as if it had been then. */
async function sell(at: string, lines: Array<{ variantId: string; quantity: number; discount?: { amount: number; reason: string } }>, locationId = shop.locationId): Promise<Sale> {
  const sale = (await shop.sold({ lines })) as Sale;
  await set('update sales set created_at = $2, location_id = $3 where id = $1', sale.id, at, locationId);
  return sale;
}

async function giveBack(sale: Sale, at: string, line: { variantId: string; quantity: number; restock: boolean }) {
  const { rows } = await set('select l.id from invoice_lines l join sales s on s.invoice_id = l.invoice_id where s.id = $1 and l.variant_id = $2', sale.id, line.variantId);
  const res = await shop.giveBack(sale.id, [{ lineId: rows[0].id, quantity: line.quantity, restock: line.restock }]);
  expect(res.statusCode, res.body).toBeLessThan(300);
  await set('update refunds set created_at = $2 where id in (select refund_id from sale_returns where sale_id = $1)', sale.id, at);
  await set('update sale_returns set created_at = $2 where sale_id = $1', sale.id, at);
}

/** Money given back without any goods. */
const refund = (sale: Sale, at: string, amount: number, status = 'succeeded') =>
  set(
    `insert into refunds (org_id, payment_id, provider, status, amount, currency, idempotency_key, created_at)
       select p.org_id, p.id, 'manual', $4, $3, p.currency, $5, $2 from payments p join sales s on s.invoice_id = p.invoice_id where s.id = $1`,
    sale.id, at, amount, status, randomUUID(),
  );

beforeAll(async () => {
  h = await startHarness();
  shop = await openShop(h);
  const taxRateId = (await shop.ok('POST', '/tax-rates', { name: 'Sales tax', percentage: 10, inclusive: false })).id;
  const paris = (await shop.ok('POST', '/locations', { name: 'Paris', timezone: 'Europe/Paris' })).id;
  const made = await shop.product({ name: 'Shirt', variants: [{ priceAmount: 2000, costAmount: 800, taxRateId }] }, 50);
  shirt = made.variants[0].id;
  bottle = (await shop.product({ name: 'Bottle', variants: [{ priceAmount: 1000 }] }, 50)).variants[0].id;

  // Half an hour before March begins in New York.
  await sell('2024-03-01T04:30:00Z', [{ variantId: shirt, quantity: 1 }]);
  // 3 shirts less $6: $54 and $5.40 tax. 2 bottles: $20.
  const large = await sell('2024-03-10T16:00:00Z', [{ variantId: shirt, quantity: 3, discount: { amount: 600, reason: 'Damaged box' } }, { variantId: bottle, quantity: 2 }]);
  // Called off later.
  const off = await sell('2024-03-11T16:00:00Z', [{ variantId: shirt, quantity: 5 }]);
  await set("update invoices set status = 'void' where id = (select invoice_id from sales where id = $1)", off.id);

  await shop.ok('PUT', `/products/${made.id}`, { name: 'Shirt', active: true, variants: [{ id: shirt, priceAmount: 2500, costAmount: 900, taxRateId }] });
  // Half an hour before March ends, in summer time: $25 and $2.50 tax, of which $11 goes back, $1 of it tax.
  const last = await sell('2024-04-01T03:30:00Z', [{ variantId: shirt, quantity: 1 }]);
  await refund(last, '2024-04-01T03:45:00Z', 1100);
  // A refund the bank rejected gave nothing back.
  await refund(last, '2024-04-01T03:50:00Z', 500, 'failed');
  // It is April in Paris by then.
  await sell('2024-03-31T22:30:00Z', [{ variantId: shirt, quantity: 1 }], paris);
  // One of the three shirts comes back and can be sold again: $18 and $1.80 tax.
  await giveBack(large, '2024-03-25T16:00:00Z', { variantId: shirt, quantity: 1, restock: true });

  // May: a shirt ($27.50) and a bottle ($10), of which $10 is refunded: $7.33 on the shirt, 67 cents of it tax, and $2.67 on the bottle.
  const mixed = await sell('2024-05-06T16:00:00Z', [{ variantId: shirt, quantity: 1 }, { variantId: bottle, quantity: 1 }]);
  await refund(mixed, '2024-05-07T16:00:00Z', 1000);
  // June: a shirt that comes back damaged.
  await giveBack(await sell('2024-06-03T16:00:00Z', [{ variantId: shirt, quantity: 1 }]), '2024-06-04T16:00:00Z', { variantId: shirt, quantity: 1, restock: false });

  march = await report(MARCH);
});

afterAll(() => h.close());

describe('the shop report', () => {
  it('goes by the day of the sale at its location, without sales that were called off', () => {
    expect(figuresOf(march)).toMatchObject({
      units_sold: [6, 1],
      units_returned: [1, 0],
      // 54 + 20 + 25, minus 18 and 10
      'shop_net USD': [7100, 2000],
      'shop_refunded USD': [2800, 0],
      // Shirts: 54 + 25 - 28 = 51 against 2 x 8 + 9 = 25
      'margin USD': [2600, 1200],
      'margin_rate USD': [2600 / 5100, 0.6],
    });
    expect(table(march, 'products', ['product', 'units_sold', 'units_returned', 'shop_net', 'shop_discount', 'shop_refunded', 'shop_tax'])).toEqual([
      ['Shirt', 4, 1, 5100, 600, 2800, 540 + 250 - 180 - 100],
      ['Bottle', 2, 0, 2000, 0, 0, 0],
    ]);
  });

  it('keeps the cost of the day of the sale, and does not guess one', () => {
    expect(table(march, 'margins', ['product', 'margin', 'shop_cost', 'units_without_cost'])).toEqual([['Shirt', 2600, 2500, 0], ['Bottle', null, null, 2]]);
  });

  it('divides a refund over what was sold, tax and all, to the cent', async () => {
    const may = await report({ from: '2024-05-01', to: '2024-05-31' });
    expect(table(may, 'products', ['product', 'shop_net', 'shop_refunded', 'shop_tax'])).toEqual([['Shirt', 2500 - 666, 666, 250 - 67], ['Bottle', 1000 - 267, 267, 0]]);
  });

  it('counts goods that come back damaged as a loss', async () => {
    const june = await report({ from: '2024-06-01', to: '2024-06-30' });
    expect(table(june, 'margins', ['product', 'shop_net', 'shop_cost', 'margin', 'margin_rate'])).toEqual([['Shirt', 0, 900, -900, null]]);
  });

  it('narrows to one location and exports the same table', async () => {
    const query = { ...MARCH, locationId: shop.locationId, section: 'products' };
    const APRIL = { from: '2024-04-01', to: '2024-04-30' };
    expect(figuresOf(await report(APRIL)).units_sold).toEqual([1, 6]);
    expect(figuresOf(await report({ ...APRIL, locationId: shop.locationId })).units_sold).toEqual([0, 6]);
    const file = await shop.call('GET', `/reports/shop/csv?${new URLSearchParams(query)}`);
    expect(file.body).toBe(
      '\uFEFFProduct,Currency,Units sold,Units returned,Net sales,Discounts,Refunded,Sales tax\r\nShirt,USD,4,1,51.00,6.00,28.00,5.10\r\nBottle,USD,2,0,20.00,0.00,0.00,0.00\r\n',
    );
  });

  it('keeps currencies apart', async () => {
    const mug = (await shop.product({ name: 'Mug', variants: [{ priceAmount: 700, costAmount: 300 }] }, 10)).variants[0].id;
    const sale = await sell('2024-08-05T16:00:00Z', [{ variantId: mug, quantity: 2 }]);
    await set("update invoices set currency = 'EUR' where id = (select invoice_id from sales where id = $1)", sale.id);
    await sell('2024-08-06T16:00:00Z', [{ variantId: bottle, quantity: 1 }]);
    const august = await report({ from: '2024-08-01', to: '2024-08-31' });
    expect(figuresOf(august)).toMatchObject({ units_sold: [3, 0], 'shop_net EUR': [1400, 0], 'margin EUR': [800, 0], 'shop_net USD': [1000, 0], 'margin USD': [null, 0] });
    expect(table(august, 'products', ['product', 'currency', 'shop_net'])).toEqual([['Mug', 'EUR', 1400], ['Bottle', 'USD', 1000]]);
  });
});

describe('stock', () => {
  it('is valued as of now, and what hardly sells is pointed out', async () => {
    const own = await openShop(h);
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const stock = async (name: string, variant: object, moves: Array<[kind: string, quantity: number, daysAgo: number]>, extra: object = {}) => {
      const { id } = (await own.product({ name, variants: [variant], allowOversell: true, ...extra })).variants[0];
      for (const [kind, quantity, days] of moves) {
        await set('insert into stock_movements (org_id, variant_id, location_id, kind, quantity, created_at) values ($1, $2, $3, $4, $5, $6)', own.orgId, id, own.locationId, kind, quantity, daysAgo(days));
      }
      return id as string;
    };
    // 9 left of 10, one sold 100 days ago and none since.
    await stock('Belt', { priceAmount: 3000, costAmount: 1000 }, [['received', 10, 120], ['sold', -1, 100]]);
    await stock('Cap', { priceAmount: 1500 }, [['received', 10, 10]]);
    await stock('Tape', { priceAmount: 500, costAmount: 200 }, [['received', 3, 10], ['sold', -5, 5]]);
    await stock('Coffee', { priceAmount: 300 }, [], { trackStock: false });
    // Sells 4 in 90 days: 8 left would last 180 days, which is not too long, and 9 would.
    const wraps = await stock('Wraps', { priceAmount: 1000, costAmount: 400 }, [['received', 12, 120]]);
    await own.sold({ lines: [{ variantId: wraps, quantity: 4 }] });
    const read = async (who: Actor = own.owner): Promise<Report> => (await own.as(who)('GET', '/reports/shop')).json();

    let now = await read();
    expect(figuresOf(now)).toMatchObject({ 'stock_cost USD': [9 * 1000 + 8 * 400, null], 'stock_price USD': [9 * 3000 + 10 * 1500 + 8 * 1000, null] });
    expect(table(now, 'stock', ['item', 'on_hand', 'stock_price', 'stock_cost'])).toEqual([
      ['Belt', 9, 27000, 9000], ['Cap', 10, 15000, null], ['Wraps', 8, 8000, 3200], ['Tape', -2, 0, 0],
    ]);
    const lastSold = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(daysAgo(100)));
    expect(table(now, 'slow', ['item', 'on_hand', 'sold', 'last_sold'])).toEqual([['Belt', 9, 0, lastSold]]);
    await own.receive(wraps, 1);
    now = await read();
    expect(table(now, 'slow', ['item', 'sold'])).toEqual([['Belt', 0], ['Wraps', 4]]);

    // Someone who may see reports but no money still learns what sells and what is left.
    const coach = await addStaff(h, own.owner, 'Coach');
    const seen = await read(coach);
    expect(figuresOf(seen)).toEqual({ units_sold: [4, 0], units_returned: [0, 0] });
    expect(seen.sections.map((s) => s.key)).toEqual(['over_time', 'products', 'stock', 'slow']);
    expect(seen.sections.flatMap((s) => s.columns).filter((c) => c.unit === 'money' || c.key === 'currency')).toEqual([]);
    expect(seen.sections.flatMap((s) => s.rows.flatMap(Object.keys)).filter((key) => /shop_|stock_|margin|currency/.test(key))).toEqual([]);
    expect((await own.as(coach)('GET', '/reports/shop/csv?section=margins')).statusCode).toBe(404);
  });

  it('shows what a product costs only to those who buy it in or see the money', async () => {
    const own = await openShop(h);
    const { id } = await own.product({ variants: [{ priceAmount: 500, costAmount: 200 }] });
    const costs = async (role: string) => (await own.as(await addStaff(h, own.owner, role))('GET', `/products/${id}`)).json().variants[0];
    expect((await costs('Admin')).costAmount).toBe(200);
    expect(await costs('Front desk')).not.toHaveProperty('costAmount');
  });
});
