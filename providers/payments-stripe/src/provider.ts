import { createHash } from 'node:crypto';
import Stripe from 'stripe';
import {
  assertMoney,
  ReaderUnavailableError,
  UnknownCustomerError,
  UnsupportedCapabilityError,
  WebhookVerificationError,
  type CardReader,
  type ChargeInput,
  type ChargeResult,
  type CheckoutInput,
  type CheckoutSession,
  type ClientSetupPayload,
  type CredentialField,
  type CustomerInput,
  type InPersonInput,
  type InPersonSession,
  type InPersonState,
  type MethodKind,
  type MethodSetupOptions,
  type Money,
  type PaymentEvent,
  type PaymentMethod,
  type PaymentProvider,
  type ProviderAccountRef,
  type ProviderCapabilities,
  type ProviderCustomerRef,
  type RawWebhookRequest,
  type ReaderPaymentRef,
  type RefundInput,
  type RefundResult,
  type RegisterReaderInput,
} from '@openjim/provider-kit';
import { mapDecline } from './declines.js';

export interface StripeCredentials {
  secretKey: string;
  webhookSecret: string;
}

export interface StripePaymentProviderOptions {
  /**
   * Looks up the Stripe keys an organization entered. Called on every
   * operation, so a rotated key takes effect on the next call. Return
   * undefined when the organization has not connected Stripe.
   */
  credentials: (orgId: string) => Promise<StripeCredentials | undefined>;
  /** Replaces the SDK's HTTP transport, for tests. */
  fetch?: typeof fetch;
  /** Automatic retries of network failures and 5xx/409 answers. The SDK attaches idempotency keys. Default 2. */
  maxNetworkRetries?: number;
}

export type StripeMode = 'test' | 'live';

/**
 * Whether a secret or restricted key belongs to test mode or live mode, read
 * from its prefix. Undefined when the prefix says neither.
 */
export function stripeMode(secretKey: string): StripeMode | undefined {
  const match = /^(?:sk|rk)_(test|live)_/.exec(secretKey.trim());
  return match ? (match[1] as StripeMode) : undefined;
}

export const NOT_CONNECTED_MESSAGE = 'Stripe is not connected for this organization';

/**
 * Bank-debit payment method types the adapter can list and charge.
 */
const BANK_DEBIT_TYPES = ['us_bank_account', 'sepa_debit', 'bacs_debit', 'au_becs_debit', 'acss_debit'] as const;

/**
 * Bank-debit types offered when collecting a new method. Checkout treats this
 * list as a filter over the methods the account is eligible for, so the
 * adapter does not need to know the gym's country or currency: a US account
 * sees ACH, a euro account SEPA, and so on. `acss_debit` (Canada) is left out
 * because in setup mode it needs a currency and mandate terms up front.
 */
const BANK_DEBIT_SETUP_TYPES = ['us_bank_account', 'sepa_debit', 'bacs_debit', 'au_becs_debit'] as const;

const BANK_DEBIT_LABELS: Record<(typeof BANK_DEBIT_TYPES)[number], string> = {
  us_bank_account: 'Bank account',
  sepa_debit: 'SEPA Direct Debit',
  bacs_debit: 'Bacs Direct Debit',
  au_becs_debit: 'BECS Direct Debit',
  acss_debit: 'Pre-authorized debit',
};

const CARD_BRANDS: Record<string, string> = {
  amex: 'American Express',
  cartes_bancaires: 'Cartes Bancaires',
  diners: 'Diners Club',
  discover: 'Discover',
  eftpos_au: 'eftpos',
  jcb: 'JCB',
  mastercard: 'Mastercard',
  unionpay: 'UnionPay',
  visa: 'Visa',
};

/**
 * Currencies Stripe accepts for card payments in most countries. This is a
 * fixed list, not a reading of the connected account: which of these a given
 * account can charge depends on its country and enabled payment methods.
 */
const CURRENCIES = [
  'USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'BGN',
  'JPY', 'SGD', 'HKD', 'MYR', 'THB', 'INR', 'AED', 'MXN', 'BRL', 'ZAR',
] as const;

/**
 * Stripe may forget an idempotency key a day after it was used. From this age
 * on, a repeated request first looks for what the earlier one did.
 */
const TRUST_KEY_MS = 12 * 3_600_000;

const mayBeForgotten = (firstSentAt: Date | undefined): firstSentAt is Date =>
  firstSentAt !== undefined && Date.now() - firstSentAt.getTime() > TRUST_KEY_MS;

/** Stripe rejects idempotency keys longer than this. */
const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

