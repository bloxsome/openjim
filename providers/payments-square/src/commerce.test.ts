import { randomUUID } from 'node:crypto';
import { CommerceAccessError, CommerceRefusedError, type SaveItemInput } from '@openjim/provider-kit';
import { describe, expect, it } from 'vitest';
import { createWorld, CREDENTIALS_A, TOKEN_A } from './testing/setup.js';

const HERE = ['LMAIN'];
const usd = (amount: number) => ({ amount, currency: 'USD' });
const CATALOGUE = '/v2/catalog/object';
const CHANGES = '/v2/inventory/changes/batch-create';

const input = (fields: Partial<SaveItemInput> = {}): SaveItemInput => ({
  key: 'product-1',
  locationIds: HERE,
  name: 'Water',
  description: null,
  active: true,
  counted: true,
  variants: [{ reference: 'variant-1', name: null, sku: 'W1', barcode: null, price: usd(250), active: true }],
  ...fields,
});
const change = (variantId: string, fields: object = {}) => ({ key: randomUUID(), variantId, locationId: 'LMAIN', quantity: -1, as: 'sold' as const, firstSentAt: new Date(), ...fields });

/** One item in Square, as OpenJim reads it. */
async function read(item: object, variations?: object[], locationIds = HERE) {
  const world = createWorld();
  world.fake.addItem(TOKEN_A, { name: 'Shirt', ...item }, variations as Record<string, unknown>[]);
  return (await world.commerce.listItems('org-a', locationIds))[0];
}
const override = (location_id: string, fields: object) => ({ location_overrides: [{ location_id, ...fields }] });

describe('reading the catalogue', () => {
  it('reads every page, and leaves out what is no product', async () => {
    const { fake, commerce } = createWorld();
    fake.maxPageSize = 2;
    for (const name of ['A', 'B', 'C']) fake.addItem(TOKEN_A, { name });
    fake.addItem(TOKEN_A, { name: 'Massage', product_type: 'APPOINTMENTS_SERVICE' });
    fake.addItem(TOKEN_A, { name: 'Shake', product_type: 'FOOD_AND_BEV' });
    expect((await commerce.listItems('org-a', HERE)).map((i) => i.name)).toEqual(['A', 'B', 'C', 'Shake']);
    expect(fake.requestsTo('GET', '/v2/catalog/list')[0]!.query).toEqual({ types: 'ITEM' });
  });

  it('gives the only variation no name, but keeps a name that says something', async () => {
    expect((await read({}))!.variants[0]!.name).toBeNull();
    expect((await read({}, [{ name: '500 ml' }]))!.variants[0]!.name).toBe('500 ml');
    expect((await read({}, [{ name: 'Regular' }, { name: 'Large' }]))!.variants.map((v) => v.name)).toEqual(['Regular', 'Large']);
  });

  it('takes the price of the locations asked for', async () => {
    const own = override('L2', { price_money: usd(700) });
    const priceAt = async (locationIds: string[], fields: object = own) => (await read({}, [fields], locationIds))!.variants[0]!.price;
    expect(await priceAt(['LMAIN'])).toEqual(usd(500));
    expect(await priceAt(['L2'])).toEqual(usd(700));
    expect(await priceAt(['LMAIN', 'L2'])).toBe('varies');
    expect(await priceAt(HERE, { pricing_type: 'VARIABLE_PRICING', price_money: undefined })).toBeNull();
    // Where it is not sold, its price does not matter.
    expect(await priceAt(['LMAIN', 'L2'], { ...own, object: { absent_at_location_ids: ['L2'] } })).toEqual(usd(500));
  });

  it('knows where stock is counted', async () => {
    const countedAt = async (locationIds: string[], fields: object) => (await read({}, [fields], locationIds))!.variants[0]!.counted;
    expect(await countedAt(['LMAIN', 'L2'], {})).toBe('all');
    expect(await countedAt(['LMAIN', 'L2'], override('L2', { track_inventory: false }))).toBe('some');
    expect(await countedAt(['L2'], { track_inventory: null, ...override('L2', { track_inventory: true }) })).toBe('all');
    expect(await countedAt(HERE, { track_inventory: false })).toBe('none');
    expect(await countedAt(HERE, { stockable: false })).toBe('none');
  });

  it('knows what is no longer sold here, and what cannot be sold by the piece', async () => {
    expect(await read({ is_archived: true })).toMatchObject({ active: false });
    expect(await read({ object: { present_at_all_locations: false, present_at_location_ids: ['L2'] } })).toMatchObject({ active: false });
    expect(await read({ object: { present_at_all_locations: false, present_at_location_ids: ['LMAIN'] } })).toMatchObject({ active: true });
    expect((await read({}, [{ measurement_unit_id: 'KG' }]))!.unsupported).toContain('weight');
  });
});

