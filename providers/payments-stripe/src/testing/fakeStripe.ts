/**
 * A small in-memory stand-in for the Stripe endpoints the adapter calls, used
 * through an injected `fetch`. It records every request so tests can assert
 * exactly what was sent, and answers the way Stripe is understood to answer.
 *
 * It models the author's reading of Stripe's behavior. It is not Stripe: a
 * test passing here shows the adapter sends what it is meant to send and
 * handles the modelled answers, not that Stripe accepts the request.
 */

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  /** Form-encoded body, flattened: `metadata[a]` → value. */
  form: Record<string, string>;
  headers: Record<string, string>;
  /** The API key from the Authorization header. */
  apiKey: string | undefined;
  idempotencyKey: string | undefined;
}

export interface FakeDecline {
  code: string;
  decline_code?: string;
  advice_code?: string;
  message?: string;
}

/** What happens when a stored method is charged. */
export type FakeOutcome =
  | { kind: 'succeed' }
  /** Bank debits: accepted, settles later. */
  | { kind: 'processing' }
  /** The bank wants the cardholder to authenticate (3-D Secure). */
  | { kind: 'requires_action' }
  | { kind: 'decline'; decline: FakeDecline };

export interface FakeMethodInput {
  type?: string;
  outcome?: FakeOutcome;
  /** Type-specific details, e.g. `{ brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2031 }`. */
  details?: Record<string, unknown>;
}

/** The least and the most Stripe charges in US dollars. The least is about as much in other currencies, so one number does here. */
const CHARGE_LIMITS = { least: 50, most: 99_999_999 };

type Json = Record<string, unknown>;

interface StoredMethod {
  object: Json;
  outcome: FakeOutcome;
}

interface FakeIntent extends Json {
  id: string;
  status: string;
  amount: number;
  /** Seconds since 1970. */
  created: number;
  customer: string | null;
}

interface StoredIntent {
  object: FakeIntent;
  refunded: number;
}

interface ReaderAction extends Json {
  status: string;
  process_payment_intent: { payment_intent: string };
}

interface FakeReader extends Json {
  id: string;
  status: string;
  action: ReaderAction | null;
}

interface Account {
  customers: Map<string, Json>;
  methods: Map<string, StoredMethod>;
  intents: Map<string, StoredIntent>;
  refunds: Map<string, Json>;
  sessions: Map<string, Json>;
  locations: Json[];
  readers: Map<string, FakeReader>;
  idempotency: Map<string, { fingerprint: string; status: number; body: Json }>;
}

interface Reply {
  status: number;
  body: Json;
}

function errorReply(status: number, error: Json): Reply {
  return { status, body: { error } };
}

const missing = (param: string, id: string): Reply =>
  errorReply(404, { type: 'invalid_request_error', code: 'resource_missing', param, message: `No such ${param}: '${id}'` });

const invalid = (message: string, extra: Json = {}): Reply => errorReply(400, { type: 'invalid_request_error', message, ...extra });

const unrecognized = ({ method, path }: RecordedRequest): Reply => invalid(`Unrecognized request URL (${method}: ${path})`);

/** The payment on a reader's screen. */
const showing = (action: ReaderAction | null): string | undefined => (action?.status === 'in_progress' ? action.process_payment_intent.payment_intent : undefined);

export class FakeStripe {
  readonly requests: RecordedRequest[] = [];
  /** Caps the page size of list endpoints, to exercise pagination. */
  maxPageSize = 100;
  /** Status given to the next refunds that are created. */
  refundStatus: 'succeeded' | 'pending' | 'failed' | 'requires_action' | 'canceled' = 'succeeded';
  /** Keys that authenticate but may not read customers (a restricted key missing a permission). */
  readonly keysWithoutCustomerAccess = new Set<string>();

  private readonly accounts = new Map<string, Account>();
  private readonly queued: Array<Reply | Error> = [];
  private counter = 0;

  /** Make an API key valid. Each key is its own Stripe account. */
  addAccount(apiKey: string): void {
    if (!this.accounts.has(apiKey)) {
      this.accounts.set(apiKey, {
        customers: new Map(),
        methods: new Map(),
        intents: new Map(),
        refunds: new Map(),
        sessions: new Map(),
        locations: [],
        readers: new Map(),
        idempotency: new Map(),
      });
    }
  }

  /** Answer the next request with this HTTP response instead of handling it. */
  respondNext(status: number, body: Json): void {
    this.queued.push({ status, body });
  }