const CREDENTIAL_FIELDS: readonly CredentialField[] = [
  {
    key: 'secretKey',
    label: 'Secret key',
    help:
      'A restricted key (starts with rk_) is recommended. Give it Write permission on Customers, Checkout Sessions, ' +
      'PaymentIntents, Refunds and PaymentMethods, and nothing else. For card readers, add Terminal. A standard secret key (sk_) also works.',
    secret: true,
  },
  {
    key: 'webhookSecret',
    label: 'Webhook signing secret',
    help: 'Starts with whsec_. Shown when you add the webhook endpoint in Stripe.',
    secret: true,
  },
];

function money(amount: number, currency: string): Money {
  return { amount, currency: currency.toUpperCase() };
}

function idOf(value: string | { id: string } | null | undefined): string | undefined {
  if (!value) return undefined;
  return typeof value === 'string' ? value : value.id;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function idempotencyKey(key: string): string {
  if (!key) throw new Error('An idempotency key is required');
  return key.length <= MAX_IDEMPOTENCY_KEY_LENGTH ? key : `openjim-${sha256(key)}`;
}

function withQueryParam(url: string, name: string, value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Stripe needs an absolute return URL to send the person back to after adding a payment method');
  }
  parsed.searchParams.set(name, value);
  return parsed.toString();
}

function isStripeError(err: unknown): err is InstanceType<typeof Stripe.errors.StripeError> {
  return err instanceof Stripe.errors.StripeError;
}

function isInvalidRequest(err: unknown): err is InstanceType<typeof Stripe.errors.StripeInvalidRequestError> {
  return err instanceof Stripe.errors.StripeInvalidRequestError;
}

/**
 * Stripe's own wording, without the request id the SDK puts in front of
 * `Error.message`. For card errors this text is written for the customer.
 */
function stripeMessage(err: InstanceType<typeof Stripe.errors.StripeError>): string | undefined {
  const raw = err.raw as { message?: unknown } | undefined;
  return typeof raw?.message === 'string' && raw.message ? raw.message : undefined;
}

/**
 * Refusals of the amount or its currency, made before any money moves. Asking again gets the same answer. Only codes
 * that say so for certain belong here: a limit over a stretch of time, for one, can let the same charge through later.
 */
const AMOUNT_REFUSALS = new Set(['amount_too_small', 'amount_too_large', 'payment_method_currency_mismatch']);

/** Refusals that come before the reader shows anything. */
const READER_REFUSALS: Record<string, string | undefined> = {
  terminal_reader_offline: 'The card reader is offline. Check that it is on and connected to the network',
  terminal_reader_busy: 'The card reader is busy with something else',
};

const toReader = (reader: Stripe.Terminal.Reader): CardReader => ({ providerReaderId: reader.id, label: reader.label || reader.id, online: reader.status === 'online' });

function toPaymentMethod(method: Stripe.PaymentMethod): PaymentMethod | undefined {
  if (method.type === 'card' && method.card) {
    const brand = method.card.display_brand ?? method.card.brand;
    return {
      providerMethodId: method.id,
      kind: 'card',
      brand: CARD_BRANDS[brand] ?? CARD_BRANDS[method.card.brand] ?? 'Card',
      last4: method.card.last4,
      expMonth: method.card.exp_month,
      expYear: method.card.exp_year,
    };
  }
  for (const type of BANK_DEBIT_TYPES) {
    if (method.type !== type) continue;
    const details = method[type];
    if (!details) return undefined;
    const bankName = 'bank_name' in details ? details.bank_name : null;
    const result: PaymentMethod = { providerMethodId: method.id, kind: 'bank_debit', brand: bankName || BANK_DEBIT_LABELS[type] };
    if (details.last4) result.last4 = details.last4;
    return result;
  }
  return undefined;
}

export class StripePaymentProvider implements PaymentProvider {
  readonly id = 'stripe';
  readonly displayName = 'Stripe';
  readonly hostedSetup = true;
  readonly credentialFields = CREDENTIAL_FIELDS;

  private readonly resolveCredentials: StripePaymentProviderOptions['credentials'];
  private readonly fetchFn: typeof fetch | undefined;
  private readonly maxNetworkRetries: number;
  /** One client per secret key, so a rotated key gets a fresh client and two orgs never share one. */
  private readonly clients = new Map<string, Stripe>();

  constructor(options: StripePaymentProviderOptions) {
    this.resolveCredentials = options.credentials;
    this.fetchFn = options.fetch;
    this.maxNetworkRetries = options.maxNetworkRetries ?? 2;
  }

