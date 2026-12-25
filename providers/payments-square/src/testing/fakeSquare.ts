/**
 * A small in-memory stand-in for the Square endpoints the adapter calls, used
 * through an injected `fetch`. Field names, limits and states follow the types
 * and comments published in Square's own `square` npm package (47.0.0, API
 * version 2026-12-16), and a field or a length they do not allow is refused.
 *
 * Where they are silent it models the author's reading of Square's behavior,
 * for example that a repeated idempotency key gets the first answer again. It
 * is not Square: a test passing here shows that the adapter sends what it is
 * meant to send, not that Square accepts it.
 */

type Json = Record<string, any>;

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Json;
  headers: Record<string, string>;
  /** Host of the environment that was called. */
  host: string;
}

/** What happens when a stored card is charged. */
export type FakeOutcome = { kind: 'succeed' } | { kind: 'pending' } | { kind: 'decline'; code: string; category?: string };

interface Account {
  host: string;
  locations: Json[];
  customers: Map<string, Json>;
  cards: Map<string, { object: Json; outcome: FakeOutcome }>;
  payments: Map<string, Json>;
  refunds: Map<string, Json>;
  catalogue: Map<string, Json>;
  adjustments: Json[];
  counts: Map<string, Json>;
  idempotency: Map<string, { sent: string; reply: Reply }>;
}

interface Reply {
  status: number;
  body: Json;
}

export const SANDBOX = 'connect.squareupsandbox.com';
export const LIVE = 'connect.squareup.com';

/** Tokens as Square's card form hands them out. Any other token is unknown; one can be made for each test by adding `:something`. */
export const TOKENS = { good: 'cnon:card-nonce-ok', refused: 'cnon:card-nonce-declined', declinesWhenCharged: 'cnon:card-nonce-charge-declined' } as const;

const refuse = (status: number, code: string, category = 'INVALID_REQUEST_ERROR', field?: string, extra: Json = {}): Reply => ({
  status,
  body: { errors: [{ category, code, detail: `Fake Square: ${code}`, ...(field ? { field } : {}) }], ...extra },
});

/** The fields each request may carry (with the longest a string may be), from the request types of the npm package. */
const REQUESTS: Record<string, Record<string, number | true>> = {
  '/v2/customers': { idempotency_key: true, given_name: 300, family_name: 300, email_address: 254, reference_id: 100 },
  '/v2/cards': { idempotency_key: 45, source_id: true, card: true },
  '/v2/payments': {
    idempotency_key: 45, source_id: true, customer_id: true, location_id: true, amount_money: true,
    autocomplete: true, customer_details: true, reference_id: 40, note: 500,
  },
  '/v2/refunds': { idempotency_key: 45, payment_id: true, amount_money: true, reason: 192 },
  '/v2/online-checkout/payment-links': { idempotency_key: true, quick_pay: true, checkout_options: true },
  '/v2/catalog/object': { idempotency_key: true, object: true },
  '/v2/inventory/changes/batch-create': { idempotency_key: true, changes: true, ignore_unchanged_counts: true },
};

/** Lists that are asked for by POST. They change nothing, so they carry no key. */
const SEARCHES: Record<string, string[]> = {
  '/v2/catalog/batch-retrieve': ['object_ids', 'include_related_objects', 'include_deleted_objects', 'catalog_version'],
  '/v2/inventory/counts/batch-retrieve': ['catalog_object_ids', 'location_ids', 'updated_after', 'states', 'cursor', 'limit'],
  '/v2/inventory/changes/batch-retrieve': ['catalog_object_ids', 'location_ids', 'types', 'states', 'updated_after', 'updated_before', 'cursor', 'limit', 'sort'],
};