describe('writing the catalogue', () => {
  it('creates an item that is sold at the chosen locations only', async () => {
    const { fake, commerce } = createWorld();
    await commerce.saveItem('org-a', input({ description: 'Still & cold' }));
    const { body } = fake.requestsTo('POST', CATALOGUE)[0]!;
    expect(body.idempotency_key.length).toBeLessThanOrEqual(45);
    const here = { present_at_all_locations: false, present_at_location_ids: HERE };
    expect(body.object).toEqual({
      type: 'ITEM',
      id: '#item',
      ...here,
      item_data: {
        product_type: 'REGULAR',
        name: 'Water',
        description_html: 'Still &amp; cold',
        variations: [
          {
            type: 'ITEM_VARIATION',
            id: '#variant-1',
            ...here,
            item_variation_data: { item_id: '#item', name: 'Regular', sku: 'W1', user_data: 'variant-1', pricing_type: 'FIXED_PRICING', price_money: usd(250), track_inventory: true },
          },
        ],
      },
    });
  });

  it('carries along everything it does not decide, because a write replaces the whole item', async () => {
    const { fake, commerce } = createWorld();
    const item = fake.addItem(TOKEN_A, { name: 'Water', tax_ids: ['TAX'], image_ids: ['IMG'], description_html: '<b>Cold</b>', is_archived: true }, [
      { name: 'Old', sku: 'OLD', upc: '036000291452', vendor: 'x', location_overrides: [{ location_id: 'LMAIN', price_money: usd(1), sold_out: true }, { location_id: 'L2', price_money: usd(2) }] },
      { name: 'Other' },
    ]);
    const [first, second] = item.item_data.variations;
    await commerce.saveItem('org-a', input({ itemId: item.id, description: 'Cold', variants: [{ ...input().variants[0]!, id: first.id, name: 'New', sku: null }] }));
    const [after] = fake.itemsOf(TOKEN_A);
    expect(after!.item_data).toMatchObject({ name: 'Water', tax_ids: ['TAX'], image_ids: ['IMG'], description_html: '<b>Cold</b>', is_archived: false });
    const [changed, untouched] = after!.item_data.variations;
    expect(changed.item_variation_data).toEqual({
      item_id: item.id,
      name: 'New',
      vendor: 'x',
      user_data: 'variant-1',
      pricing_type: 'FIXED_PRICING',
      price_money: usd(250),
      track_inventory: true,
      location_overrides: [{ location_id: 'LMAIN', sold_out: true }, { location_id: 'L2', price_money: usd(2) }],
    });
    expect(untouched).toEqual({ ...second, version: after!.version });
  });

  it('stops selling at its own locations and not at others', async () => {
    const { fake, commerce } = createWorld();
    const item = fake.addItem(TOKEN_A, { name: 'Water' });
    const save = (active: boolean) => commerce.saveItem('org-a', input({ itemId: item.id, active, variants: [] }));
    expect(await save(false)).toMatchObject({ active: false });
    expect(fake.itemsOf(TOKEN_A)[0]).toMatchObject({ present_at_all_locations: true, absent_at_location_ids: HERE });
    expect(await save(true)).toMatchObject({ active: true });
    expect(fake.itemsOf(TOKEN_A)[0]).toMatchObject({ absent_at_location_ids: [] });
  });

  it('starts over when someone changes the item at the same moment, and gives up in the end', async () => {
    const { fake, commerce } = createWorld();
    const item = fake.addItem(TOKEN_A, { name: 'Water' });
    const conflict = { errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'CONFLICT' }] };
    const current = { object: item };
    fake.respondNext(200, current);
    fake.respondNext(409, conflict);
    await commerce.saveItem('org-a', input({ itemId: item.id, name: 'Cold water', variants: [] }));
    expect(fake.itemsOf(TOKEN_A)[0]!.item_data.name).toBe('Cold water');
    for (let i = 0; i < 3; i++) {
      fake.respondNext(200, current);
      fake.respondNext(409, conflict);
    }
    await expect(commerce.saveItem('org-a', input({ itemId: item.id, variants: [] }))).rejects.toThrow('keeps changing');
  });

  it('tells a refusal, which staff must see, from trouble that passes', async () => {
    const { fake, commerce } = createWorld();
    fake.respondNext(400, { errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'INVALID_VALUE', detail: 'The UPC is not valid' }] });
    await expect(commerce.saveItem('org-a', input())).rejects.toThrow(new CommerceRefusedError('Square answered: The UPC is not valid'));
    for (const status of [429, 500]) {
      fake.respondNext(status, {});
      await expect(commerce.saveItem('org-a', input())).rejects.not.toBeInstanceOf(CommerceRefusedError);
    }
  });
});

