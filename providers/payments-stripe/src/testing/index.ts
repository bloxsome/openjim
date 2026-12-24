/**
 * An in-memory stand-in for Stripe's HTTP API, for tests of code that uses
 * this adapter. It models what the adapter calls; it is not Stripe.
 */
export * from './fakeStripe.js';
export { signedWebhook, stripeEvent } from './setup.js';
