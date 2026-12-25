import Stripe from 'stripe';
import { UnknownCustomerError, type ChargeResult, type ProviderCustomerRef } from '@openjim/provider-kit';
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

/**
 * Turn a thrown Stripe error into a failed charge when it is the customer's
 * payment method that was refused. Returns undefined for everything else.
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
  return undefined;
}
