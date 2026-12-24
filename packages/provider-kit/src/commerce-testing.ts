import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CommerceRefusedError, type CommerceProvider, type SaveItemInput } from './commerce.js';
import { WebhookVerificationError, type RawWebhookRequest } from './payments.js';

export interface CommerceProviderHarness {
  provider: CommerceProvider;
  orgId: string;
  /** A location that sells, and its currency. */
  locationId: string;
  currency: string;
  /** Someone sells this many at the outside till; a negative number is brought back. */
  sellThere(variantId: string, quantity: number): Promise<void>;
  /** Someone types in how many there are. */
  recountThere(variantId: string, quantity: number): Promise<void>;
  deleteThere(itemId: string): Promise<void>;
  /** Signed reports that stock and products changed. */
  stockWebhook(): Promise<RawWebhookRequest>;
  catalogueWebhook(): Promise<RawWebhookRequest>;
  /** Correctly signed, then altered. */
  tamperedWebhook(): Promise<RawWebhookRequest>;
}

/**
 * Contract every commerce adapter must pass. Call from the adapter's test file:
 *
 *   describeCommerceProviderContract('square', async () => harness)
 */
export function describeCommerceProviderContract(name: string, makeHarness: () => Promise<CommerceProviderHarness>): void {
  describe(`commerce provider contract: ${name}`, () => {
    const START = new Date(Date.now() - 3_600_000);

    async function setup() {
      const h = await makeHarness();
      const { provider, orgId, locationId, currency } = h;
      const shirt = (): SaveItemInput => ({
        key: randomUUID(),
        locationIds: [locationId],
        name: 'T-shirt',
        description: 'Soft & light.\nWash at 30°.',
        active: true,
        counted: true,
        variants: [
          { reference: randomUUID(), name: 'M, black', sku: 'TS-M', barcode: '036000291452', price: { amount: 2500, currency }, active: true },
          { reference: randomUUID(), name: 'L, black', sku: null, barcode: null, price: { amount: 2700, currency }, active: true },
        ],
      });
      const listed = async (itemId: string) => (await provider.listItems(orgId, [locationId])).find((i) => i.id === itemId);
      const onHand = async (variantId: string) => (await provider.readStock(orgId, [variantId], [locationId]))[0]?.quantity;
      const sales = (variantId: string, since = START) => provider.listSales(orgId, [variantId], [locationId], since);
      const change = (variantId: string, quantity: number, extra: object = {}) =>
        provider.changeStock(orgId, { key: randomUUID(), variantId, locationId, quantity, as: 'corrected', firstSentAt: new Date(), ...extra });
      return { ...h, shirt, listed, onHand, sales, change };
    }

    it('has an id usable in addresses and tells one account from another', async () => {
      const { provider, orgId, locationId, currency } = await setup();
      expect(provider.id).toMatch(/^[a-z][a-z0-9-]*$/);
      const account = await provider.readAccount(orgId);
      expect(account.accountId).toBeTruthy();
      expect(account.locations).toContainEqual(expect.objectContaining({ id: locationId, currency, active: true }));
      expect((await provider.readAccount(orgId)).accountId).toBe(account.accountId);
    });

    it('creates an item once and lists it as it was written', async () => {
      const { provider, orgId, shirt, listed } = await setup();
      const input = shirt();
      const made = await provider.saveItem(orgId, input);
      expect((await provider.saveItem(orgId, input)).id).toBe(made.id);
      const found = await listed(made.id);
      expect(found).toEqual(made);
      expect(found).toMatchObject({ name: 'T-shirt', description: input.description, active: true });
      expect(found!.unsupported).toBeUndefined();
      expect(found!.variants).toEqual(input.variants.map((v) => ({ ...v, id: expect.any(String), counted: 'all' })));
    });

    it('changes an item, adds and retires variants, and leaves the ones it is not told about alone', async () => {
      const { provider, orgId, shirt, listed } = await setup();
      const input = shirt();
      const made = await provider.saveItem(orgId, input);
      const [medium, large] = made.variants;
      const small = { ...input.variants[0]!, reference: randomUUID(), name: 'S, black', sku: 'TS-S', barcode: null };
      const renamed = { ...input, itemId: made.id, name: 'Club shirt', description: null };
      await provider.saveItem(orgId, { ...renamed, variants: [{ ...input.variants[0]!, id: medium!.id, active: false }, small] });
      const after = (await listed(made.id))!;
      expect(after).toMatchObject({ name: 'Club shirt', description: null, active: true });
      expect(after.variants.find((v) => v.id === medium!.id)).toMatchObject({ active: false });
      expect(after.variants.find((v) => v.id === large!.id)).toEqual(large);
      expect(after.variants.find((v) => v.reference === small.reference)).toMatchObject({ name: 'S, black', sku: 'TS-S', active: true });

      await provider.saveItem(orgId, { ...renamed, active: false, variants: [] });
      expect(await listed(made.id)).toMatchObject({ active: false });
      await provider.saveItem(orgId, { ...renamed, variants: [{ ...input.variants[0]!, id: medium!.id }] });
      expect(await listed(made.id)).toMatchObject({ active: true });
    });

    it('counts a change of stock once, however often it is sent', async () => {
      const { provider, orgId, shirt, onHand, change, sales } = await setup();
      const [variant] = (await provider.saveItem(orgId, shirt())).variants;
      const { id } = variant!;
      expect(await onHand(id)).toBeUndefined();
      const key = randomUUID();
      const firstSentAt = new Date();
      await change(id, 10, { key, firstSentAt });
      await change(id, 10, { key, firstSentAt });
      const longAgo = new Date(Date.now() - 20 * 3_600_000);
      await change(id, 10, { key, firstSentAt: longAgo });
      expect(await onHand(id)).toBe(10);
      const answer = await change(id, -3, { as: 'sold' });
      if (answer) expect(answer.quantity).toBe(7);
      await change(id, 1, { as: 'returned' });
      expect(await onHand(id)).toBe(8);
      expect(await sales(id), 'what OpenJim wrote is not a sale made there').toEqual([]);
    });

    it('lists what was sold and brought back there, but not a new count', async () => {
      const { provider, orgId, shirt, onHand, change, sales, sellThere, recountThere } = await setup();
      const { id } = (await provider.saveItem(orgId, shirt())).variants[0]!;
      await change(id, 10);
      await sellThere(id, 2);
      await sellThere(id, -1);
      await recountThere(id, 20);
      expect(await onHand(id)).toBe(20);
      const listed = await sales(id);
      expect(listed.map((s) => s.quantity).toSorted((a, b) => a - b)).toEqual([-2, 1]);
      expect(new Set(listed.map((s) => s.id)).size).toBe(2);
      expect((await sales(id)).map((s) => s.id).toSorted()).toEqual(listed.map((s) => s.id).toSorted());
      expect(await sales(id, new Date(Date.now() + 60_000))).toEqual([]);
    });

    it('knows a deleted item from one it has never seen, and refuses to change it', async () => {
      const { provider, orgId, shirt, listed, deleteThere } = await setup();
      const input = shirt();
      const made = await provider.saveItem(orgId, input);
      expect(await provider.findDeleted(orgId, [made.id])).toEqual([]);
      await deleteThere(made.id);
      expect(await listed(made.id)).toBeUndefined();
      expect(await provider.findDeleted(orgId, [made.id, 'never-heard-of'])).toEqual([made.id]);
      await expect(provider.saveItem(orgId, { ...input, itemId: made.id, variants: [] })).rejects.toBeInstanceOf(CommerceRefusedError);
    });

    it('says what a genuine webhook is about and rejects a forged one', async () => {
      const { provider, stockWebhook, catalogueWebhook, tamperedWebhook } = await setup();
      expect(await provider.parseWebhook(await stockWebhook())).toEqual([{ type: 'stock.changed' }]);
      expect(await provider.parseWebhook(await catalogueWebhook())).toEqual([{ type: 'catalogue.changed' }]);
      await expect(provider.parseWebhook(await tamperedWebhook())).rejects.toBeInstanceOf(WebhookVerificationError);
    });
  });
}
