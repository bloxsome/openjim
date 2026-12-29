import {
  assertMoney,
  ProviderAccessError,
  UnknownCustomerError,
  UnsupportedCapabilityError,
  type ChargeInput,
  type ChargeResult,
  type CheckoutInput,
  type CheckoutSession,
  type ClientSetupPayload,
  type CustomerInput,
  type MethodKind,
  type MethodSetupOptions,
  type MethodSetupResult,
  type PaymentEvent,
  type PaymentMethod,
  type PaymentProvider,
  type ProviderAccountRef,
  type ProviderCapabilities,
  type ProviderCustomerRef,
  type RawWebhookRequest,
  type RefundInput,
  type RefundResult,
} from '@openjim/provider-kit';
import { hashKey, isSandbox, SquareAccounts, TRUST_KEY_MS } from './account.js';
import { pages, SquareApiError, SquareClient, type SquareCard, type SquarePayment, type SquareRefund } from './client.js';
import { mapDecline } from './declines.js';
import { toMethod, toMoney } from './mapping.js';
import { translateEvent } from './webhook.js';

const MAX_IDEMPOTENCY_KEY_LENGTH = 45;
const MAX_REFERENCE_LENGTH = 40;
const MAX_NOTE_LENGTH = 500;
const MAX_REFUND_REASON_LENGTH = 192;

/** Refusals of the amount or the account's right to take it. Asking again gets the same answer, and nothing was charged. */
const CHARGE_REFUSALS = ['AMOUNT_TOO_LOW', 'AMOUNT_TOO_HIGH', 'PAYMENT_LIMIT_EXCEEDED', 'CURRENCY_MISMATCH', 'UNSUPPORTED_CURRENCY'];

const REFUND_REFUSALS: Record<string, string> = {
  NOT_FOUND: 'Unknown payment',
  REFUND_AMOUNT_INVALID: 'The amount is more than what is left of the payment',
  REFUND_ALREADY_PENDING: 'Square is still working on an earlier refund of this payment. Try again when it is done',
  PAYMENT_NOT_REFUNDABLE: 'Square can no longer refund this payment',
  PAYMENT_NOT_REFUNDABLE_DUE_TO_DISPUTE: 'The payment is disputed, so it cannot be refunded',
  REFUND_DECLINED: 'The card issuer declined the refund',
  RESERVATION_DECLINED: 'The card issuer declined the refund',
};

/** Says so when Square refused the access token rather than the request. */
const accessOr = (err: unknown) => (err instanceof SquareApiError && err.refusesAccess ? new ProviderAccessError(err.message, err) : err);

function idempotencyKey(key: string): string {
  if (!key) throw new Error('An idempotency key is required');
  return key.length <= MAX_IDEMPOTENCY_KEY_LENGTH ? key : hashKey(key);
}

export class SquarePaymentProvider extends SquareAccounts implements PaymentProvider {
  async capabilities(account: ProviderAccountRef): Promise<ProviderCapabilities> {
    // Credentials that cannot be read must not keep the settings page from opening: that is where they are replaced.
    const credentials = await this.options.credentials(account.orgId).catch(() => undefined);
    return {
      methods: ['card'],
      offSessionCharges: true,
      inPerson: [],
      surcharge: false,
      partialRefunds: true,
      savesMethodAtCheckout: false,
      disputes: false,
      payoutReporting: false,
      currencies: credentials?.currency ? [credentials.currency] : [],
      testMode: credentials !== undefined && isSandbox(credentials.applicationId),
    };
  }

  async createCustomer(account: ProviderAccountRef, input: CustomerInput): Promise<ProviderCustomerRef> {
    const { client } = await this.connect(account);
    const details = {
      reference_id: input.personId,
      ...(input.givenName ? { given_name: input.givenName } : {}),
      ...(input.familyName ? { family_name: input.familyName } : {}),
      ...(input.email ? { email_address: input.email } : {}),
    };
    // The key covers everything sent: an identical retry returns the first
    // customer, and a corrected email is a new request rather than an error.
    const body = { idempotency_key: hashKey(account.orgId, JSON.stringify(details)), ...details };
    const { customer } = await client.request<{ customer?: { id?: string } }>('POST', '/v2/customers', body);
    if (!customer?.id) throw new Error('Square did not return the customer it created');
    return { providerCustomerId: customer.id };
  }

