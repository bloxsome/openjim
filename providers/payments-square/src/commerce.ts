import {
  CommerceAccessError,
  CommerceRefusedError,
  type CommerceEvent,
  type CommerceProvider,
  type OutsideAccount,
  type OutsideItem,
  type OutsideSale,
  type RawWebhookRequest,
  type SaveItemInput,
  type StockChangeInput,
  type StockCount,
} from '@openjim/provider-kit';
import { hashKey, NOT_CONNECTED_MESSAGE, SquareAccounts, TRUST_KEY_MS } from './account.js';
import { isProduct, merge, toItem } from './catalogue.js';
import { pages, searchPages, SquareApiError, type SquareAdjustment, type SquareClient, type SquareCount, type SquareItem, type SquareLocation } from './client.js';

/** Far below any limit Square documents for lists of ids. */
const IDS_PER_REQUEST = 100;

/** Put before the key of a change made here, so that it is told from what a register did. */
const OURS = 'oj-';

/** Where goods are once they have left the shelf through a till, or before they come back over the counter. */
const SOLD = new Set(['SOLD', 'SOLD_ONLINE', 'RESERVED_FOR_SALE']);
const COMING_BACK = new Set([...SOLD, 'RETURNED_BY_CUSTOMER', 'UNLINKED_RETURN']);

/** How often to try again when someone changes an item in Square at the same moment. */
const WRITE_ATTEMPTS = 3;

/**
 * Products and stock in the Square account a gym sells from. It lives in the
 * payments package because it is the same account: one set of keys, one API
 * client, one webhook address with one signature.
 */
export class SquareCommerceProvider extends SquareAccounts implements CommerceProvider {
  readonly webhookEvents = ['catalog.version.updated', 'inventory.count.updated'];

  async readAccount(orgId: string): Promise<OutsideAccount> {
    const { locations = [] } = await this.call(orgId, (client) => client.request<{ locations?: SquareLocation[] }>('GET', '/v2/locations'));
    const accountId = locations.find((l) => l.merchant_id)?.merchant_id;
    if (!accountId) throw new Error('Square did not say whose account this is');
    return {
      accountId,
      locations: locations.flatMap((l) => (l.id ? [{ id: l.id, name: l.name ?? 'Unnamed', currency: l.currency ?? '', active: l.status === 'ACTIVE' }] : [])),
    };
  }

  async listItems(orgId: string, locationIds: string[]): Promise<OutsideItem[]> {
    const items = await this.call(orgId, (client) => all(pages<SquareItem>(client, '/v2/catalog/list', 'objects', { types: 'ITEM' })));
    return items.filter((i) => !i.is_deleted && isProduct(i)).map((i) => toItem(i, locationIds));
  }

  async findDeleted(orgId: string, itemIds: string[]): Promise<string[]> {
    const found = await this.call(orgId, async (client) => {
      const answers = [];
      for (const ids of chunks(itemIds)) {
        answers.push(await client.request<{ objects?: SquareItem[] }>('POST', '/v2/catalog/batch-retrieve', { object_ids: ids, include_deleted_objects: true }));
      }
      return answers.flatMap((a) => a.objects ?? []);
    });
    return found.filter((o) => o.is_deleted).map((o) => o.id);
  }

  /** Square replaces the whole object on a write, so it is read first and only what OpenJim decides is changed. */
  async saveItem(orgId: string, input: SaveItemInput): Promise<OutsideItem> {
    const saved = await this.call(orgId, async (client) => {
      for (let attempt = 1; ; attempt++) {
        const current = input.itemId ? await readItem(client, input.itemId) : undefined;
        const object = merge(current, input);
        try {
          const { catalog_object: written } = await client.request<{ catalog_object?: SquareItem }>('POST', '/v2/catalog/object', {
            // The version in the object makes every change a request of its own; a new item is told from others by the caller's key.
            idempotency_key: hashKey(input.key, JSON.stringify(object)),
            object,
          });
          if (!written?.id) throw new Error('Square did not return the item it saved');
          return written;
        } catch (err) {
          const changedMeanwhile = err instanceof SquareApiError && current && (err.status === 409 || err.has('VERSION_MISMATCH', 'CONFLICT'));
          if (changedMeanwhile && attempt < WRITE_ATTEMPTS) continue;
          if (changedMeanwhile) throw new Error('Someone keeps changing this item in Square', { cause: err });
          throw refusal(err);
        }
      }
    });
    return toItem(saved, input.locationIds);
  }

