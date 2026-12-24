/**
 * An in-memory stand-in for Resend's HTTP API, for tests of code that uses
 * this adapter. It models what the adapter calls; it is not Resend.
 */
export * from './fakeResend.js';
export { resendEvent, signedWebhook } from './setup.js';
