import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CommerceAccessError,
  CommerceRefusedError,
  type CommerceEvent,
  type CommerceProvider,
  type OutsideAccount,
  type OutsideItem,
  type OutsideSale,
  type OutsideVariant,
  type SaveItemInput,
  type StockChangeInput,
  type StockCount,
} from './commerce.js';
import { WebhookVerificationError, type RawWebhookRequest } from './payments.js';

interface Shelf {
  quantity: number;
  asOf: Date;
}

interface Register {
  accountId: string;
  locations: OutsideAccount['locations'];
  items: OutsideItem[];
  deleted: Set<string>;
  shelves: Map<string, Shelf>;
  sales: OutsideSale[];
  /** Answers already given, by the key of the request. */
  created: Map<string, string>;
  changes: Map<string, StockChangeInput>;
}

type NewVariant = Partial<Omit<OutsideVariant, 'id' | 'price'>> & { price?: number | OutsideVariant['price'] };
type NewItem = Partial<Omit<OutsideItem, 'variants'>> & { name: string; variants?: NewVariant[] };

const place = (variantId: string, locationId: string) => `${variantId} ${locationId}`;
const MAIN = { id: 'main', name: 'Main register', currency: 'USD', active: true };

/**
 * An outside till in memory, one per gym. Besides the port it has what people
 * do at the other side: ring things up, count, rename and delete. Only what is
 * sold and taken back there is listed as a sale, as the port asks.
 */
export class FakeCommerceProvider implements CommerceProvider {
  readonly id = 'fake-register';
  readonly displayName = 'Fake register';
  readonly webhookEvents = ['items', 'stock'];
  /** Requests made by the port's methods, to see what was sent. */
  readonly calls: { method: string; input: unknown }[] = [];
  /** While true, nothing answers. */
  offline = false;
  /** While true, the keys are not accepted. */
  locked = false;

  private readonly registers = new Map<string, Register>();
  private readonly hooks: { method: string; run: () => void | Promise<void> }[] = [];
  private readonly refusals = new Map<string, string>();
  private lost = 0;
  private counter = 0;
  private clock = 0;

  register(orgId: string): Register {
    let register = this.registers.get(orgId);
    if (!register) {
      register = { accountId: `account-of-${orgId}`, locations: [MAIN], items: [], deleted: new Set(), shelves: new Map(), sales: [], created: new Map(), changes: new Map() };
      this.registers.set(orgId, register);
    }
    return register;
  }

  // What people do at the other side ---------------------------------------------

  addItem(orgId: string, item: NewItem, stock?: number): OutsideItem {
    const made: OutsideItem = {
      description: null,
      active: true,
      ...item,
      id: this.next('item'),
      variants: (item.variants ?? [{}]).map((v) => this.variant(v)),
    };
    this.register(orgId).items.push(made);
    if (stock !== undefined) for (const v of made.variants) this.recount(orgId, v.id, stock);
    return made;
  }

  variant({ price = 500, ...fields }: NewVariant): OutsideVariant {
    return {
      reference: null,
      name: null,
      sku: null,
      barcode: null,
      counted: 'all',
      active: true,
      ...fields,
      id: this.next('variant'),
      price: typeof price === 'number' ? { amount: price, currency: 'USD' } : price,
    };
  }

  item(orgId: string, name: string): OutsideItem {
    const found = this.register(orgId).items.find((i) => i.name === name);
    if (!found) throw new Error(`Nothing at the fake register is called ${name}`);
    return found;
  }

  deleteItem(orgId: string, itemId: string): void {
    const register = this.register(orgId);
    register.items = register.items.filter((i) => i.id !== itemId);
    register.deleted.add(itemId);
  }

  /** Ring something up, or take it back with a negative number. */
  sell(orgId: string, variantId: string, quantity = 1, locationId = MAIN.id): OutsideSale {
    const shelf = this.move(orgId, variantId, locationId, -quantity);
    const sale = { id: this.next('sale'), variantId, locationId, quantity: -quantity, at: shelf.asOf };
    this.register(orgId).sales.push(sale);
    return sale;
  }

  /** Someone types in what is on the shelf. */
  recount(orgId: string, variantId: string, quantity: number, locationId = MAIN.id): void {
    this.register(orgId).shelves.set(place(variantId, locationId), { quantity, asOf: this.now() });
  }

  onHand(orgId: string, variantId: string, locationId = MAIN.id): number | undefined {
    return this.register(orgId).shelves.get(place(variantId, locationId))?.quantity;
  }

  // Trouble ------------------------------------------------------------------------

  /** Do something just before the next call of a method is answered. */
  before(method: keyof CommerceProvider, run: () => void | Promise<void>): void {
    this.hooks.push({ method, run });
  }

  /** The next change of an item or of stock is made, but its answer is lost. */
  loseNextAnswer(): void {
    this.lost += 1;
  }

  /** Turn down every change of this item or variant; without a reason, accept them again. */
  refuse(id: string, reason?: string): void {
    if (reason) this.refusals.set(id, reason);
    else this.refusals.delete(id);
  }