  async readStock(orgId: string, variantIds: string[], locationIds: string[]): Promise<StockCount[]> {
    const counts = await this.call(orgId, async (client) => {
      const found: SquareCount[] = [];
      for (const ids of chunks(variantIds)) {
        const query = { catalog_object_ids: ids, location_ids: locationIds, states: ['IN_STOCK'] };
        found.push(...(await all(searchPages<SquareCount>(client, '/v2/inventory/counts/batch-retrieve', 'counts', query))));
      }
      return found;
    });
    return counts.flatMap((c) => toCount(c) ?? []);
  }

  async listSales(orgId: string, variantIds: string[], locationIds: string[], since: Date): Promise<OutsideSale[]> {
    const { credentials } = await this.connect({ orgId });
    const adjustments = await this.call(orgId, async (client) => {
      const found: SquareAdjustment[] = [];
      for (const ids of chunks(variantIds)) found.push(...(await all(listAdjustments(client, ids, locationIds, since))));
      return found;
    });
    return adjustments.flatMap((a) => (isOurs(a, credentials.applicationId) ? [] : (toSale(a) ?? [])));
  }

  async changeStock(orgId: string, input: StockChangeInput): Promise<StockCount | undefined> {
    const { key, variantId, locationId, quantity, firstSentAt } = input;
    const reference = OURS + key;
    const madeEarlier = async (client: SquareClient) => {
      // An hour of room for clocks that disagree.
      const since = new Date(firstSentAt.getTime() - 3_600_000);
      for await (const a of listAdjustments(client, [variantId], [locationId], since)) if (a.reference_id === reference) return true;
      return false;
    };
    return this.call(orgId, async (client) => {
      const old = Date.now() - firstSentAt.getTime() > TRUST_KEY_MS;
      if (old && (await madeEarlier(client))) return undefined;
      const [from, to] = statesOf(input);
      try {
        const { counts = [] } = await client.request<{ counts?: SquareCount[] }>('POST', '/v2/inventory/changes/batch-create', {
          idempotency_key: key,
          changes: [
            {
              type: 'ADJUSTMENT',
              adjustment: {
                reference_id: reference,
                catalog_object_id: variantId,
                from_state: from,
                to_state: to,
                from_location_id: locationId,
                to_location_id: locationId,
                quantity: String(Math.abs(quantity)),
                // Square takes nothing that happened more than a day ago.
                occurred_at: (old ? new Date() : firstSentAt).toISOString(),
              },
            },
          ],
        });
        return counts.map(toCount).find((c) => c?.variantId === variantId && c.locationId === locationId);
      } catch (err) {
        if (err instanceof SquareApiError && err.has('IDEMPOTENCY_KEY_REUSED')) {
          if (await madeEarlier(client)) return undefined;
          throw err;
        }
        throw refusal(err);
      }
    });
  }

  async parseWebhook(request: RawWebhookRequest): Promise<CommerceEvent[]> {
    const { type } = await this.genuineEvent(request);
    if (type === 'inventory.count.updated') return [{ type: 'stock.changed' }];
    if (type === 'catalog.version.updated') return [{ type: 'catalogue.changed' }];
    return [];
  }