  /** What Square's Web Payments SDK needs to show its card fields inside our page. Neither value is secret. */
  async beginMethodSetup(
    account: ProviderAccountRef,
    _customer: ProviderCustomerRef,
    kind: MethodKind,
    options?: MethodSetupOptions,
  ): Promise<ClientSetupPayload> {
    if (kind !== 'card') throw new UnsupportedCapabilityError(this.id, `saving a "${kind}" payment method`);
    const { applicationId, locationId } = (await this.connect(account)).credentials;
    return { provider: this.id, data: { applicationId, locationId, ...options?.contact } };
  }

  async completeMethodSetup(account: ProviderAccountRef, customer: ProviderCustomerRef, token: string): Promise<MethodSetupResult> {
    const { client } = await this.connect(account);
    const { providerCustomerId } = customer;
    let card: SquareCard | undefined;
    try {
      ({ card } = await client.request<{ card?: SquareCard }>('POST', '/v2/cards', {
        // A token stores one card, so it is what makes this request itself.
        idempotency_key: hashKey(providerCustomerId, token),
        source_id: token,
        card: { customer_id: providerCustomerId },
      }));
    } catch (err) {
      if (err instanceof SquareApiError && err.has('CUSTOMER_NOT_FOUND')) throw new UnknownCustomerError(providerCustomerId);
      const decline = declineOf(err);
      if (decline) return { status: 'failed', reason: decline.reason };
      throw err;
    }
    const method = card && toMethod(card);
    if (!method) throw new Error('Square did not return the card it stored');
    return { status: 'saved', method };
  }

  async listMethods(account: ProviderAccountRef, customer: ProviderCustomerRef): Promise<PaymentMethod[]> {
    const { client } = await this.connect(account);
    const cards = pages<SquareCard>(client, '/v2/cards', 'cards', { customer_id: customer.providerCustomerId });
    const methods: PaymentMethod[] = [];
    try {
      for await (const card of cards) {
        const method = toMethod(card);
        if (method) methods.push(method);
      }
    } catch (err) {
      throw accessOr(err);
    }
    return methods;
  }

  /** Square never deletes a card. A disabled one cannot be charged again. */
  async detachMethod(account: ProviderAccountRef, providerMethodId: string): Promise<void> {
    const { client } = await this.connect(account);
    const path = `/v2/cards/${encodeURIComponent(providerMethodId)}`;
    try {
      await client.request('POST', `${path}/disable`);
    } catch (err) {
      if (!(err instanceof SquareApiError) || !err.isRefusal) throw accessOr(err);
      if (err.status === 404) return;
      // Whether Square refuses to disable a card twice is not documented, so ask how the card is.
      const { card } = await client.request<{ card?: SquareCard }>('GET', path);
      if (card?.enabled !== false) throw err;
    }
  }