/** What Square makes of a description in HTML. */
const plainText = (html: string) =>
  html.replaceAll('<br>', '\n').replace(/<[^>]*>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

export class FakeSquare {
  readonly requests: RecordedRequest[] = [];
  /** Status given to the next refunds that are created. */
  refundStatus: 'COMPLETED' | 'PENDING' | 'REJECTED' | 'FAILED' = 'COMPLETED';
  /** Caps the page size of lists, to exercise pagination. */
  maxPageSize = 100;

  private readonly accounts = new Map<string, Account>();
  private readonly queued: Array<Reply | Error | 'lose'> = [];
  private counter = 0;
  private clock = 0;

  forgetKeys(): void {
    for (const account of this.accounts.values()) account.idempotency.clear();
  }

  addAccount(accessToken: string, locations: Json[] = [], host = SANDBOX): void {
    const usual = { id: 'LMAIN', merchant_id: `MERCHANT_${accessToken}`, name: 'Main', status: 'ACTIVE', capabilities: ['CREDIT_CARD_PROCESSING'], currency: 'USD' };
    this.accounts.set(accessToken, {
      host,
      locations: locations.length ? locations.map((l) => ({ ...usual, ...l })) : [usual],
      customers: new Map(),
      cards: new Map(),
      payments: new Map(),
      refunds: new Map(),
      catalogue: new Map(),
      adjustments: [],
      counts: new Map(),
      idempotency: new Map(),
    });
  }

  /** Answer the next request with this instead of handling it. */
  respondNext(status: number, body: Json): void {
    this.queued.push({ status, body });
  }

  refuseNext(status: number, code: string, category?: string): void {
    this.queued.push(refuse(status, code, category));
  }

  /** Make the next request fail before Square sees it. */
  failNext(error: Error = new TypeError('fetch failed')): void {
    this.queued.push(error);
  }

  /** Handle the next request, but lose the answer. */
  loseNextAnswer(): void {
    this.queued.push('lose');
  }

  /** Choose how a stored card behaves from now on. */
  setOutcome(accessToken: string, cardId: string, outcome: FakeOutcome): void {
    this.account(accessToken).cards.get(cardId)!.outcome = outcome;
  }

  payment(accessToken: string, paymentId: string): Json {
    return this.account(accessToken).payments.get(paymentId)!;
  }

  refund(accessToken: string, refundId: string): Json {
    return this.account(accessToken).refunds.get(refundId)!;
  }

  paymentsOf(accessToken: string): Json[] {
    return [...this.account(accessToken).payments.values()];
  }

  requestsTo(method: string, path: string): RecordedRequest[] {
    return this.requests.filter((r) => r.method === method && r.path === path);
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const text = await request.text();
    const recorded: RecordedRequest = {
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: text ? (JSON.parse(text) as Json) : {},
      headers: Object.fromEntries(request.headers),
      host: url.host,
    };
    this.requests.push(recorded);
    const next = this.queued.shift();
    if (next instanceof Error) throw next;
    const reply = next && next !== 'lose' ? next : this.answer(recorded);
    if (next === 'lose') throw new TypeError('terminated');
    return Response.json(reply.body, { status: reply.status });
  };

  private answer(request: RecordedRequest): Reply {
    const account = this.accounts.get(request.headers.authorization?.replace('Bearer ', '') ?? '');
    if (!account || account.host !== request.host) return refuse(401, 'UNAUTHORIZED', 'AUTHENTICATION_ERROR');
    const { method, path, body } = request;
    if (method === 'GET') return this.read(account, request);

    const cardId = /^\/v2\/cards\/([^/]+)\/disable$/.exec(path)?.[1];
    if (cardId) {
      const card = account.cards.get(decodeURIComponent(cardId));
      if (!card) return refuse(404, 'NOT_FOUND');
      if (!card.object.enabled) return refuse(400, 'BAD_REQUEST');
      card.object.enabled = false;
      return { status: 200, body: { card: card.object } };
    }

    const searchable = SEARCHES[path];
    if (searchable) {
      const unknown = Object.keys(body).find((field) => !searchable.includes(field));
      return unknown ? refuse(400, 'UNKNOWN_BODY_PARAMETER', undefined, unknown) : this.search(account, path, body);
    }

    const allowed = REQUESTS[path];
    if (!allowed) return refuse(404, 'NOT_FOUND');
    for (const [field, value] of Object.entries(body)) {
      const limit = allowed[field];
      if (limit === undefined) return refuse(400, 'UNKNOWN_BODY_PARAMETER', undefined, field);
      if (typeof limit === 'number' && String(value).length > limit) return refuse(400, 'VALUE_TOO_LONG', undefined, field);
    }
    if (!body.idempotency_key) return refuse(400, 'MISSING_REQUIRED_PARAMETER', undefined, 'idempotency_key');
    const key = `${path} ${body.idempotency_key}`;
    const before = account.idempotency.get(key);
    if (before) return before.sent === JSON.stringify(body) ? before.reply : refuse(400, 'IDEMPOTENCY_KEY_REUSED', undefined, 'idempotency_key');
    const reply = this.create(account, path, body);
    // The answer as it was then, not as the object has become since.
    account.idempotency.set(key, { sent: JSON.stringify(body), reply: structuredClone(reply) });
    return reply;
  }

  private read(account: Account, { path, query }: RecordedRequest): Reply {
    if (path === '/v2/locations') return { status: 200, body: { locations: account.locations } };
    if (path === '/v2/cards') {
      const cards = [...account.cards.values()].map((c) => c.object).filter((c) => c.enabled && (!query.customer_id || c.customer_id === query.customer_id));
      return this.page('cards', cards, query.cursor);
    }
    if (path === '/v2/payments') {
      const found = [...account.payments.values()]
        .filter((p) => p.location_id === query.location_id && (!query.total || p.total_money.amount === Number(query.total)))
        .toReversed();
      return this.page('payments', found, query.cursor);
    }
    if (path === '/v2/catalog/list') {
      return this.page('objects', [...account.catalogue.values()].filter((o) => !o.is_deleted && query.types?.split(',').includes(o.type)), query.cursor);
    }
    const objectId = /^\/v2\/catalog\/object\/([^/]+)$/.exec(path)?.[1];
    if (objectId) {
      const object = account.catalogue.get(decodeURIComponent(objectId));
      return object && !object.is_deleted ? { status: 200, body: { object: structuredClone(object) } } : refuse(404, 'NOT_FOUND');
    }
    const [, kind, id] = /^\/v2\/(cards|payments|refunds)\/([^/]+)$/.exec(path) ?? [];
    const found = kind === 'cards' ? account.cards.get(decodeURIComponent(id!))?.object : kind && account[kind as 'payments' | 'refunds'].get(decodeURIComponent(id!));
    return found ? { status: 200, body: { [kind!.slice(0, -1)]: found } } : refuse(404, 'NOT_FOUND');
  }

  private page(key: string, all: Json[], cursor: string | undefined): Reply {
    const from = Number(cursor ?? 0);
    const until = from + this.maxPageSize;
    return { status: 200, body: { [key]: all.slice(from, until), ...(until < all.length ? { cursor: String(until) } : {}) } };
  }

  private create(account: Account, path: string, body: Json): Reply {
    switch (path) {
      case '/v2/customers': {
        const { idempotency_key: _, ...details } = body;
        if (!details.given_name && !details.family_name && !details.email_address) return refuse(400, 'BAD_REQUEST');
        const customer = { id: this.nextId('CUST'), ...details };
        account.customers.set(customer.id, customer);
        return { status: 200, body: { customer } };
      }
      case '/v2/cards':
        return this.createCard(account, body);
      case '/v2/payments':
        return this.createPayment(account, body);
      case '/v2/refunds':
        return this.createRefund(account, body);
      case '/v2/catalog/object':
        return this.upsertObject(account, structuredClone(body.object));
      case '/v2/inventory/changes/batch-create':
        return this.changeInventory(account, body.changes);
      default: {
        const id = this.nextId('LINK');
        return { status: 200, body: { payment_link: { id, version: 1, url: `https://sandbox.square.link/u/${id}` } } };
      }
    }
  }

  private createCard(account: Account, body: Json): Reply {
    const customerId = body.card?.customer_id;
    if (!account.customers.has(customerId)) return refuse(404, 'CUSTOMER_NOT_FOUND', undefined, 'card.customer_id');
    const token = String(body.source_id);
    const is = (known: string) => token === known || token.startsWith(`${known}:`);
    if (is(TOKENS.refused)) return refuse(400, 'GENERIC_DECLINE', 'PAYMENT_METHOD_ERROR');
    if (!is(TOKENS.good) && !is(TOKENS.declinesWhenCharged)) return refuse(404, 'NOT_FOUND', undefined, 'source_id');
    const declines = is(TOKENS.declinesWhenCharged);
    const object = {
      id: `ccof:${this.nextId('card')}`,
      card_brand: declines ? 'MASTERCARD' : 'VISA',
      last_4: declines ? '0002' : '1111',
      exp_month: 11,
      exp_year: 2034,
      customer_id: customerId,
      enabled: true,
    };
    account.cards.set(object.id, { object, outcome: declines ? { kind: 'decline', code: 'INSUFFICIENT_FUNDS' } : { kind: 'succeed' } });
    return { status: 200, body: { card: object } };
  }

  private createPayment(account: Account, body: Json): Reply {
    const card = account.cards.get(body.source_id);
    if (!card || !card.object.enabled || card.object.customer_id !== body.customer_id) return refuse(404, 'NOT_FOUND', undefined, 'source_id');
    const location = account.locations.find((l) => l.id === body.location_id);
    if (!location) return refuse(400, 'INVALID_LOCATION', undefined, 'location_id');
    if (location.currency !== body.amount_money.currency) return refuse(400, 'CURRENCY_MISMATCH', undefined, 'amount_money.currency');
    const { outcome } = card;
    const errors = outcome.kind === 'decline' ? [{ category: outcome.category ?? 'PAYMENT_METHOD_ERROR', code: outcome.code }] : undefined;
    const payment: Json = {
      id: this.nextId('PAY'),
      status: errors ? 'FAILED' : outcome.kind === 'pending' ? 'PENDING' : 'COMPLETED',
      source_type: 'CARD',
      amount_money: body.amount_money,
      total_money: body.amount_money,
      card_details: { status: errors ? 'FAILED' : 'CAPTURED', entry_method: 'ON_FILE', ...(errors ? { errors } : {}) },
      customer_id: body.customer_id,
      location_id: body.location_id,
      ...(body.reference_id ? { reference_id: body.reference_id } : {}),
      ...(body.note ? { note: body.note } : {}),
    };
    account.payments.set(payment.id, payment);
    return errors ? { status: 400, body: { errors, payment } } : { status: 200, body: { payment } };
  }

  private createRefund(account: Account, body: Json): Reply {
    const payment = account.payments.get(body.payment_id);
    if (!payment) return refuse(404, 'NOT_FOUND', undefined, 'payment_id');
    if (payment.status !== 'COMPLETED') return refuse(400, 'REFUND_ERROR_PAYMENT_NEEDS_COMPLETION', 'REFUND_ERROR');
    const left = payment.total_money.amount - (payment.refunded_money?.amount ?? 0);
    if (body.amount_money.currency !== payment.total_money.currency) return refuse(400, 'CURRENCY_MISMATCH', 'REFUND_ERROR');
    if (body.amount_money.amount > left) return refuse(400, 'REFUND_AMOUNT_INVALID', 'REFUND_ERROR');
    const refund = { id: this.nextId('REF'), status: this.refundStatus, payment_id: payment.id, amount_money: body.amount_money, location_id: payment.location_id };
    if (refund.status === 'COMPLETED' || refund.status === 'PENDING') {
      const refunded = payment.total_money.amount - left + body.amount_money.amount;
      payment.refunded_money = { amount: refunded, currency: payment.total_money.currency };
    }
    account.refunds.set(refund.id, refund);
    return { status: 200, body: { refund } };
  }

  // The register ------------------------------------------------------------------

  /** An item as someone enters it in Square. */
  addItem(accessToken: string, item: Json, variations: Json[] = [{}]): Json {
    const reply = this.upsertObject(this.account(accessToken), {
      type: 'ITEM',
      id: '#item',
      ...item.object,
      item_data: {
        product_type: 'REGULAR',
        ...item,
        object: undefined,
        variations: variations.map(({ object, ...v }, i) => ({
          type: 'ITEM_VARIATION',
          id: `#${i}`,
          ...object,
          item_variation_data: { name: 'Regular', pricing_type: 'FIXED_PRICING', price_money: { amount: 500, currency: 'USD' }, track_inventory: true, ...v },
        })),
      },
    });
    return reply.body.catalog_object;
  }

  /** Someone changes an item in Square. */
  editItem(accessToken: string, itemId: string, edit: (item: Json) => void): void {
    const item = structuredClone(this.account(accessToken).catalogue.get(itemId)!);
    edit(item);
    this.upsertObject(this.account(accessToken), item);
  }

  deleteItem(accessToken: string, itemId: string): void {
    const item = this.account(accessToken).catalogue.get(itemId)!;
    item.is_deleted = true;
  }

  itemsOf(accessToken: string): Json[] {
    return [...this.account(accessToken).catalogue.values()].filter((o) => !o.is_deleted);
  }

  /** Sell at the register, or take back with a negative number. `extra` goes into the adjustment. */
  sell(accessToken: string, variationId: string, quantity = 1, extra: Json = {}): void {
    const states = quantity > 0 ? { from_state: 'IN_STOCK', to_state: 'SOLD', transaction_id: this.nextId('TXN') } : { from_state: 'SOLD', to_state: 'IN_STOCK', refund_id: this.nextId('REF') };
    this.adjust(this.account(accessToken), { catalog_object_id: variationId, quantity: String(Math.abs(quantity)), source: { product: 'SQUARE_POS' }, ...states, ...extra });
  }

  /** Someone types in what is on the shelf. Listed as an adjustment as well, which is what Square's types say of some plans. */
  recount(accessToken: string, variationId: string, quantity: number, locationId = 'LMAIN'): void {
    const account = this.account(accessToken);
    const difference = quantity - this.onHand(accessToken, variationId, locationId);
    const states = difference < 0 ? { from_state: 'IN_STOCK', to_state: 'WASTE' } : { from_state: 'NONE', to_state: 'IN_STOCK' };
    this.adjust(account, { catalog_object_id: variationId, quantity: String(Math.abs(difference)), physical_count_id: this.nextId('COUNT'), ...states, from_location_id: locationId, to_location_id: locationId });
  }

  onHand(accessToken: string, variationId: string, locationId = 'LMAIN'): number {
    return Number(this.account(accessToken).counts.get(`${variationId} ${locationId}`)?.quantity ?? 0);
  }

  private upsertObject(account: Account, object: Json): Reply {
    const current = account.catalogue.get(object.id);
    if (object.id.startsWith('#') ? object.version !== undefined : !current || current.is_deleted) return refuse(404, 'NOT_FOUND', undefined, 'object.id');
    if (current && object.version !== current.version) return refuse(409, 'CONFLICT', undefined, 'object.version');
    const data = object.item_data;
    if (!data?.name) return refuse(400, 'MISSING_REQUIRED_PARAMETER', undefined, 'object.item_data.name');
    if (!data.variations?.length) return refuse(400, 'MISSING_REQUIRED_PARAMETER', undefined, 'object.item_data.variations');
    if ('description_plaintext' in data) return refuse(400, 'READONLY_VALUE', undefined, 'object.item_data.description_plaintext');
    if (data.description_html !== undefined) data.description = plainText(data.description_html);
    if (data.description) data.description_plaintext = data.description;
    const written = { is_deleted: false, present_at_all_locations: true, ...object, id: current?.id ?? this.nextId('ITEM'), version: ++this.counter, updated_at: this.now() };
    data.variations = data.variations.map((v: Json) => ({
      present_at_all_locations: true,
      ...v,
      id: v.id.startsWith('#') ? this.nextId('VARIATION') : v.id,
      version: written.version,
      item_variation_data: { ...v.item_variation_data, item_id: written.id },
    }));
    account.catalogue.set(written.id, written);
    return { status: 200, body: { catalog_object: structuredClone(written) } };
  }

  private changeInventory(account: Account, changes: Json[]): Reply {
    for (const { type, adjustment: a } of changes) {
      if (type !== 'ADJUSTMENT' || !a) return refuse(400, 'BAD_REQUEST', undefined, 'changes');
      const variations = [...account.catalogue.values()].filter((o) => !o.is_deleted).flatMap((o) => o.item_data.variations as Json[]);
      if (!variations.some((v) => v.id === a.catalog_object_id)) return refuse(404, 'NOT_FOUND', undefined, 'catalog_object_id');
      const age = Date.now() - Date.parse(a.occurred_at);
      if (!(age < 24 * 3_600_000)) return refuse(400, 'INVALID_TIME', undefined, 'occurred_at');
    }
    for (const { adjustment } of changes) this.adjust(account, { ...adjustment, source: { product: 'EXTERNAL_API', application_id: 'sandbox-sq0idb-gym-a' } });
    const touched = changes.map((c) => account.counts.get(`${c.adjustment.catalog_object_id} ${c.adjustment.to_location_id}`));
    return { status: 200, body: { counts: structuredClone(touched), changes } };
  }

  private adjust(account: Account, adjustment: Json): void {
    const at = this.now();
    const made: Json = { id: this.nextId('ADJ'), from_location_id: 'LMAIN', to_location_id: 'LMAIN', occurred_at: at, ...adjustment, created_at: at };
    account.adjustments.push(made);
    for (const [state, locationId, sign] of [
      [made.from_state, made.from_location_id, -1],
      [made.to_state, made.to_location_id, 1],
    ]) {
      if (state !== 'IN_STOCK') continue;
      const place = `${made.catalog_object_id} ${locationId}`;
      const quantity = Number(account.counts.get(place)?.quantity ?? 0) + sign * Number(made.quantity);
      account.counts.set(place, { catalog_object_id: made.catalog_object_id, catalog_object_type: 'ITEM_VARIATION', state, location_id: locationId, quantity: String(quantity), calculated_at: at });
    }
  }

  private search(account: Account, path: string, body: Json): Reply {
    if (path === '/v2/catalog/batch-retrieve') {
      const found = (body.object_ids as string[]).flatMap((id) => account.catalogue.get(id) ?? []).filter((o) => body.include_deleted_objects || !o.is_deleted);
      return { status: 200, body: { objects: structuredClone(found) } };
    }
    const after = body.updated_after ?? '';
    if (path === '/v2/inventory/counts/batch-retrieve') {
      const counts = [...account.counts.values()].filter((c) => body.catalog_object_ids.includes(c.catalog_object_id) && body.location_ids.includes(c.location_id) && c.calculated_at > after);
      return this.page('counts', structuredClone(counts), body.cursor);
    }
    const adjustments = account.adjustments.filter(
      (a) => body.catalog_object_ids.includes(a.catalog_object_id) && (body.location_ids.includes(a.from_location_id) || body.location_ids.includes(a.to_location_id)) && a.created_at > after,
    );
    return this.page('changes', adjustments.map((adjustment) => ({ type: 'ADJUSTMENT', adjustment })), body.cursor);
  }

  /** Never the same moment twice. */
  private now(): string {
    this.clock = Math.max(this.clock + 1, Date.now());
    return new Date(this.clock).toISOString();
  }

  private account(accessToken: string): Account {
    const account = this.accounts.get(accessToken);
    if (!account) throw new Error('FakeSquare: unknown access token');
    return account;
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}_FAKE_${this.counter}`;
  }
}
