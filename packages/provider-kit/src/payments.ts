/**
 * Payment provider port.
 *
 * OpenJim owns the subscription engine (billing day, proration, holds, retries).
 * A provider only stores payment methods and moves money. Card data never
 * reaches OpenJim: adapters hand the client a provider-hosted setup or checkout
 * payload and OpenJim keeps opaque references.
 */

/**
 * Integer amount in the currency's minor unit (cents for USD). Never a float.
 * How many decimals a currency has is fixed in packages/contracts/src/money.ts.
 * An adapter whose provider counts in another unit converts what it sends and
 * everything it reads back, events included.
 */
export interface Money {
  amount: number;
  /** ISO 4217, upper case. */
  currency: string;
}

export type MethodKind = 'card' | 'bank_debit' | 'wallet';
export type InPersonKind = 'reader' | 'tap_to_pay';

export interface ProviderCapabilities {
  methods: MethodKind[];
  /** Can charge a stored method with the customer absent (recurring billing). */
  offSessionCharges: boolean;
  inPerson: InPersonKind[];
  /** Supports a separate surcharge / fee pass-through line. */
  surcharge: boolean;
  partialRefunds: boolean;
  /** createCheckout can also store the method it was paid with. When false, it refuses `saveMethod`. */
  savesMethodAtCheckout: boolean;
  disputes: boolean;
  payoutReporting: boolean;
  /**
   * ISO 4217 codes a gym can connect this account with and make plans in. An adapter may go on charging others for gyms that
   * already do, but refuses one whose unit at the provider it is not sure of: `charge` with `amount_refused`, what else takes
   * an amount with UnsupportedCapabilityError. Before `charge` refuses, it asks the provider whether an earlier try with
   * this `paymentId` went through. Empty while that is unknown because nothing is connected.
   */
  currencies: string[];
  /** The connected account is for trying things out: it moves no real money. */
  testMode: boolean;
}

/** Identifies the organization's account at the provider. Opaque to OpenJim. */
export interface ProviderAccountRef {
  orgId: string;
  /** Adapter-defined connection data (account id, location id, ...). No secrets. */
  account: Record<string, string>;
}

export interface CustomerInput {
  /** OpenJim person id; adapters should store it as provider metadata. */
  personId: string;
  email?: string;
  givenName?: string;
  familyName?: string;
}

export interface ProviderCustomerRef {
  providerCustomerId: string;
}

export interface PaymentMethod {
  providerMethodId: string;
  kind: MethodKind;
  /** Display only, e.g. "Visa", "Checking". */
  brand?: string;
  last4?: string;
  expMonth?: number;
  expYear?: number;
}

/**
 * What the client needs to collect a method. Opaque to OpenJim, with one
 * convention: when `data.url` is present the provider hosts the whole form,
 * and the client only has to send the person there and wait for them to return.
 * Otherwise the client shows the provider's own card fields inside its page,
 * which takes a component written for that provider.
 */
export interface ClientSetupPayload {
  provider: string;
  data: Record<string, string>;
}

export interface MethodSetupOptions {
  /** Where a provider-hosted form sends the person when they finish or give up. */
  returnUrl?: string;
  /** Who the method is for, where the provider's form wants it to check the cardholder. */
  contact?: Pick<CustomerInput, 'email' | 'givenName' | 'familyName'>;
}

export type MethodSetupResult =
  | { status: 'saved'; method: PaymentMethod }
  /** The card was refused. Entering it again, or another one, can help. */
  | { status: 'failed'; reason: DeclineReason };

/** One value an organization enters to connect its own account at the provider. */
export interface CredentialField {
  key: string;
  label: string;
  /** Shown under the input: where to find the value. */
  help?: string;
  /** Secret values are write-only: stored encrypted and never returned by the API. */
  secret: boolean;
}

export interface ChargeInput {
  /** Required. The same key must return the same result and never charge twice. */
  idempotencyKey: string;
  /**
   * When this key may first have been sent. Providers forget keys after a
   * while; an adapter given an old one must look for the earlier charge before
   * it makes another.
   */
  firstSentAt?: Date;
  customer: ProviderCustomerRef;
  providerMethodId: string;
  amount: Money;
  /** Portion of `amount` that is a surcharge, when the provider reports it separately. */
  surcharge?: Money;
  /** True when the customer is not present (scheduled billing, retries). */
  offSession: boolean;
  description?: string;
  /**
   * OpenJim's references. `paymentId` must come back in the events about this
   * payment: an event can arrive before the answer to the charge, and is then
   * the only thing that says which payment it is about. The others are for
   * people reading the provider's dashboard; an adapter may drop them.
   */
  metadata?: Record<string, string>;
}

export type DeclineReason =
  | 'insufficient_funds'
  | 'card_declined'
  | 'expired_method'
  | 'authentication_required'
  | 'invalid_method'
  /** Given up by the buyer or by staff, at a card reader. */
  | 'canceled'
  /** The provider never charges this amount, or this currency, to such a method. */
  | 'amount_refused'
  | 'unknown';