  /** Make the next request fail before any response arrives. */
  failNext(error: Error): void {
    this.queued.push(error);
  }

  /** Stand-in for a person completing a hosted setup: store a method on the customer. */
  attachMethod(apiKey: string, customerId: string, input: FakeMethodInput = {}): string {
    const account = this.account(apiKey);
    if (!account.customers.has(customerId)) throw new Error(`FakeStripe: unknown customer ${customerId}`);
    const type = input.type ?? 'card';
    const id = this.nextId('pm');
    const details = input.details ?? (type === 'card' ? { brand: 'visa', display_brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2034 } : { last4: '6789' });
    account.methods.set(id, {
      object: { id, object: 'payment_method', type, customer: customerId, [type]: details },
      outcome: input.outcome ?? { kind: 'succeed' },
    });
    return id;
  }

  /** Stand-in for creating a Terminal location in the Dashboard. */
  addTerminalLocation(apiKey: string): void {
    this.account(apiKey).locations.push({ id: this.nextId('tml'), object: 'terminal.location', display_name: 'Gym', metadata: {} });
  }

  reader(apiKey: string, id: string): Json {
    const reader = this.account(apiKey).readers.get(id);
    if (!reader) throw new Error(`FakeStripe: unknown reader ${id}`);
    return reader;
  }

  /** Stand-in for deleting a reader in the Dashboard. */
  removeReader(apiKey: string, id: string): void {
    this.account(apiKey).readers.delete(id);
  }

  /** What happens at the reader that shows a payment: a card is approved or declined, or the buyer presses cancel. */
  atReader(apiKey: string, intentId: string, what: 'approve' | 'decline' | 'cancel'): void {
    const account = this.account(apiKey);
    const action = [...account.readers.values()].map((reader) => reader.action).find((a) => showing(a) === intentId);
    const intent = account.intents.get(intentId)?.object;
    if (!action || !intent) throw new Error(`FakeStripe: no reader is showing ${intentId}`);
    if (what === 'approve') {
      intent.status = 'succeeded';
      intent.amount_received = intent.amount;
      action.status = 'succeeded';
      return;
    }
    action.status = 'failed';
    if (what === 'cancel') {
      Object.assign(action, { failure_code: 'customer_canceled', failure_message: 'This payment was canceled by the customer.' });
      return;
    }
    intent.last_payment_error = { type: 'card_error', code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.' };
    Object.assign(action, { failure_code: 'card_declined', failure_message: 'Your card has insufficient funds.' });
  }

  intent(apiKey: string, id: string): Json | undefined {
    return this.account(apiKey).intents.get(id)?.object;
  }

  /** Change a PaymentIntent behind the adapter's back, as a customer or Stripe might. */
  setIntentStatus(apiKey: string, id: string, status: string): void {
    const intent = this.account(apiKey).intents.get(id);
    if (!intent) throw new Error(`FakeStripe: unknown intent ${id}`);
    intent.object.status = status;
  }

  requestsTo(method: string, path: string | RegExp): RecordedRequest[] {
    return this.requests.filter((r) => r.method === method && (typeof path === 'string' ? r.path === path : path.test(r.path)));
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const request: RecordedRequest = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      form: Object.fromEntries(new URLSearchParams(bodyText)),
      headers,
      apiKey: /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1],
      idempotencyKey: headers['idempotency-key'],
    };
    this.requests.push(request);