  // The port ---------------------------------------------------------------------------

  async readAccount(orgId: string): Promise<OutsideAccount> {
    await this.called('readAccount', orgId);
    const { accountId, locations } = this.register(orgId);
    return structuredClone({ accountId, locations });
  }

  async listItems(orgId: string, locationIds: string[]): Promise<OutsideItem[]> {
    await this.called('listItems', { locationIds });
    return structuredClone(this.register(orgId).items);
  }

  async findDeleted(orgId: string, itemIds: string[]): Promise<string[]> {
    await this.called('findDeleted', { itemIds });
    return itemIds.filter((id) => this.register(orgId).deleted.has(id));
  }

  async saveItem(orgId: string, input: SaveItemInput): Promise<OutsideItem> {
    await this.called('saveItem', input);
    const register = this.register(orgId);
    const reason = input.itemId && this.refusals.get(input.itemId);
    if (reason) throw new CommerceRefusedError(reason);
    const itemId = input.itemId ?? register.created.get(input.key);
    let item = register.items.find((i) => i.id === itemId);
    if (itemId && !item) throw new CommerceRefusedError('The item no longer exists');
    if (!item) {
      item = this.addItem(orgId, { name: input.name, variants: [] });
      register.created.set(input.key, item.id);
    }
    const { name, description, active, counted } = input;
    Object.assign(item, { name, description, active });
    for (const { id, ...fields } of input.variants) {
      let variant = item.variants.find((v) => v.id === id || (!id && v.reference === fields.reference));
      if (!variant) item.variants.push((variant = this.variant({})));
      Object.assign(variant, fields, { counted: counted ? 'all' : 'none' });
    }
    this.answer();
    return structuredClone(item);
  }

  async readStock(orgId: string, variantIds: string[], locationIds: string[]): Promise<StockCount[]> {
    await this.called('readStock', { variantIds, locationIds });
    return variantIds.flatMap((variantId) =>
      locationIds.flatMap((locationId) => {
        const shelf = this.register(orgId).shelves.get(place(variantId, locationId));
        return shelf ? [{ variantId, locationId, ...shelf }] : [];
      }),
    );
  }

  async listSales(orgId: string, variantIds: string[], locationIds: string[], since: Date): Promise<OutsideSale[]> {
    await this.called('listSales', { variantIds, locationIds, since });
    return this.register(orgId).sales.filter((s) => variantIds.includes(s.variantId) && locationIds.includes(s.locationId) && s.at > since);
  }

  async changeStock(orgId: string, input: StockChangeInput): Promise<StockCount> {
    await this.called('changeStock', input);
    const { variantId, locationId, key, quantity } = input;
    const reason = this.refusals.get(variantId);
    if (reason) throw new CommerceRefusedError(reason);
    const { changes, shelves } = this.register(orgId);
    if (!changes.has(key)) {
      changes.set(key, input);
      this.move(orgId, variantId, locationId, quantity);
    }
    this.answer();
    return { variantId, locationId, ...shelves.get(place(variantId, locationId))! };
  }

  async parseWebhook(request: RawWebhookRequest): Promise<CommerceEvent[]> {
    const given = Buffer.from(String(request.headers['x-fake-signature'] ?? ''));
    const expected = Buffer.from(this.sign(request.rawBody));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new WebhookVerificationError();
    return JSON.parse(request.rawBody.toString('utf8')) as CommerceEvent[];
  }

  signWebhook(orgId: string, events: CommerceEvent[]): RawWebhookRequest {
    const rawBody = Buffer.from(JSON.stringify(events));
    return { orgId, headers: { 'x-fake-signature': this.sign(rawBody) }, rawBody };
  }

  private sign(body: Buffer): string {
    return createHmac('sha256', 'fake-register-secret').update(body).digest('hex');
  }

  private move(orgId: string, variantId: string, locationId: string, quantity: number): Shelf {
    const { shelves } = this.register(orgId);
    const shelf = { quantity: (shelves.get(place(variantId, locationId))?.quantity ?? 0) + quantity, asOf: this.now() };
    shelves.set(place(variantId, locationId), shelf);
    return shelf;
  }

  private async called(method: keyof CommerceProvider, input: unknown): Promise<void> {
    this.calls.push({ method, input });
    const due = this.hooks.findIndex((h) => h.method === method);
    if (due >= 0) await this.hooks.splice(due, 1)[0]!.run();
    if (this.offline) throw new Error('The fake register does not answer');
    if (this.locked) throw new CommerceAccessError('The fake register no longer accepts the keys. Enter new ones.');
  }

  private answer(): void {
    if (!this.lost) return;
    this.lost -= 1;
    throw new Error('The connection was lost before the fake register answered');
  }

  private next(kind: string): string {
    this.counter += 1;
    return `${kind}-${this.counter}`;
  }

  /** Never the same moment twice. */
  private now(): Date {
    this.clock = Math.max(this.clock + 1, Date.now());
    return new Date(this.clock);
  }
}