export type ChargeResult =
  | { status: 'succeeded'; providerPaymentId: string; amount: Money }
  /** Bank debits and similar: outcome arrives later as a webhook event. */
  | { status: 'pending'; providerPaymentId: string; amount: Money }
  | { status: 'failed'; providerPaymentId?: string; reason: DeclineReason; retryable: boolean; message?: string };

export interface RefundInput {
  idempotencyKey: string;
  /** As for a charge. */
  firstSentAt?: Date;
  providerPaymentId: string;
  /** Omit for a full refund. */
  amount?: Money;
  reason?: string;
}

export type RefundResult =
  | { status: 'succeeded' | 'pending'; providerRefundId: string; amount: Money }
  | { status: 'failed'; message: string };

export interface CheckoutInput {
  idempotencyKey: string;
  amount: Money;
  customer?: ProviderCustomerRef;
  /** Save the method used for later off-session charges. Only when capabilities().savesMethodAtCheckout is true. */
  saveMethod: boolean;
  successUrl: string;
  /** Not every provider's page has a way to give up; the person then closes it. */
  cancelUrl: string;
  metadata?: Record<string, string>;
}

export interface CheckoutSession {
  providerCheckoutId: string;
  /** Hosted page to redirect to, or embedded payload for the client SDK. */
  url?: string;
  client?: ClientSetupPayload;
}

export interface InPersonInput {
  idempotencyKey: string;
  amount: Money;
  kind: InPersonKind;
  customer?: ProviderCustomerRef;
  saveMethod: boolean;
  metadata?: Record<string, string>;
}

export interface InPersonSession {
  providerPaymentId: string;
  /** Passed to the provider's native mobile SDK by the adapter's client half. */
  client: ClientSetupPayload;
}

/** A card reader that stands on a counter and is driven through the provider, not by the device OpenJim runs on. */
export interface CardReader {
  providerReaderId: string;
  label: string;
  online: boolean;
}

export interface RegisterReaderInput {
  /** The code a new reader shows on its screen. */
  registrationCode: string;
  label: string;
}

export interface ReaderPaymentRef {
  providerPaymentId: string;
  providerReaderId: string;
}

/** Where an in-person payment stands. `failed` is final: the same payment can no longer succeed. */
export type InPersonState = { status: 'waiting' } | ChargeResult;

/** A reader said no before showing anything, so no card can have been charged. The message is fit to show staff. */
export class ReaderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReaderUnavailableError';
  }
}

export interface DisputeEvidence {
  providerDisputeId: string;
  text: string;
  /** Object-storage keys of supporting files. */
  fileKeys: string[];
}

export interface Payout {
  providerPayoutId: string;
  amount: Money;
  fees: Money;
  arrivalDate: string;
  status: 'pending' | 'paid' | 'failed';
}

export interface RawWebhookRequest {
  /**
   * The organization whose webhook address was called. Providers where each
   * organization connects its own account need it to pick the signing secret.
   */
  orgId?: string;
  /**
   * The address as it was given to the provider, not as the request arrived:
   * proxies change that, and some providers sign it together with the body.
   */
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  /** Unparsed body; adapters verify signatures over the exact bytes. */
  rawBody: Buffer;
}

/** Provider events normalized to what the billing module understands. */
export type PaymentEvent =
  | { type: 'payment.succeeded'; providerPaymentId: string; amount: Money; metadata: Record<string, string> }
  | { type: 'payment.failed'; providerPaymentId: string; reason: DeclineReason; retryable: boolean; metadata: Record<string, string> }
  | { type: 'refund.updated'; providerRefundId: string; providerPaymentId: string; status: 'succeeded' | 'failed'; amount: Money }
  | { type: 'dispute.opened'; providerDisputeId: string; providerPaymentId: string; amount: Money; respondBy?: string }
  | { type: 'dispute.closed'; providerDisputeId: string; outcome: 'won' | 'lost' }
  | { type: 'method.updated'; providerMethodId: string; method: PaymentMethod }
  | { type: 'method.removed'; providerMethodId: string }
  | { type: 'payout.paid'; payout: Payout };

export class WebhookVerificationError extends Error {
  constructor(message = 'Webhook signature verification failed') {
    super(message);
    this.name = 'WebhookVerificationError';
  }
}

/**
 * The connected account has no such customer: the organization now uses another
 * account, or somebody deleted the customer at the provider. A new one helps.
 * Thrown by whatever takes a customer, except `charge`: that fails with
 * `invalid_method`, because the stored method is gone as well.
 */
export class UnknownCustomerError extends Error {
  constructor(providerCustomerId: string) {
    super(`The payment provider has no customer ${providerCustomerId}`);
    this.name = 'UnknownCustomerError';
  }
}

/**
 * The organization's account cannot be used: no keys are stored, or the provider refuses them. Asking again gets the same
 * answer until somebody enters others, unlike when a provider does not answer. `listMethods` and `detachMethod` tell the
 * two apart, because people who leave cannot wait for new keys.
 */
