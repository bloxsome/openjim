import Stripe from 'stripe';
import { ProviderAccessError, UnknownCustomerError, type ChargeResult, type ProviderCustomerRef } from '@openjim/provider-kit';
import { mapDecline } from './declines.js';

export function isStripeError(err: unknown): err is InstanceType<typeof Stripe.errors.StripeError> {
  return err instanceof Stripe.errors.StripeError;
}

export function isInvalidRequest(err: unknown): err is InstanceType<typeof Stripe.errors.StripeInvalidRequestError> {
  return err instanceof Stripe.errors.StripeInvalidRequestError;
}

/**
 * Stripe's own wording, without the request id the SDK puts in front of
 * `Error.message`. For card errors this text is written for the customer.
 */
export function stripeMessage(err: InstanceType<typeof Stripe.errors.StripeError>): string | undefined {
  const { raw } = err;
  const message = typeof raw === 'object' && raw !== null && 'message' in raw ? raw.message : undefined;
  return typeof message === 'string' && message ? message : undefined;
}

/**
 * Refusals of the amount or its currency, made before any money moves. Asking again gets the same answer. Only codes
 * that say so for certain belong here: a limit over a stretch of time, for one, can let the same charge through later.
 */
const AMOUNT_REFUSALS = new Set(['amount_too_small', 'amount_too_large', 'payment_method_currency_mismatch']);

/** For `.catch`: undefined when Stripe no longer has what was asked for. */
export function unlessMissing(err: unknown): undefined {
  if (!isInvalidRequest(err) || err.code !== 'resource_missing') throw err;
}

/** Say so when a request failed because the account does not have this customer. */
export async function knownCustomer<T>({ providerCustomerId }: ProviderCustomerRef, request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (err) {
    if (isInvalidRequest(err) && err.code === 'resource_missing' && err.param === 'customer') throw new UnknownCustomerError(providerCustomerId);
    throw err;
  }
}

/** Say so when Stripe refused the keys. Its own message can echo part of them, so it is not passed on. */
export async function withAccess<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (err) {
    if (err instanceof Stripe.errors.StripeAuthenticationError || err instanceof Stripe.errors.StripePermissionError) {
      throw new ProviderAccessError(`Stripe refused the key (${err.type})`);
    }
    throw err;
  }
}

/**
 * Turn a thrown Stripe error into a failed charge when it is the customer's
 * payment method or the amount that was refused. Returns undefined for everything else.
 */
export function chargeFailure(err: unknown): ChargeResult | undefined {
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