describe('stock', () => {
  it('writes a change as an adjustment that Square can file', async () => {
    const { fake, commerce } = createWorld();
    const id = fake.addItem(TOKEN_A, { name: 'Water' }).item_data.variations[0].id as string;
    const firstSentAt = new Date(Date.now() - 60_000);
    const states = async (quantity: number, as: 'sold' | 'returned' | 'corrected') => {
      await commerce.changeStock('org-a', change(id, { quantity, as }));
      const { adjustment } = fake.requestsTo('POST', CHANGES).at(-1)!.body.changes[0];
      return [adjustment.from_state, adjustment.to_state, adjustment.quantity];
    };
    expect(await states(5, 'corrected')).toEqual(['NONE', 'IN_STOCK', '5']);
    expect(await states(-2, 'sold')).toEqual(['IN_STOCK', 'SOLD', '2']);
    expect(await states(1, 'returned')).toEqual(['UNLINKED_RETURN', 'IN_STOCK', '1']);
    expect(await states(-1, 'corrected')).toEqual(['IN_STOCK', 'WASTE', '1']);
    await commerce.changeStock('org-a', change(id, { key: 'the-key', firstSentAt }));
    expect(fake.requestsTo('POST', CHANGES).at(-1)!.body).toMatchObject({
      idempotency_key: 'the-key',
      changes: [{ type: 'ADJUSTMENT', adjustment: { reference_id: 'oj-the-key', from_location_id: 'LMAIN', to_location_id: 'LMAIN', occurred_at: firstSentAt.toISOString() } }],
    });
  });

  it('finds an old change instead of trusting that Square still knows its key', async () => {
    const { fake, commerce } = createWorld();
    const id = fake.addItem(TOKEN_A, { name: 'Water' }).item_data.variations[0].id as string;
    const sent = change(id, { quantity: 4, as: 'corrected' });
    await commerce.changeStock('org-a', sent);
    fake.forgetKeys();
    await commerce.changeStock('org-a', { ...sent, firstSentAt: new Date(Date.now() - 13 * 3_600_000) });
    expect(fake.onHand(TOKEN_A, id)).toBe(4);
    // One that never arrived is sent as if it were new: Square takes nothing older than a day.
    await commerce.changeStock('org-a', change(id, { quantity: 1, firstSentAt: new Date(Date.now() - 48 * 3_600_000) }));
    expect(fake.onHand(TOKEN_A, id)).toBe(5);
  });

  it('refuses a key that was used for something else, unless the change is there', async () => {
    const { fake, commerce } = createWorld();
    const id = fake.addItem(TOKEN_A, { name: 'Water' }).item_data.variations[0].id as string;
    const sent = change(id);
    await commerce.changeStock('org-a', sent);
    expect(await commerce.changeStock('org-a', { ...sent, firstSentAt: new Date(sent.firstSentAt.getTime() - 1000) })).toBeUndefined();
    expect(fake.onHand(TOKEN_A, id)).toBe(-1);
    fake.refuseNext(400, 'IDEMPOTENCY_KEY_REUSED');
    await expect(commerce.changeStock('org-a', change(id))).rejects.not.toBeInstanceOf(CommerceRefusedError);
  });

  it('counts online orders and refunds as sales, and nothing that a person or this application wrote', async () => {
    const { fake, commerce } = createWorld();
    const id = fake.addItem(TOKEN_A, { name: 'Water' }).item_data.variations[0].id as string;
    const { applicationId: application_id } = CREDENTIALS_A;
    fake.sell(TOKEN_A, id, 1, { to_state: 'SOLD_ONLINE' });
    fake.sell(TOKEN_A, id, 1, { to_state: 'WASTE' });
    fake.sell(TOKEN_A, id, -1, { from_state: 'UNLINKED_RETURN' });
    fake.sell(TOKEN_A, id, -1, { from_state: 'NONE' });
    fake.sell(TOKEN_A, id, 7, { transaction_id: undefined, source: { application_id } });
    fake.sell(TOKEN_A, id, 3, { source: { application_id } });
    const sales = await commerce.listSales('org-a', [id], HERE, new Date(0));
    expect(sales.map((s) => s.quantity)).toEqual([-1, 1, -3]);
  });

  it('asks in parts and reads every page', async () => {
    const { fake, commerce } = createWorld();
    fake.maxPageSize = 2;
    const ids = [1, 2, 3].map((n) => fake.addItem(TOKEN_A, { name: `Item ${n}` }).item_data.variations[0].id as string);
    for (const id of ids) fake.recount(TOKEN_A, id, 6);
    const many = [...ids, ...Array.from({ length: 150 }, (_, i) => `NONE_${i}`)];
    expect((await commerce.readStock('org-a', many, HERE)).map((c) => c.quantity)).toEqual([6, 6, 6]);
    const requests = fake.requestsTo('POST', '/v2/inventory/counts/batch-retrieve');
    expect(requests.map((r) => r.body.catalog_object_ids.length)).toEqual([100, 100, 53]);
    expect(requests[0]!.body.states).toEqual(['IN_STOCK']);
  });
});

it('says when the keys are the problem', async () => {
  const { fake, commerce, credentials } = createWorld();
  for (const status of [401, 403]) {
    fake.respondNext(status, {});
    await expect(commerce.listItems('org-a', HERE)).rejects.toBeInstanceOf(CommerceAccessError);
  }
  credentials.delete('org-a');
  await expect(commerce.readAccount('org-a')).rejects.toBeInstanceOf(CommerceAccessError);
});