  async verifyCredentials(credentials: Record<string, string>): Promise<void> {
    const secretKey = (credentials.secretKey ?? '').trim();
    const webhookSecret = (credentials.webhookSecret ?? '').trim();

    if (!secretKey) throw new Error('Enter your Stripe secret key.');
    if (secretKey.startsWith('pk_')) {
      throw new Error('That is a publishable key (it starts with pk_). OpenJim needs a secret or restricted key, which starts with sk_ or rk_.');
    }
    if (secretKey.startsWith('whsec_')) {
      throw new Error('That is a webhook signing secret, not a secret key. The secret key starts with sk_ or rk_.');
    }
    if (!/^(sk|rk)_/.test(secretKey)) {
      throw new Error('The Stripe secret key must start with sk_ or rk_.');
    }
    if (!webhookSecret) throw new Error('Enter the webhook signing secret.');
    if (!webhookSecret.startsWith('whsec_')) {
      throw new Error('The webhook signing secret must start with whsec_. It is shown on the webhook endpoint in Stripe, not on the API keys page.');
    }

    // Not cached: the key has not been saved yet and may be wrong.
    const stripe = this.createClient(secretKey);
    try {
      // The cheapest call a restricted key with the recommended permissions can make.
      await stripe.customers.list({ limit: 1 });
    } catch (err) {
      // Stripe's own messages can echo part of the key, so none of them is passed on.
      if (err instanceof Stripe.errors.StripeAuthenticationError) {
        throw new Error('Stripe did not accept this secret key. Check that it was copied in full and has not been deleted or rolled.');
      }
      if (err instanceof Stripe.errors.StripePermissionError) {
        throw new Error(
          'Stripe accepted the key, but it is not allowed to read customers. Give the restricted key Write permission on ' +
            'Customers, Checkout Sessions, PaymentIntents, Refunds and PaymentMethods.',
        );
      }
      if (err instanceof Stripe.errors.StripeConnectionError) {
        throw new Error('Could not reach Stripe to check the key. Try again in a moment.');
      }
      throw new Error('Stripe could not check this key right now. Try again in a moment.');
    }
  }

  async capabilities(account: ProviderAccountRef): Promise<ProviderCapabilities> {
    // Keys that cannot be read must not keep the settings page from opening: that is where they are replaced.
    const credentials = await this.resolveCredentials(account.orgId).catch(() => undefined);
    return {
      methods: ['card', 'bank_debit'],
      offSessionCharges: true,
      inPerson: ['reader'],
      surcharge: false,
      partialRefunds: true,
      savesMethodAtCheckout: true,
      disputes: false,
      payoutReporting: false,
      currencies: [...CURRENCIES],
      testMode: credentials !== undefined && stripeMode(credentials.secretKey) === 'test',
    };
  }

  async createCustomer(account: ProviderAccountRef, input: CustomerInput): Promise<ProviderCustomerRef> {
    const stripe = await this.clientFor(account.orgId);
    const params: Stripe.CustomerCreateParams = {
      metadata: { openjim_person_id: input.personId, openjim_org_id: account.orgId },
    };
    if (input.email) params.email = input.email;
    const name = [input.givenName, input.familyName].filter(Boolean).join(' ');
    if (name) params.name = name;
    // Stripe refuses a reused key whose parameters differ, so the key covers
    // everything sent: an identical retry returns the first customer, and a
    // request with a corrected email is a new request rather than an error.
    const key = `openjim-customer-${sha256(JSON.stringify([account.orgId, input.personId, input.email ?? '', name]))}`;
    const customer = await stripe.customers.create(params, { idempotencyKey: key });
    return { providerCustomerId: customer.id };
  }

