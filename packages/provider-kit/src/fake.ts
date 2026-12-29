import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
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
  type CustomerInput,
  type DeclineReason,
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
} from './payments.js';

/**
 * Deterministic in-memory provider for development and tests.
 *
 * Method ids choose the outcome:
 *   pm_fake_ok                  succeeds
 *   pm_fake_pending             stays pending (like a bank debit)
 *   pm_fake_decline             card_declined, not retryable
 *   pm_fake_insufficient_funds  insufficient_funds, retryable
 *   pm_fake_expired             expired_method, not retryable
 */
export const FAKE_METHODS = {
  ok: 'pm_fake_ok',
  pending: 'pm_fake_pending',
  decline: 'pm_fake_decline',
  insufficientFunds: 'pm_fake_insufficient_funds',
  expired: 'pm_fake_expired',
} as const;

/** Enough to try out a gym in most places; other currencies are refused, as real providers do. */
const CURRENCIES: readonly string[] = ['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'JPY', 'ISK'];

const FAILURES: Record<string, { reason: DeclineReason; retryable: boolean }> = {
  [FAKE_METHODS.decline]: { reason: 'card_declined', retryable: false },
  [FAKE_METHODS.insufficientFunds]: { reason: 'insufficient_funds', retryable: true },
  [FAKE_METHODS.expired]: { reason: 'expired_method', retryable: false },
};

interface StoredPayment {
  amount: number;
  currency: string;
  refunded: number;
  status: 'succeeded' | 'pending' | 'failed';
}

interface StoredReader extends CardReader {
  orgId: string;
  /** What it does with a card: the registration code chooses, see FAKE_READERS. */
  outcome: 'approve' | 'decline' | 'wait';
  /** The payment on its screen. */
  showing?: { providerPaymentId: string; since: number };
}

/**
 * Registration codes of the fake's card readers. Any other code is refused.
 * A buyer at an approving or declining reader takes a moment to find their card.
 */
export const FAKE_READERS = {
  approve: 'fake-reader-ok',
  decline: 'fake-reader-decline',
  /** Nobody ever presents a card, until the payment is canceled or a test calls presentCard. */
  wait: 'fake-reader-wait',
  offline: 'fake-reader-offline',
} as const;

const FAKE_LAST4: Record<string, string> = {
  [FAKE_METHODS.ok]: '4242',
  [FAKE_METHODS.pending]: '6789',
  [FAKE_METHODS.decline]: '0002',
  [FAKE_METHODS.insufficientFunds]: '9995',
  [FAKE_METHODS.expired]: '0069',
};

export class FakePaymentProvider implements PaymentProvider {
  readonly id: string = 'fake';
  readonly displayName: string = 'Fake provider (development only)';

  private readonly customers = new Map<string, Set<string>>();
  private readonly payments = new Map<string, StoredPayment>();
  private readonly refunds = new Map<string, RefundResult>();
  /** For tests: whether refunds wait for `settleRefund`. */
  refundsPend = false;
  private readonly readers = new Map<string, StoredReader>();
  /** Payments begun for a reader, and how they ended. */
  private readonly inPerson = new Map<string, { amount: Money; ended?: ChargeResult }>();
  private readonly idempotent = new Map<string, unknown>();

  /**
   * @param options.demo For running the apps locally without a real provider:
   * every customer can use every test method without a client SDK step, and
   * customers and readers survive a server restart (the fake keeps its state in memory).
   * Tests leave this off so they exercise the real setup-then-attach flow.
   */
  constructor(
    private readonly webhookSecret = 'fake-webhook-secret',
    private readonly options: { demo?: boolean; /** How long a buyer takes at a reader. */ cardAfterMs?: number } = {},
  ) {}

  async capabilities(): Promise<ProviderCapabilities> {
    return {
      methods: ['card', 'bank_debit'],
      offSessionCharges: true,
      inPerson: ['reader'],
      surcharge: true,
      partialRefunds: true,
      savesMethodAtCheckout: true,
      disputes: false,
      payoutReporting: false,
      currencies: [...CURRENCIES],
      testMode: true,
    };
  }

  async createCustomer(_account: ProviderAccountRef, _input: CustomerInput): Promise<ProviderCustomerRef> {
    const providerCustomerId = `cus_fake_${randomUUID()}`;
    this.customers.set(providerCustomerId, new Set(this.options.demo ? Object.values(FAKE_METHODS) : []));
    return { providerCustomerId };
  }

  async beginMethodSetup(
    _account: ProviderAccountRef,
    customer: ProviderCustomerRef,
    kind: MethodKind,
    _options?: MethodSetupOptions,
  ): Promise<ClientSetupPayload> {
    this.requireCustomer(customer);
    return { provider: this.id, data: { customerId: customer.providerCustomerId, kind } };
  }

  /** Test helper standing in for the provider's client SDK completing a setup. */
  attachMethod(customer: ProviderCustomerRef, providerMethodId: string): void {
    this.requireCustomer(customer).add(providerMethodId);
  }

  async listMethods(_account: ProviderAccountRef, customer: ProviderCustomerRef): Promise<PaymentMethod[]> {
    return [...this.requireCustomer(customer)].map((providerMethodId) => ({
      providerMethodId,
      kind: providerMethodId === FAKE_METHODS.pending ? 'bank_debit' : 'card',
      // Distinct details per test method so they can be told apart in a list.
      brand: providerMethodId === FAKE_METHODS.pending ? 'Test bank' : 'Test card',
      last4: FAKE_LAST4[providerMethodId] ?? '0000',
    }));
  }

  async detachMethod(_account: ProviderAccountRef, providerMethodId: string): Promise<void> {
    // In demo mode the test methods are shared by everyone, so removing one person's must not remove it for all.
    if (this.options.demo) return;
    for (const methods of this.customers.values()) methods.delete(providerMethodId);
  }

  async charge(_account: ProviderAccountRef, input: ChargeInput): Promise<ChargeResult> {
    return this.once(`charge:${input.idempotencyKey}`, () => {
      assertMoney(input.amount);
      if (!CURRENCIES.includes(input.amount.currency)) return { status: 'failed', reason: 'amount_refused', retryable: false } as const;
      if (!this.methodsOf(input.customer)?.has(input.providerMethodId)) {
        return { status: 'failed', reason: 'invalid_method', retryable: false } as const;
      }
      const failure = FAILURES[input.providerMethodId];
      if (failure) return { status: 'failed', ...failure } as const;

      const providerPaymentId = `pay_fake_${randomUUID()}`;
      const status = input.providerMethodId === FAKE_METHODS.pending ? 'pending' : 'succeeded';
      this.payments.set(providerPaymentId, { ...input.amount, refunded: 0, status });
      return { status, providerPaymentId, amount: input.amount } as const;
    });
  }

  async refund(_account: ProviderAccountRef, input: RefundInput): Promise<RefundResult> {
    return this.once(`refund:${input.idempotencyKey}`, () => {
      const payment = this.payments.get(input.providerPaymentId);
      if (!payment) return { status: 'failed', message: 'Unknown payment' } as const;
      if (payment.status !== 'succeeded') return { status: 'failed', message: 'Payment has not settled' } as const;
      const amount = input.amount ?? { amount: payment.amount - payment.refunded, currency: payment.currency };
      assertMoney(amount);
      if (amount.currency !== payment.currency) return { status: 'failed', message: 'Currency mismatch' } as const;
      if (amount.amount === 0 || amount.amount > payment.amount - payment.refunded) {
        return { status: 'failed', message: 'Refund exceeds the refundable amount' } as const;
      }
      payment.refunded += amount.amount;
      const providerRefundId = `re_fake_${randomUUID()}`;
      const refund = { status: this.refundsPend ? 'pending' : 'succeeded', providerRefundId, amount } as const;
      this.refunds.set(providerRefundId, refund);
      return refund;
    });
  }

  async chargeState(_account: ProviderAccountRef, providerPaymentId: string): Promise<ChargeResult> {
    const payment = this.payments.get(providerPaymentId);
    if (!payment) throw new Error(`Unknown payment ${providerPaymentId}`);
    const { status, amount, currency } = payment;
    if (status === 'failed') return { status, providerPaymentId, reason: 'insufficient_funds', retryable: true };
    return { status, providerPaymentId, amount: { amount, currency } };
  }

  async refundState(_account: ProviderAccountRef, providerRefundId: string): Promise<RefundResult> {
    const refund = this.refunds.get(providerRefundId);
    if (!refund) throw new Error(`Unknown refund ${providerRefundId}`);
    return refund;
  }

  /** Test helper: a pending payment goes through or bounces, and no webhook says so. */
  settlePayment(providerPaymentId: string, status: 'succeeded' | 'failed'): void {
    this.payments.get(providerPaymentId)!.status = status;
  }

  /** Test helper: the same for a pending refund. */
  settleRefund(providerRefundId: string, status: 'succeeded' | 'failed'): void {
    const refund = this.refunds.get(providerRefundId)!;
    if (refund.status === 'failed') return;
    this.refunds.set(providerRefundId, status === 'failed' ? { status, message: 'The bank sent the refund back' } : { ...refund, status });
  }

  async createCheckout(_account: ProviderAccountRef, input: CheckoutInput): Promise<CheckoutSession> {
    return this.once(`checkout:${input.idempotencyKey}`, () => {
      this.assertCharges(input.amount);
      const providerCheckoutId = `co_fake_${randomUUID()}`;
      return { providerCheckoutId, url: `https://fake-payments.invalid/checkout/${providerCheckoutId}` };
    });
  }

  private assertCharges(amount: Money): void {
    assertMoney(amount);
    if (!CURRENCIES.includes(amount.currency)) throw new UnsupportedCapabilityError(this.id, `payments in ${amount.currency}`);
  }

  async listReaders(account: ProviderAccountRef): Promise<CardReader[]> {
    return [...this.readers.values()].filter((r) => r.orgId === account.orgId).map(({ providerReaderId, label, online }) => ({ providerReaderId, label, online }));
  }

  async registerReader(account: ProviderAccountRef, input: RegisterReaderInput): Promise<CardReader> {
    const kind = Object.entries(FAKE_READERS).find(([, code]) => code === input.registrationCode)?.[0];
    if (!kind) throw new Error(`The fake provider knows no reader with this code. Try ${FAKE_READERS.approve}.`);
    const { providerReaderId, label, online } = this.addReader(account.orgId, `reader_fake_${kind}_${randomUUID()}`, input.label);
    return { providerReaderId, label, online };
  }

  /** The id says how the reader behaves, so that one can be brought back in demo mode. */
  private addReader(orgId: string, providerReaderId: string, label: string): StoredReader {
    const kind = providerReaderId.split('_')[2];
    // An id that names no kind, as a reader brought back in demo mode may have, declines.
    const outcome = kind === 'approve' ? 'approve' : kind === 'wait' || kind === 'offline' ? 'wait' : 'decline';
    const reader: StoredReader = { providerReaderId, label, online: kind !== 'offline', orgId, outcome };
    this.readers.set(providerReaderId, reader);
    return reader;
  }

  async beginInPersonPayment(_account: ProviderAccountRef, input: InPersonInput): Promise<InPersonSession> {
    return this.once(`in-person:${input.idempotencyKey}`, () => {
      this.assertCharges(input.amount);
      const providerPaymentId = `pay_fake_${randomUUID()}`;
      this.inPerson.set(providerPaymentId, { amount: input.amount });
      return { providerPaymentId, client: { provider: this.id, data: {} } };
    });
  }

  async presentOnReader(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<void> {
    const reader = this.requireReader(account, payment.providerReaderId);
    if (!reader.online) throw new ReaderUnavailableError('The card reader is offline');
    if (reader.showing) {
      const { providerPaymentId } = reader.showing;
      if ((await this.readerPaymentState(account, { providerPaymentId, providerReaderId: reader.providerReaderId })).status === 'waiting') {
        throw new ReaderUnavailableError('The card reader is busy with another payment');
      }
    }
    reader.showing = { providerPaymentId: payment.providerPaymentId, since: Date.now() };
  }

  async readerPaymentState(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<InPersonState> {
    const stored = this.requireInPerson(payment.providerPaymentId);
    if (stored.ended) return stored.ended;
    const reader = this.readers.get(payment.providerReaderId);
    if (reader?.orgId !== account.orgId || reader.showing?.providerPaymentId !== payment.providerPaymentId || reader.outcome === 'wait') return { status: 'waiting' };
    if (Date.now() - reader.showing.since < (this.options.cardAfterMs ?? 0)) return { status: 'waiting' };
    return this.endInPerson(payment.providerPaymentId, reader.outcome === 'approve');
  }

  async cancelReaderPayment(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<InPersonState> {
    const stored = this.requireInPerson(payment.providerPaymentId);
    stored.ended ??= { status: 'failed', providerPaymentId: payment.providerPaymentId, reason: 'canceled', retryable: false };
    const reader = this.readers.get(payment.providerReaderId);
    if (reader?.orgId === account.orgId && reader.showing?.providerPaymentId === payment.providerPaymentId) delete reader.showing;
    return stored.ended;
  }

  /** Test helper: a buyer holds their card to whichever reader shows this payment. */
  presentCard(providerPaymentId: string, approved = true): void {
    this.endInPerson(providerPaymentId, approved);
  }

  private endInPerson(providerPaymentId: string, approved: boolean): ChargeResult {
    const stored = this.requireInPerson(providerPaymentId);
    if (stored.ended) return stored.ended;
    if (approved) this.payments.set(providerPaymentId, { ...stored.amount, refunded: 0, status: 'succeeded' });
    stored.ended = approved
      ? { status: 'succeeded', providerPaymentId, amount: stored.amount }
      : { status: 'failed', providerPaymentId, reason: 'card_declined', retryable: false };
    return stored.ended;
  }

  private requireInPerson(providerPaymentId: string) {
    const stored = this.inPerson.get(providerPaymentId);
    if (!stored) throw new Error(`Unknown in-person payment ${providerPaymentId}`);
    return stored;
  }

  private requireReader(account: ProviderAccountRef, providerReaderId: string): StoredReader {
    const reader = this.readers.get(providerReaderId) ?? (this.options.demo ? this.addReader(account.orgId, providerReaderId, 'Test reader') : undefined);
    if (reader?.orgId !== account.orgId) throw new ReaderUnavailableError('The payment provider no longer knows this card reader');
    return reader;
  }

  /** Test helper: build a signed webhook request carrying these events. */
  signWebhook(events: PaymentEvent[]): RawWebhookRequest {
    const rawBody = Buffer.from(JSON.stringify({ events }));
    return { headers: { 'x-fake-signature': this.sign(rawBody) }, rawBody };
  }

  async parseWebhook(request: RawWebhookRequest): Promise<PaymentEvent[]> {
    const given = request.headers['x-fake-signature'];
    const expected = this.sign(request.rawBody);
    if (typeof given !== 'string' || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new WebhookVerificationError();
    }
    return (JSON.parse(request.rawBody.toString('utf8')) as { events: PaymentEvent[] }).events;
  }

  private sign(body: Buffer): string {
    return createHmac('sha256', this.webhookSecret).update(body).digest('hex');
  }

  private requireCustomer(customer: ProviderCustomerRef): Set<string> {
    const methods = this.methodsOf(customer);
    if (!methods) throw new UnknownCustomerError(customer.providerCustomerId);
    return methods;
  }

  private methodsOf(customer: ProviderCustomerRef): Set<string> | undefined {
    let methods = this.customers.get(customer.providerCustomerId);
    if (!methods && this.options.demo) {
      methods = new Set(Object.values(FAKE_METHODS));
      this.customers.set(customer.providerCustomerId, methods);
    }
    return methods;
  }

  private once<T>(key: string, run: () => T): T {
    if (this.idempotent.has(key)) return this.idempotent.get(key) as T;
    const result = run();
    this.idempotent.set(key, result);
    return result;
  }
}