export class ProviderAccessError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'ProviderAccessError';
  }
}

export class UnsupportedCapabilityError extends Error {
  constructor(provider: string, capability: string) {
    super(`Payment provider "${provider}" does not support ${capability}`);
    this.name = 'UnsupportedCapabilityError';
  }
}

export interface PaymentProvider {
  /** Stable identifier stored with every payment method, e.g. "stripe", "square". */
  readonly id: string;
  readonly displayName: string;

  /**
   * True when the provider hosts the whole method-entry form: beginMethodSetup
   * then needs options.returnUrl and answers with `data.url`, and new methods
   * are picked up afterwards with listMethods.
   */
  readonly hostedSetup?: boolean;

  /**
   * What an organization must enter to connect its own account. Omit when the
   * provider needs nothing per organization. The server stores the values
   * encrypted and hands them to the adapter through whatever resolver the
   * adapter's constructor takes; they never travel in ProviderAccountRef.
   */
  readonly credentialFields?: readonly CredentialField[];
  /**
   * Check credentials against the provider before they are saved. Throws an
   * Error with a message fit to show the person. May return facts it learned
   * about the account, which are stored with the credentials.
   */
  verifyCredentials?(credentials: Record<string, string>, gym?: { currency: string }): Promise<Record<string, string> | void>;

  /** What this provider and this account can do. The UI hides everything else. */
  capabilities(account: ProviderAccountRef): Promise<ProviderCapabilities>;

  createCustomer(account: ProviderAccountRef, input: CustomerInput): Promise<ProviderCustomerRef>;

  beginMethodSetup(account: ProviderAccountRef, customer: ProviderCustomerRef, kind: MethodKind, options?: MethodSetupOptions): Promise<ClientSetupPayload>;
  /**
   * Only for providers whose form leaves the client with a one-time token that
   * the server has to turn into a stored method. Without it, the form itself
   * stores the method. The same token must return the same method, however
   * often it is sent.
   */
  completeMethodSetup?(account: ProviderAccountRef, customer: ProviderCustomerRef, token: string): Promise<MethodSetupResult>;
  listMethods(account: ProviderAccountRef, customer: ProviderCustomerRef): Promise<PaymentMethod[]>;
  detachMethod(account: ProviderAccountRef, providerMethodId: string): Promise<void>;

  charge(account: ProviderAccountRef, input: ChargeInput): Promise<ChargeResult>;
  refund(account: ProviderAccountRef, input: RefundInput): Promise<RefundResult>;
  /**
   * How a charge stands now, by the id that `charge` answered with. Bank debits settle days later, and a webhook that
   * says so can get lost. Throws when the provider does not know the payment: that says nothing about the money.
   */
  chargeState(account: ProviderAccountRef, providerPaymentId: string): Promise<ChargeResult>;
  /** The same for a refund, by the id that `refund` answered with. */
  refundState(account: ProviderAccountRef, providerRefundId: string): Promise<RefundResult>;

  createCheckout(account: ProviderAccountRef, input: CheckoutInput): Promise<CheckoutSession>;

  /**
   * Optional: only when capabilities().inPerson is non-empty. Writes the payment down at the provider and shows it to
   * nobody yet, so losing the answer loses nothing. Idempotent.
   */
  beginInPersonPayment?(account: ProviderAccountRef, input: InPersonInput): Promise<InPersonSession>;
  /** Optional, like the four below it: only when capabilities().inPerson includes `reader`. */
  listReaders?(account: ProviderAccountRef): Promise<CardReader[]>;
  /** Throws an Error with a message fit to show the person when the code is not accepted. */
  registerReader?(account: ProviderAccountRef, input: RegisterReaderInput): Promise<CardReader>;
  /** Ask the buyer for their card on the reader. Throws ReaderUnavailableError when it is offline or busy. */
  presentOnReader?(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<void>;
  readerPaymentState?(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<InPersonState>;
  /** Give up on it. Answers with how it ended, which is `succeeded` when the card was faster. */
  cancelReaderPayment?(account: ProviderAccountRef, payment: ReaderPaymentRef): Promise<InPersonState>;
  /** Optional: only when capabilities().disputes is true. */
  submitDisputeEvidence?(account: ProviderAccountRef, input: DisputeEvidence): Promise<void>;
  /** Optional: only when capabilities().payoutReporting is true. */
  listPayouts?(account: ProviderAccountRef, range: { from: string; to: string }): Promise<Payout[]>;

  /** Verify and translate a provider webhook. Throws WebhookVerificationError on a bad signature. */
  parseWebhook(request: RawWebhookRequest): Promise<PaymentEvent[]>;
}

export function assertMoney(money: Money): void {
  if (!Number.isSafeInteger(money.amount) || money.amount < 0) {
    throw new RangeError(`Money amount must be a non-negative integer in minor units, got ${money.amount}`);
  }
  if (!/^[A-Z]{3}$/.test(money.currency)) {
    throw new RangeError(`Money currency must be an upper-case ISO 4217 code, got "${money.currency}"`);
  }
}