  async charge(account: ProviderAccountRef, input: ChargeInput): Promise<ChargeResult> {
    assertMoney(input.amount);
    const { client, credentials } = await this.connect(account);
    const { amount, currency } = input.amount;
    // Square keeps one reference with a payment and returns it in events.
    const reference = input.metadata?.paymentId?.slice(0, MAX_REFERENCE_LENGTH);
    if (credentials.currency && credentials.currency !== currency) {
      // The gym may have been paid at another location when this was first sent. Only Square knows whether it went through.
      const { locations = [] } = reference ? await client.request<{ locations?: Array<{ id?: string }> }>('GET', '/v2/locations') : {};
      for (const { id } of locations) {
        const earlier = id && (await findPayment(client, id, reference!, amount, input.firstSentAt));
        if (earlier) return chargeResult(earlier);
      }
      return { status: 'failed', reason: 'amount_refused', retryable: false, message: `This Square location only takes payments in ${credentials.currency}` };
    }

    const body = {
      idempotency_key: idempotencyKey(input.idempotencyKey),
      source_id: input.providerMethodId,
      customer_id: input.customer.providerCustomerId,
      location_id: credentials.locationId,
      amount_money: { amount, currency },
      autocomplete: true,
      customer_details: { customer_initiated: !input.offSession, seller_keyed_in: false },
      ...(reference ? { reference_id: reference } : {}),
      ...(input.description ? { note: input.description.slice(0, MAX_NOTE_LENGTH) } : {}),
    };
    try {
      // How long Square remembers a key is not documented, so for an old one its payment is looked for first.
      if (reference && input.firstSentAt && Date.now() - input.firstSentAt.getTime() > TRUST_KEY_MS) {
        const earlier = await findPayment(client, credentials.locationId, reference, amount, input.firstSentAt);
        if (earlier) return chargeResult(earlier);
      }
      const { payment } = await client.request<{ payment?: SquarePayment }>('POST', '/v2/payments', body);
      return chargeResult(payment);
    } catch (err) {
      if (!(err instanceof SquareApiError)) throw err;
      // The key was used before with other details, so an earlier request got
      // through. Repeating this one can never work; its payment has to be found.
      if (err.has('IDEMPOTENCY_KEY_REUSED') && reference) {
        const earlier = await findPayment(client, credentials.locationId, reference, amount);
        if (earlier) return chargeResult(earlier);
      }
      const decline = declineOf(err) ?? (err.has(...CHARGE_REFUSALS) ? { reason: 'unknown' as const, retryable: false } : undefined);
      // Everything else is about the connection or the account, not an outcome.
      // The caller retries with the same idempotency key.
      if (!decline) throw err;
      const paymentId = (err.body.payment as SquarePayment | undefined)?.id;
      return { status: 'failed', ...decline, ...(paymentId ? { providerPaymentId: paymentId } : {}) };
    }
  }

  async refund(account: ProviderAccountRef, input: RefundInput): Promise<RefundResult> {
    if (input.amount) assertMoney(input.amount);
    const { client } = await this.connect(account);
    let refund: SquareRefund | undefined;
    try {
      const amount = input.amount ?? (await whatIsLeft(client, input.providerPaymentId));
      ({ refund } = await client.request<{ refund?: SquareRefund }>('POST', '/v2/refunds', {
        idempotency_key: idempotencyKey(input.idempotencyKey),
        payment_id: input.providerPaymentId,
        amount_money: amount,
        ...(input.reason ? { reason: input.reason.slice(0, MAX_REFUND_REASON_LENGTH) } : {}),
      }));
    } catch (err) {
      if (!(err instanceof SquareApiError)) throw err;
      const known = err.errors.map((e) => REFUND_REFUSALS[e.code]).find(Boolean);
      if (known && err.status < 500) return { status: 'failed', message: known };
      // A key used before belongs to a refund that may have gone through, so that one is not a "no".
      if (err.isRefusal && !err.has('IDEMPOTENCY_KEY_REUSED')) return { status: 'failed', message: 'Square refused the refund' };
      throw err;
    }
    return refundResult(refund);
  }

  async chargeState(account: ProviderAccountRef, providerPaymentId: string): Promise<ChargeResult> {
    const { client } = await this.connect(account);
    const { payment } = await client.request<{ payment?: SquarePayment }>('GET', `/v2/payments/${encodeURIComponent(providerPaymentId)}`);
    return chargeResult(payment);
  }

  async refundState(account: ProviderAccountRef, providerRefundId: string): Promise<RefundResult> {
    const { client } = await this.connect(account);
    const { refund } = await client.request<{ refund?: SquareRefund }>('GET', `/v2/refunds/${encodeURIComponent(providerRefundId)}`);
    return refundResult(refund);
  }