  /** Tells trouble with the keys, which only a person can end, from trouble that passes. */
  private async call<T>(orgId: string, work: (client: SquareClient) => Promise<T>): Promise<T> {
    let client: SquareClient;
    try {
      ({ client } = await this.connect({ orgId }));
    } catch (err) {
      if (err instanceof Error && err.message === NOT_CONNECTED_MESSAGE) throw new CommerceAccessError('The keys of your Square account are missing. Enter them again.');
      throw err;
    }
    try {
      return await work(client);
    } catch (err) {
      if (err instanceof SquareApiError && err.status === 401) throw new CommerceAccessError('Square no longer accepts the access token. Enter a new one.');
      if (err instanceof SquareApiError && err.status === 403) {
        throw new CommerceAccessError('The access token is not allowed to read and change products and stock in Square. Use the one on the Credentials page of your application.');
      }
      throw err;
    }
  }
}

function refusal(err: unknown): unknown {
  if (!(err instanceof SquareApiError) || !err.isRefusal) return err;
  if (err.status === 404 || err.has('NOT_FOUND')) return new CommerceRefusedError('Square no longer has it.');
  return new CommerceRefusedError(`Square answered: ${err.errors[0]?.detail ?? err.errors[0]?.code ?? `error ${err.status}`}`);
}

async function readItem(client: SquareClient, itemId: string): Promise<SquareItem> {
  try {
    const { object } = await client.request<{ object?: SquareItem }>('GET', `/v2/catalog/object/${encodeURIComponent(itemId)}`);
    if (object && !object.is_deleted) return object;
  } catch (err) {
    throw refusal(err);
  }
  throw new CommerceRefusedError('Square no longer has it.');
}

async function* listAdjustments(client: SquareClient, variantIds: string[], locationIds: string[], since: Date): AsyncGenerator<SquareAdjustment> {
  const query = { catalog_object_ids: variantIds, location_ids: locationIds, types: ['ADJUSTMENT'], updated_after: since.toISOString() };
  for await (const change of searchPages<{ adjustment?: SquareAdjustment }>(client, '/v2/inventory/changes/batch-retrieve', 'changes', query)) {
    if (change.adjustment) yield change.adjustment;
  }
}

/** The reference is what counts; the application is asked as well, in case Square ever leaves the reference out. A sale it made has a transaction. */
const isOurs = (a: SquareAdjustment, applicationId: string): boolean =>
  a.reference_id?.startsWith(OURS) || (a.source?.application_id === applicationId && !a.transaction_id && !a.refund_id);

function toSale(a: SquareAdjustment): OutsideSale | undefined {
  const sold = a.from_state === 'IN_STOCK' && SOLD.has(a.to_state ?? '');
  const back = a.to_state === 'IN_STOCK' && COMING_BACK.has(a.from_state ?? '');
  const locationId = sold ? a.from_location_id : a.to_location_id;
  const at = a.created_at ?? a.occurred_at;
  if ((!sold && !back) || !a.id || !a.catalog_object_id || !locationId || !at) return undefined;
  const quantity = Number(a.quantity);
  return { id: a.id, variantId: a.catalog_object_id, locationId, quantity: sold ? -quantity : quantity, at: new Date(at) };
}

function toCount(count: SquareCount): StockCount | undefined {
  if (count.state !== 'IN_STOCK' || !count.catalog_object_id || !count.location_id || !count.calculated_at) return undefined;
  return { variantId: count.catalog_object_id, locationId: count.location_id, quantity: Number(count.quantity ?? 0), asOf: new Date(count.calculated_at) };
}

function statesOf({ quantity, as }: StockChangeInput): [from: string, to: string] {
  if (quantity < 0) return ['IN_STOCK', as === 'sold' ? 'SOLD' : 'WASTE'];
  return [as === 'returned' ? 'UNLINKED_RETURN' : 'NONE', 'IN_STOCK'];
}

async function all<T>(list: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = [];
  for await (const entry of list) found.push(entry);
  return found;
}

function* chunks(ids: string[]): Generator<string[]> {
  for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) yield ids.slice(i, i + IDS_PER_REQUEST);
}