    const queued = this.queued.shift();
    if (queued instanceof Error) throw queued;
    const reply = queued ?? this.handle(request, bodyText);
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'content-type': 'application/json', 'request-id': `req_${this.requests.length}` },
    });
  };

  private account(apiKey: string): Account {
    const account = this.accounts.get(apiKey);
    if (!account) throw new Error('FakeStripe: unknown API key');
    return account;
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}_fake_${this.counter}`;
  }

  private handle(request: RecordedRequest, bodyText: string): Reply {
    if (!request.path.startsWith('/v1/')) return unrecognized(request);
    const account = request.apiKey ? this.accounts.get(request.apiKey) : undefined;
    if (!account) return errorReply(401, { type: 'invalid_request_error', message: 'Invalid API Key provided: sk_test_***********' });

    // Stripe replays the stored answer for a repeated POST with the same key,
    // and refuses the key when the request differs.
    if (request.method === 'POST' && request.idempotencyKey) {
      const fingerprint = `${request.path}\n${bodyText}`;
      const seen = account.idempotency.get(request.idempotencyKey);
      if (seen) {
        if (seen.fingerprint !== fingerprint) {
          return errorReply(400, { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters they were first used with.' });
        }
        return { status: seen.status, body: structuredClone(seen.body) };
      }
      const reply = this.route(account, request);
      account.idempotency.set(request.idempotencyKey, { fingerprint, status: reply.status, body: structuredClone(reply.body) });
      return reply;
    }
    return this.route(account, request);
  }

  private page(path: string, query: Record<string, string>, all: Json[]): Reply {
    const start = query.starting_after ? all.findIndex((o) => o.id === query.starting_after) + 1 : 0;
    const size = Math.min(Number(query.limit ?? 10), this.maxPageSize);
    return { status: 200, body: { object: 'list', data: all.slice(start, start + size), has_more: start + size < all.length, url: path } };
  }

  /** Stripe drops idempotency keys some time after they were used. */
  forgetKeys(): void {
    for (const account of this.accounts.values()) account.idempotency.clear();
  }

  private route(account: Account, request: RecordedRequest): Reply {
    const { method, path, form, query } = request;
    if (path.startsWith('/v1/customers')) return this.customers(account, request);
    if (path.startsWith('/v1/payment_methods/')) return this.paymentMethods(account, request);
    if (path === '/v1/checkout/sessions' && method === 'POST') return this.createSession(account, form);
    if (path.startsWith('/v1/payment_intents')) return this.paymentIntents(account, request);
    if (path === '/v1/refunds' && method === 'GET') {
      return this.page(path, query, [...account.refunds.values()].filter((r) => !query.payment_intent || r.payment_intent === query.payment_intent));
    }
    const [, refundId] = /^\/v1\/refunds\/([^/]+)$/.exec(path) ?? [];
    if (refundId && method === 'GET') {
      const refund = account.refunds.get(refundId);
      return refund ? { status: 200, body: refund } : missing('refund', refundId);
    }
    if (path === '/v1/refunds' && method === 'POST') return this.createRefund(account, form);
    if (path === '/v1/terminal/locations' && method === 'GET') {
      return { status: 200, body: { object: 'list', data: account.locations.slice(0, Number(query.limit ?? 10)), has_more: false, url: path } };
    }
    if (path.startsWith('/v1/terminal/readers')) return this.terminal(account, request);
    return unrecognized(request);
  }

  private customers(account: Account, request: RecordedRequest): Reply {
    const { method, path, form, query } = request;
    if (path === '/v1/customers' && method === 'POST') {
      const id = this.nextId('cus');
      const customer: Json = { id, object: 'customer', email: form.email ?? null, name: form.name ?? null, metadata: nested(form, 'metadata') };
      account.customers.set(id, customer);
      return { status: 200, body: customer };
    }
    if (path === '/v1/customers' && method === 'GET') {
      if (this.keysWithoutCustomerAccess.has(request.apiKey ?? '')) {
        return errorReply(403, { type: 'invalid_request_error', message: 'The provided key does not have the required permissions for this endpoint.' });
      }
      return { status: 200, body: { object: 'list', data: [...account.customers.values()].slice(0, Number(query.limit ?? 10)), has_more: false, url: path } };
    }
    const customerId = /^\/v1\/customers\/([^/]+)\/payment_methods$/.exec(path)?.[1];
    if (!customerId || method !== 'GET') return unrecognized(request);
    if (!account.customers.has(customerId)) return missing('customer', customerId);
    let all = [...account.methods.values()].map((m) => m.object).filter((m) => m.customer === customerId);
    if (query.type) all = all.filter((m) => m.type === query.type);
    return this.page(path, query, all);
  }

  private paymentMethods(account: Account, request: RecordedRequest): Reply {
    const [, id, verb] = /^\/v1\/payment_methods\/([^/]+)(\/detach)?$/.exec(request.path) ?? [];
    if (!id || request.method !== (verb ? 'POST' : 'GET')) return unrecognized(request);
    const stored = account.methods.get(id);
    if (!stored) return missing('payment_method', id);
    if (!verb) return { status: 200, body: stored.object };
    if (!stored.object.customer) return invalid('The payment method you provided is not attached to a customer so detachment is impossible.');
    stored.object.customer = null;
    return { status: 200, body: stored.object };
  }

  private createSession(account: Account, form: Record<string, string>): Reply {
    if (form.customer && !account.customers.has(form.customer)) return missing('customer', form.customer);
    if (!form.success_url) return invalid('Missing required param: success_url.', { param: 'success_url' });
    if (form.mode === 'payment' && !form['line_items[0][price_data][unit_amount]']) return invalid('Missing required param: line_items.', { param: 'line_items' });
    const id = this.nextId('cs_test');
    const session: Json = {
      id,
      object: 'checkout.session',
      mode: form.mode,
      customer: form.customer ?? null,
      url: `https://checkout.stripe.com/c/pay/${id}`,
      success_url: form.success_url,
      cancel_url: form.cancel_url ?? null,
      metadata: nested(form, 'metadata'),
      status: 'open',
    };
    account.sessions.set(id, session);
    return { status: 200, body: session };
  }

  private paymentIntents(account: Account, request: RecordedRequest): Reply {
    const { method, path, form, query } = request;
    if (path === '/v1/payment_intents' && method === 'POST') return this.createIntent(account, form);
    if (path === '/v1/payment_intents' && method === 'GET') {
      if (query.customer && !account.customers.has(query.customer)) return missing('customer', query.customer);
      const made = [...account.intents.values()].map((i) => i.object);
      return this.page(path, query, made.filter((i) => (!query.customer || i.customer === query.customer) && i.created >= Number(query['created[gte]'] ?? 0)));
    }
    const [, id, verb] = /^\/v1\/payment_intents\/([^/]+)(\/cancel)?$/.exec(path) ?? [];
    if (!id || method !== (verb ? 'POST' : 'GET')) return unrecognized(request);
    const intent = account.intents.get(id)?.object;
    if (!intent) return missing('intent', id);
    if (!verb) return { status: 200, body: intent };
    if (!['requires_payment_method', 'requires_action', 'requires_confirmation', 'requires_capture'].includes(intent.status)) {
      return invalid(`You cannot cancel this PaymentIntent because it has a status of ${intent.status}.`, { code: 'payment_intent_unexpected_state', payment_intent: intent });
    }
    intent.status = 'canceled';
    intent.cancellation_reason = form.cancellation_reason ?? null;
    return { status: 200, body: intent };
  }

  private terminal(account: Account, request: RecordedRequest): Reply {
    const { method, path, form } = request;
    const [, , , , id, verb] = path.split('/');
    if (!id && method === 'GET') return { status: 200, body: { object: 'list', data: [...account.readers.values()], has_more: false, url: path } };
    if (!id) {
      if (!form.registration_code?.startsWith('simulated-')) return invalid('No such reader registration code', { param: 'registration_code' });
      if (!account.locations.some((l) => l.id === form.location)) return missing('location', form.location ?? '');
      const reader: FakeReader = { id: this.nextId('tmr'), object: 'terminal.reader', label: form.label ?? '', status: 'online', location: form.location, action: null, metadata: {} };
      account.readers.set(reader.id, reader);
      return { status: 200, body: reader };
    }
    const reader = account.readers.get(id);
    if (!reader) return missing('terminal reader', id);
    if (method === 'GET') return { status: 200, body: reader };
    const busy = reader.action?.status === 'in_progress';
    if (verb === 'cancel_action') {
      reader.action = null;
      return { status: 200, body: reader };
    }
    if (verb !== 'process_payment_intent') return unrecognized(request);
    if (reader.status !== 'online') return invalid('Reader is currently offline', { code: 'terminal_reader_offline' });
    if (busy) return invalid('Reader is currently busy', { code: 'terminal_reader_busy' });
    const intent = account.intents.get(form.payment_intent ?? '')?.object;
    if (!intent) return missing('payment_intent', form.payment_intent ?? '');
    if (intent.status !== 'requires_payment_method') return invalid('Unexpected state', { code: 'intent_invalid_state' });
    reader.action = { type: 'process_payment_intent', status: 'in_progress', failure_code: null, failure_message: null, process_payment_intent: { payment_intent: intent.id } };
    return { status: 200, body: reader };
  }

  private createIntent(account: Account, form: Record<string, string>): Reply {
    const amount = Number(form.amount);
    if (!Number.isInteger(amount) || amount <= 0) return invalid('Invalid positive integer', { param: 'amount' });
    if (!form.currency || form.currency !== form.currency.toLowerCase()) return invalid('Invalid currency', { param: 'currency' });
    if (amount < CHARGE_LIMITS.least) return invalid('Amount must be at least $0.50 usd', { code: 'amount_too_small', param: 'amount' });
    if (amount > CHARGE_LIMITS.most) return invalid('Amount must be no more than $999,999.99', { code: 'amount_too_large', param: 'amount' });
    if (form['allowed_payment_method_types[0]'] === 'card_present') {
      if (form.customer && !account.customers.has(form.customer)) return missing('customer', form.customer);
      const id = this.nextId('pi');
      const inPerson: FakeIntent = {
        id, object: 'payment_intent', created: Math.floor(Date.now() / 1000), amount, amount_received: 0, currency: form.currency, customer: form.customer ?? null, payment_method: null,
        metadata: nested(form, 'metadata'), last_payment_error: null, next_action: null, status: 'requires_payment_method',
      };
      account.intents.set(id, { object: inPerson, refunded: 0 });
      return { status: 200, body: inPerson };
    }
    if (form.confirm !== 'true') return invalid('FakeStripe only models create-and-confirm, or a payment for a reader');
    if (!form.customer || !account.customers.has(form.customer)) return missing('customer', form.customer ?? '');
    const method = form.payment_method ? account.methods.get(form.payment_method) : undefined;
    if (!method || method.object.customer !== form.customer) return missing('payment_method', form.payment_method ?? '');
    if (form['automatic_payment_methods[allow_redirects]'] !== 'never' && !form.return_url) {
      return invalid('This PaymentIntent is configured to accept payment methods that may redirect. Provide a return_url.', { param: 'return_url' });
    }

    const id = this.nextId('pi');
    const intent: FakeIntent = {
      id,
      object: 'payment_intent',
      created: Math.floor(Date.now() / 1000),
      amount,
      amount_received: 0,
      currency: form.currency,
      customer: form.customer,
      payment_method: form.payment_method,
      description: form.description ?? null,
      metadata: nested(form, 'metadata'),
      last_payment_error: null,
      next_action: null,
      status: 'requires_confirmation',
    };
    const stored: StoredIntent = { object: intent, refunded: 0 };
    account.intents.set(id, stored);

    const decline = (error: FakeDecline): Reply => {
      const lastError = { type: 'card_error', message: 'Your card was declined.', ...error };
      intent.status = 'requires_payment_method';
      intent.last_payment_error = lastError;
      return errorReply(402, { ...lastError, payment_intent: structuredClone(intent) });
    };

    switch (method.outcome.kind) {
      case 'succeed':
        intent.status = 'succeeded';
        intent.amount_received = amount;
        return { status: 200, body: intent };
      case 'processing':
        intent.status = 'processing';
        return { status: 200, body: intent };
      case 'requires_action':
        // Off-session there is nobody to authenticate, so Stripe declines.
        if (form.off_session === 'true') {
          return decline({ code: 'authentication_required', decline_code: 'authentication_required', message: 'This payment requires authentication.' });
        }
        intent.status = 'requires_action';
        intent.next_action = { type: 'use_stripe_sdk' };
        return { status: 200, body: intent };
      case 'decline':
        return decline(method.outcome.decline);
    }
  }

  private createRefund(account: Account, form: Record<string, string>): Reply {
    const stored = form.payment_intent ? account.intents.get(form.payment_intent) : undefined;
    if (!stored) return missing('payment_intent', form.payment_intent ?? '');
    const intent = stored.object;
    if (intent.status !== 'succeeded') return invalid('This PaymentIntent does not have a successful charge to refund.');
    const remaining = intent.amount - stored.refunded;
    if (remaining === 0) return invalid('The charge has already been refunded.', { code: 'charge_already_refunded' });
    const amount = form.amount === undefined ? remaining : Number(form.amount);
    if (!Number.isInteger(amount) || amount <= 0) return invalid('Invalid positive integer', { param: 'amount' });
    if (amount > remaining) return invalid(`Refund amount (${amount}) is greater than unrefunded amount on charge (${remaining})`, { param: 'amount' });

    const status = this.refundStatus;
    if (status !== 'failed' && status !== 'canceled') stored.refunded += amount;
    const id = this.nextId('re');
    const refund: Json = {
      id,
      object: 'refund',
      amount,
      currency: intent.currency,
      payment_intent: intent.id,
      metadata: nested(form, 'metadata'),
      status,
      ...(status === 'failed' ? { failure_reason: 'lost_or_stolen_card' } : {}),
    };
    account.refunds.set(id, refund);
    return { status: 200, body: refund };
  }
}

/** Collect `prefix[key]` entries of a flattened form into an object. */
function nested(form: Record<string, string>, prefix: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(form)) {
    const match = new RegExp(`^${prefix}\\[([^\\]]+)\\]$`).exec(name);
    if (match) result[match[1]!] = value;
  }
  return result;
}