  async beginMethodSetup(
    account: ProviderAccountRef,
    customer: ProviderCustomerRef,
    kind: MethodKind,
    options?: MethodSetupOptions,
  ): Promise<ClientSetupPayload> {
    if (kind !== 'card' && kind !== 'bank_debit') {
      // Apple Pay and Google Pay are offered inside the card form and saved as cards.
      throw new UnsupportedCapabilityError(this.id, `saving a "${kind}" payment method`);
    }
    if (!options?.returnUrl) {
      throw new Error('Stripe hosts the payment method form, so a return URL is required to send the person back afterwards');
    }
    const successUrl = withQueryParam(options.returnUrl, 'setup', 'done');
    const cancelUrl = withQueryParam(options.returnUrl, 'setup', 'canceled');
    const stripe = await this.clientFor(account.orgId);

    const metadata = { openjim_org_id: account.orgId, openjim_method_kind: kind };
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'setup',
      customer: customer.providerCustomerId,
      allowed_payment_method_types: kind === 'card' ? ['card'] : [...BANK_DEBIT_SETUP_TYPES],
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata,
      setup_intent_data: { metadata },
    };
    const session = await knownCustomer(customer, stripe.checkout.sessions.create(params));
    if (!session.url) throw new Error('Stripe did not return a URL for the payment method form');
    return { provider: this.id, data: { url: session.url, sessionId: session.id } };
  }

  async listMethods(account: ProviderAccountRef, customer: ProviderCustomerRef): Promise<PaymentMethod[]> {
    const stripe = await this.clientFor(account.orgId);
    const methods: PaymentMethod[] = [];
    // No type filter: one paginated listing returns every type, and the
    // types OpenJim cannot charge are dropped here.
    const listing = async () => {
      for await (const method of stripe.customers.listPaymentMethods(customer.providerCustomerId, { limit: 100 })) {
        const mapped = toPaymentMethod(method);
        if (mapped) methods.push(mapped);
      }
    };
    await knownCustomer(customer, listing());
    return methods;
  }

  async detachMethod(account: ProviderAccountRef, providerMethodId: string): Promise<void> {
    const stripe = await this.clientFor(account.orgId);
    try {
      await stripe.paymentMethods.detach(providerMethodId);
    } catch (err) {
      if (!isInvalidRequest(err)) throw err;
      if (err.code === 'resource_missing') return;
      // Stripe also refuses to detach a method that is no longer attached.
      // Ask rather than guess from the wording of the error.
      const method = await stripe.paymentMethods.retrieve(providerMethodId).catch((retrieveErr: unknown) => {
        if (isInvalidRequest(retrieveErr) && retrieveErr.code === 'resource_missing') return undefined;
        throw retrieveErr;
      });
      if (!method || !method.customer) return;
      throw err;
    }
  }

  async charge(account: ProviderAccountRef, input: ChargeInput): Promise<ChargeResult> {
    assertMoney(input.amount);
    const stripe = await this.clientFor(account.orgId);

    const params: Stripe.PaymentIntentCreateParams = {
      amount: input.amount.amount,
      currency: input.amount.currency.toLowerCase(),
      customer: input.customer.providerCustomerId,
      payment_method: input.providerMethodId,
      confirm: true,
      off_session: input.offSession,
      // Nobody is present server-side to follow a redirect, so methods that
      // need one are excluded and Stripe does not ask for a return URL.
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
    };
    if (input.description) params.description = input.description;
    if (input.metadata) params.metadata = input.metadata;

    let intent: Stripe.PaymentIntent;
    try {
      intent =
        (await this.earlierIntent(stripe, input)) ??
        (await stripe.paymentIntents.create(params, { idempotencyKey: idempotencyKey(input.idempotencyKey) }));
    } catch (err) {
      const failure = chargeFailure(err);
      if (failure) return failure;
      // Network, rate-limit, API and authentication errors are not declines.
      // The caller retries with the same idempotency key.
      throw err;
    }
    return this.chargeResult(stripe, intent);
  }

  /** The charge an old request made, if its key can no longer be relied on to return it. */
  private async earlierIntent(stripe: Stripe, { firstSentAt, customer, metadata }: ChargeInput): Promise<Stripe.PaymentIntent | undefined> {
    if (!mayBeForgotten(firstSentAt)) return undefined;
    if (!metadata?.paymentId) throw new Error('A charge this old can only be repeated with the paymentId it was made with');
    // An hour of room for clocks that disagree.
    const created = { gte: Math.floor(firstSentAt.getTime() / 1000) - 3600 };
    for await (const intent of stripe.paymentIntents.list({ customer: customer.providerCustomerId, created, limit: 100 })) {
      if (intent.metadata.paymentId === metadata.paymentId) return intent;
    }
    return undefined;
  }

  private async chargeResult(stripe: Stripe, intent: Stripe.PaymentIntent): Promise<ChargeResult> {
    switch (intent.status) {
      case 'succeeded':
        return { status: 'succeeded', providerPaymentId: intent.id, amount: money(intent.amount, intent.currency) };
      case 'processing':
        return { status: 'pending', providerPaymentId: intent.id, amount: money(intent.amount, intent.currency) };
      case 'requires_payment_method': {
        const failed: ChargeResult = { status: 'failed', providerPaymentId: intent.id, ...mapDecline(intent.last_payment_error) };
        if (intent.last_payment_error?.message) failed.message = intent.last_payment_error.message;
        return failed;
      }
      case 'canceled':
        return { status: 'failed', providerPaymentId: intent.id, reason: 'unknown', retryable: false, message: 'The payment was canceled' };
      default: {
        // requires_action (3-D Secure and similar), or any state that still
        // waits for somebody. Left alone, the payment could complete later
        // without OpenJim knowing, so it is canceled before reporting failure.
        const settled = await this.cancelIntent(stripe, intent.id);
        if (settled) return this.chargeResult(stripe, settled);
        if (intent.status === 'requires_action') {
          return {
            status: 'failed',
            providerPaymentId: intent.id,
            reason: 'authentication_required',
            retryable: false,
            message: 'The bank requires the cardholder to authenticate this payment',
          };
        }
        return { status: 'failed', providerPaymentId: intent.id, reason: 'unknown', retryable: false, message: 'The payment could not be completed' };
      }
    }
  }

  /**
   * Cancel a PaymentIntent that is waiting for customer action. Returns
   * undefined once it is canceled. If Stripe refuses because the intent has
   * moved on in the meantime, returns its current state when that state is an
   * outcome (succeeded, processing); a failure to cancel for any other reason
   * throws, and the caller's retry with the same idempotency key lands here again.
   */
  private async cancelIntent(stripe: Stripe, intentId: string): Promise<Stripe.PaymentIntent | undefined> {
    try {
      await stripe.paymentIntents.cancel(intentId, { cancellation_reason: 'abandoned' });
      return undefined;
    } catch (err) {
      if (!isInvalidRequest(err) || err.code !== 'payment_intent_unexpected_state') throw err;
      const current = await stripe.paymentIntents.retrieve(intentId);
      if (current.status === 'canceled') return undefined;
      if (current.status === 'succeeded' || current.status === 'processing') return current;
      throw err;
    }
  }

  async refund(account: ProviderAccountRef, input: RefundInput): Promise<RefundResult> {
    if (input.amount) assertMoney(input.amount);
    const stripe = await this.clientFor(account.orgId);

    try {
      const params: Stripe.RefundCreateParams = { payment_intent: input.providerPaymentId };
      if (input.amount) {
        // Stripe refunds in the payment's own currency and takes only a
        // number, so a wrong currency would silently refund a different sum.
        const intent = await stripe.paymentIntents.retrieve(input.providerPaymentId);
        if (intent.currency.toUpperCase() !== input.amount.currency) {
          return { status: 'failed', message: `Currency mismatch: the payment was made in ${intent.currency.toUpperCase()}` };
        }
        params.amount = input.amount.amount;
      }
      const key = idempotencyKey(input.idempotencyKey);
      params.metadata = { openjim_key: key, ...(input.reason ? { openjim_reason: input.reason.slice(0, 500) } : {}) };

      let refund: Stripe.Refund | undefined;
      if (mayBeForgotten(input.firstSentAt)) {
        for await (const made of stripe.refunds.list({ payment_intent: input.providerPaymentId, limit: 100 })) {
          if (made.metadata?.openjim_key === key) refund = made;
        }
      }
      refund ??= await stripe.refunds.create(params, { idempotencyKey: key });
      return refundResult(refund);
    } catch (err) {
      // Stripe turned the request down for good (already refunded, more than
      // the remaining amount, unknown payment, not yet settled). Anything
      // transient is a different error class and keeps propagating.
      if (isInvalidRequest(err)) {
        return { status: 'failed', message: err.code === 'resource_missing' ? 'Unknown payment' : (stripeMessage(err) ?? 'Stripe refused the refund') };
      }
      throw err;
    }
  }

  async chargeState(account: ProviderAccountRef, providerPaymentId: string): Promise<ChargeResult> {
    const stripe = await this.clientFor(account.orgId);
    return this.chargeResult(stripe, await stripe.paymentIntents.retrieve(providerPaymentId));
  }

  async refundState(account: ProviderAccountRef, providerRefundId: string): Promise<RefundResult> {
    const stripe = await this.clientFor(account.orgId);
    return refundResult(await stripe.refunds.retrieve(providerRefundId));
  }

  async createCheckout(account: ProviderAccountRef, input: CheckoutInput): Promise<CheckoutSession> {
    assertMoney(input.amount);
    if (input.saveMethod && !input.customer) {
      throw new Error('Saving the payment method at checkout needs a customer to attach it to');
    }
    const stripe = await this.clientFor(account.orgId);

    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment',
      line_items: [
        {
          quantity: 1,
          // An inline, one-off price. Nothing is added to the account's product catalog.
          price_data: {
            currency: input.amount.currency.toLowerCase(),
            unit_amount: input.amount.amount,
            product_data: { name: 'Payment' },
          },
        },
      ],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
    };
    if (input.customer) params.customer = input.customer.providerCustomerId;
    const intentData: Stripe.Checkout.SessionCreateParams.PaymentIntentData = {};
    if (input.metadata) {
      params.metadata = input.metadata;
      // Copied to the PaymentIntent so payment events carry the references.
      intentData.metadata = input.metadata;
    }
    if (input.saveMethod) {
      intentData.setup_future_usage = 'off_session';
      // Only offer what OpenJim can list and charge again later.
      params.allowed_payment_method_types = ['card', ...BANK_DEBIT_SETUP_TYPES];
    }
    if (Object.keys(intentData).length > 0) params.payment_intent_data = intentData;

    const session = await stripe.checkout.sessions.create(params, { idempotencyKey: idempotencyKey(input.idempotencyKey) });
    const result: CheckoutSession = { providerCheckoutId: session.id };
    if (session.url) result.url = session.url;
    return result;
  }

  async listReaders(account: ProviderAccountRef): Promise<CardReader[]> {
    const stripe = await this.clientFor(account.orgId);
    const readers: CardReader[] = [];
    for await (const reader of stripe.terminal.readers.list({ limit: 100 })) readers.push(toReader(reader));
    return readers;
  }

  async registerReader(account: ProviderAccountRef, input: RegisterReaderInput): Promise<CardReader> {
    const stripe = await this.clientFor(account.orgId);
    try {
      // Stripe wants every reader at one of its own locations, which carry a street address OpenJim does not ask for.
      const [location] = (await stripe.terminal.locations.list({ limit: 1 })).data;
      if (!location) throw new Error('Stripe has no Terminal location yet. Create one in the Stripe Dashboard under Terminal, then connect the reader.');
      return toReader(await stripe.terminal.readers.create({ registration_code: input.registrationCode, label: input.label, location: location.id }));
    } catch (err) {
      if (err instanceof Stripe.errors.StripePermissionError) throw new Error('This Stripe key may not manage card readers. Give it Write permission on Terminal.');
      if (isInvalidRequest(err)) throw new Error(stripeMessage(err) ?? 'Stripe did not accept this registration code');
      throw err;
    }
  }

  async beginInPersonPayment(account: ProviderAccountRef, input: InPersonInput): Promise<InPersonSession> {
    assertMoney(input.amount);
    if (input.kind !== 'reader') throw new UnsupportedCapabilityError(this.id, 'tap to pay');
    if (input.saveMethod) throw new UnsupportedCapabilityError(this.id, 'saving a card taken on a reader');
    const stripe = await this.clientFor(account.orgId);
    const params: Stripe.PaymentIntentCreateParams = {
      amount: input.amount.amount,
      currency: input.amount.currency.toLowerCase(),
      // Canadian debit cards are a type of their own.
      allowed_payment_method_types: input.amount.currency === 'CAD' ? ['card_present', 'interac_present'] : ['card_present'],
    };
    if (input.customer) params.customer = input.customer.providerCustomerId;
    if (input.metadata) params.metadata = input.metadata;
    const creating = stripe.paymentIntents.create(params, { idempotencyKey: idempotencyKey(input.idempotencyKey) });
    const intent = await (input.customer ? knownCustomer(input.customer, creating) : creating);
    return { providerPaymentId: intent.id, client: { provider: this.id, data: {} } };
  }

  async presentOnReader(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<void> {
    const stripe = await this.clientFor(account.orgId);
    try {
      await stripe.terminal.readers.processPaymentIntent(payment.providerReaderId, {
        payment_intent: payment.providerPaymentId,
        process_config: { enable_customer_cancellation: true },
      });
    } catch (err) {
      const said = isStripeError(err) ? READER_REFUSALS[err.code ?? ''] : undefined;
      if (said) throw new ReaderUnavailableError(said);
      // Anything else, a reader that did not answer in time included, leaves open whether it is asking for a card.
      throw err;
    }
  }

  async readerPaymentState(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<InPersonState> {
    const stripe = await this.clientFor(account.orgId);
    const intent = await stripe.paymentIntents.retrieve(payment.providerPaymentId);
    if (intent.status === 'succeeded' || intent.status === 'processing' || intent.status === 'canceled') return this.readerResult(stripe, intent);
    if (intent.status === 'requires_payment_method' && intent.last_payment_error) return this.giveUp(stripe, intent);
    // A buyer who cancels on the reader, or walks away, leaves no trace on the payment, only on the reader.
    const reader = await stripe.terminal.readers.retrieve(payment.providerReaderId);
    const action = 'deleted' in reader && reader.deleted ? null : (reader as Stripe.Terminal.Reader).action;
    if (action?.status === 'failed' && idOf(action.process_payment_intent?.payment_intent) === intent.id) return this.giveUp(stripe, intent, action);
    return { status: 'waiting' };
  }

  async cancelReaderPayment(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<InPersonState> {
    const stripe = await this.clientFor(account.orgId);
    const reader = await stripe.terminal.readers.retrieve(payment.providerReaderId).catch((err: unknown) => {
      if (isInvalidRequest(err) && err.code === 'resource_missing') return undefined;
      throw err;
    });
    // Only this payment: the reader may be showing somebody else's by now.
    if (reader && 'action' in reader && reader.action?.status === 'in_progress' && idOf(reader.action.process_payment_intent?.payment_intent) === payment.providerPaymentId) {
      await stripe.terminal.readers.cancelAction(payment.providerReaderId).catch((err: unknown) => {
        // Offline, or already reading a card: canceling the payment itself settles which it was.
        if (!isInvalidRequest(err)) throw err;
      });
    }
    return this.giveUp(stripe, await stripe.paymentIntents.retrieve(payment.providerPaymentId));
  }

  /** Cancel a reader's payment so that no card can pay it later, and say how it ended. */
  private async giveUp(stripe: Stripe, intent: Stripe.PaymentIntent, action?: Stripe.Terminal.Reader.Action): Promise<ChargeResult> {
    const settled = intent.status === 'canceled' ? undefined : await this.cancelIntent(stripe, intent.id);
    if (settled) return this.readerResult(stripe, settled);
    const canceled: ChargeResult = { status: 'failed', providerPaymentId: intent.id, reason: 'canceled', retryable: false };
    if (intent.last_payment_error) return { ...canceled, ...mapDecline(intent.last_payment_error) };
    if (action?.failure_message) canceled.message = action.failure_message;
    return canceled;
  }

  private readerResult(stripe: Stripe, intent: Stripe.PaymentIntent): Promise<ChargeResult> {
    return intent.status === 'canceled' ? this.giveUp(stripe, intent) : this.chargeResult(stripe, intent);
  }

  async parseWebhook(request: RawWebhookRequest): Promise<PaymentEvent[]> {
    if (!request.orgId) throw new WebhookVerificationError('Stripe webhooks must arrive on an organization-specific address');
    const credentials = await this.resolveCredentials(request.orgId);
    const secret = credentials?.webhookSecret?.trim();
    if (!secret) throw new WebhookVerificationError('This organization has no Stripe webhook signing secret');

    const headerName = Object.keys(request.headers).find((name) => name.toLowerCase() === 'stripe-signature');
    const signature = headerName ? request.headers[headerName] : undefined;
    if (typeof signature !== 'string' || !signature) throw new WebhookVerificationError('Missing Stripe-Signature header');

    let event: Stripe.Event;
    try {
      // Checks the signature over the exact bytes and rejects timestamps
      // older than the SDK's default tolerance.
      event = Stripe.webhooks.constructEvent(request.rawBody, signature, secret);
    } catch {
      throw new WebhookVerificationError();
    }
    return translateEvent(event);
  }

  private async clientFor(orgId: string): Promise<Stripe> {
    const credentials = await this.resolveCredentials(orgId);
    const secretKey = credentials?.secretKey?.trim();
    if (!secretKey) throw new Error(NOT_CONNECTED_MESSAGE);
    let client = this.clients.get(secretKey);
    if (!client) {
      client = this.createClient(secretKey);
      this.clients.set(secretKey, client);
    }
    return client;
  }

  private createClient(secretKey: string): Stripe {
    const config: NonNullable<ConstructorParameters<typeof Stripe>[1]> = {
      maxNetworkRetries: this.maxNetworkRetries,
      appInfo: { name: 'OpenJim' },
    };
    if (this.fetchFn) config.httpClient = Stripe.createFetchHttpClient(this.fetchFn);
    return new Stripe(secretKey, config);
  }
}

/** Say so when a request failed because the account does not have this customer. */
async function knownCustomer<T>({ providerCustomerId }: ProviderCustomerRef, request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (err) {
    if (isInvalidRequest(err) && err.code === 'resource_missing' && err.param === 'customer') throw new UnknownCustomerError(providerCustomerId);
    throw err;
  }
}

function refundResult(refund: Stripe.Refund): RefundResult {
  const amount = money(refund.amount, refund.currency);
  switch (refund.status) {
    case 'succeeded':
      return { status: 'succeeded', providerRefundId: refund.id, amount };
    case 'pending':
    // requires_action: Stripe is waiting for the customer to supply
    // details for a method without native refunds. The outcome arrives
    // later as a webhook, like any pending refund.
    case 'requires_action':
      return { status: 'pending', providerRefundId: refund.id, amount };
    case 'failed':
      return { status: 'failed', message: refund.failure_reason ? `Stripe could not complete the refund (${refund.failure_reason})` : 'Stripe could not complete the refund' };
    case 'canceled':
      return { status: 'failed', message: 'The refund was canceled' };
    default:
      throw new Error(`Stripe returned refund ${refund.id} in an unexpected state`);
  }
}

/**
 * Turn a thrown Stripe error into a failed charge when it is the customer's
 * payment method or the amount that was refused. Returns undefined for everything else.
 */
function chargeFailure(err: unknown): ChargeResult | undefined {
  if (!isStripeError(err)) return undefined;

  if (err instanceof Stripe.errors.StripeCardError) {
    const failed: ChargeResult = { status: 'failed', ...mapDecline(err) };
    if (err.payment_intent?.id) failed.providerPaymentId = err.payment_intent.id;
    const message = stripeMessage(err);
    if (message) failed.message = message;
    return failed;
  }

  // The stored method no longer exists at Stripe (deleted or detached), or its
  // customer does not: deleted, or left behind in an account used before.
  // Retrying cannot help; the member has to add a new one.
  if (isInvalidRequest(err) && err.code === 'resource_missing' && (err.param === 'payment_method' || err.param === 'customer')) {
    return { status: 'failed', reason: 'invalid_method', retryable: false, message: 'This payment method is no longer available' };
  }
  if (isInvalidRequest(err) && AMOUNT_REFUSALS.has(err.code ?? '')) {
    const message = stripeMessage(err);
    return { status: 'failed', reason: 'amount_refused', retryable: false, ...(message ? { message } : {}) };
  }
  return undefined;
}

function translateEvent(event: Stripe.Event): PaymentEvent[] {
  switch (event.type) {
    case 'payment_intent.succeeded': {
      const intent = event.data.object;
      return [
        {
          type: 'payment.succeeded',
          providerPaymentId: intent.id,
          amount: money(intent.amount_received || intent.amount, intent.currency),
          metadata: { ...intent.metadata },
        },
      ];
    }
    case 'payment_intent.payment_failed': {
      const intent = event.data.object;
      return [{ type: 'payment.failed', providerPaymentId: intent.id, ...mapDecline(intent.last_payment_error), metadata: { ...intent.metadata } }];
    }
    // `charge.refund.updated` describes the same refunds and is left out on
    // purpose, so one change is not reported twice.
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed': {
      const refund = event.data.object;
      const providerPaymentId = idOf(refund.payment_intent);
      // A canceled refund gives nothing back, like a failed one. Pending and
      // requires_action are not outcomes; a refund of a charge that has no
      // PaymentIntent was not made through OpenJim.
      const status = refund.status === 'succeeded' ? 'succeeded' : refund.status === 'failed' || refund.status === 'canceled' ? 'failed' : undefined;
      if (!providerPaymentId || !status) return [];
      return [{ type: 'refund.updated', providerRefundId: refund.id, providerPaymentId, status, amount: money(refund.amount, refund.currency) }];
    }
    case 'charge.dispute.created': {
      const dispute = event.data.object;
      const providerPaymentId = idOf(dispute.payment_intent);
      if (!providerPaymentId) return [];
      const opened: PaymentEvent = { type: 'dispute.opened', providerDisputeId: dispute.id, providerPaymentId, amount: money(dispute.amount, dispute.currency) };
      // Stripe sends 0 when the bank does not accept a response.
      const dueBy = dispute.evidence_details?.due_by;
      if (dueBy) opened.respondBy = new Date(dueBy * 1000).toISOString();
      return [opened];
    }
    case 'charge.dispute.closed': {
      const dispute = event.data.object;
      // warning_closed, prevented and the like did not move money either way.
      const outcome = dispute.status === 'won' ? 'won' : dispute.status === 'lost' ? 'lost' : undefined;
      return outcome ? [{ type: 'dispute.closed', providerDisputeId: dispute.id, outcome }] : [];
    }
    // The second is Stripe's card updater replacing an expired or reissued card.
    case 'payment_method.updated':
    case 'payment_method.automatically_updated': {
      const method = toPaymentMethod(event.data.object);
      return method ? [{ type: 'method.updated', providerMethodId: method.providerMethodId, method }] : [];
    }
    case 'payment_method.detached':
      return [{ type: 'method.removed', providerMethodId: event.data.object.id }];
    default:
      return [];
  }
}