  async createCheckout(account: ProviderAccountRef, input: CheckoutInput): Promise<CheckoutSession> {
    assertMoney(input.amount);
    if (input.saveMethod) throw new UnsupportedCapabilityError(this.id, 'saving the payment method at checkout');
    const { client, credentials } = await this.connect(account);
    if (credentials.currency && credentials.currency !== input.amount.currency) throw new UnsupportedCapabilityError(this.id, `payments in ${input.amount.currency} at this location`);
    const { payment_link: link } = await client.request<{ payment_link?: { id?: string; url?: string } }>('POST', '/v2/online-checkout/payment-links', {
      idempotency_key: idempotencyKey(input.idempotencyKey),
      quick_pay: { name: 'Payment', price_money: input.amount, location_id: credentials.locationId },
      checkout_options: { redirect_url: input.successUrl },
    });
    if (!link?.id || !link.url) throw new Error('Square did not return a payment page');
    return { providerCheckoutId: link.id, url: link.url };
  }

  async parseWebhook(request: RawWebhookRequest): Promise<PaymentEvent[]> {
    return translateEvent(await this.genuineEvent(request));
  }
}

/** The payment a reference was sent with. Lists run a few seconds behind, so finding none proves nothing. */
async function findPayment(client: SquareClient, locationId: string, reference: string, amount: number, since?: Date): Promise<SquarePayment | undefined> {
  // An hour of room for clocks that disagree.
  const begin = since && { begin_time: new Date(since.getTime() - 3_600_000).toISOString() };
  const query = { location_id: locationId, total: String(amount), sort_order: 'DESC', ...begin };
  for await (const payment of pages<SquarePayment>(client, '/v2/payments', 'payments', query)) {
    if (payment.reference_id === reference) return payment;
  }
  return undefined;
}

async function whatIsLeft(client: SquareClient, paymentId: string) {
  const { payment } = await client.request<{ payment?: SquarePayment }>('GET', `/v2/payments/${encodeURIComponent(paymentId)}`);
  if (!payment?.total_money) throw new Error('Square did not return the payment');
  const total = toMoney(payment.total_money);
  const left = total.amount - (payment.refunded_money?.amount ?? 0);
  // With nothing left this is either one refund too many, which Square turns
  // down, or a repeat of the full refund, which Square knows by its key.
  return left > 0 ? { ...total, amount: left } : total;
}

function declineOf(err: unknown) {
  if (!(err instanceof SquareApiError) || !err.isRefusal) return undefined;
  const decline = mapDecline(err.errors);
  if (decline) return decline;
  // The card or its owner is no longer known at Square. Only adding the card again helps.
  const gone = err.has('CUSTOMER_NOT_FOUND') || err.errors.some((e) => e.field === 'source_id');
  return gone ? { reason: 'invalid_method' as const, retryable: false } : undefined;
}

function chargeResult(payment: SquarePayment | undefined): ChargeResult {
  if (!payment?.id) throw new Error('Square did not return the payment');
  const providerPaymentId = payment.id;
  switch (payment.status) {
    case 'COMPLETED':
      return { status: 'succeeded', providerPaymentId, amount: toMoney(payment.amount_money ?? {}) };
    case 'APPROVED':
    case 'PENDING':
      return { status: 'pending', providerPaymentId, amount: toMoney(payment.amount_money ?? {}) };
    case 'FAILED':
    case 'CANCELED':
      return { status: 'failed', providerPaymentId, ...(mapDecline(payment.card_details?.errors ?? []) ?? { reason: 'unknown', retryable: false }) };
    default:
      throw new Error(`Square returned payment ${providerPaymentId} in an unexpected state`);
  }
}

function refundResult(refund: SquareRefund | undefined): RefundResult {
  if (!refund?.id || !refund.amount_money) throw new Error('Square did not return the refund');
  switch (refund.status) {
    case 'COMPLETED':
    case 'PENDING':
      return { status: refund.status === 'COMPLETED' ? 'succeeded' : 'pending', providerRefundId: refund.id, amount: toMoney(refund.amount_money) };
    case 'REJECTED':
      return { status: 'failed', message: 'Square rejected the refund' };
    case 'FAILED':
      return { status: 'failed', message: 'Square could not complete the refund' };
    default:
      throw new Error(`Square returned refund ${refund.id} in an unexpected state`);
  }
}
