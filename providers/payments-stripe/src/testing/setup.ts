import Stripe from 'stripe';
import type { ProviderAccountRef, RawWebhookRequest } from '@openjim/provider-kit';
import type { StripeCredentials } from '../account.js';
import { StripePaymentProvider } from '../provider.js';
import { FakeStripe } from './fakeStripe.js';

export const KEY_A = 'sk_test_orgA_0000000000000000';
export const KEY_B = 'rk_test_orgB_1111111111111111';
export const WEBHOOK_SECRET_A = 'whsec_orgA_secret';
export const WEBHOOK_SECRET_B = 'whsec_orgB_secret';

export const ORG_A: ProviderAccountRef = { orgId: 'org-a', account: {} };
export const ORG_B: ProviderAccountRef = { orgId: 'org-b', account: {} };

export interface TestWorld {
  fake: FakeStripe;
  provider: StripePaymentProvider;
  /** Mutable, so tests can rotate or remove an organization's keys. */
  credentials: Map<string, StripeCredentials>;
  lookups: string[];
}

export function createWorld(options: { maxNetworkRetries?: number } = {}): TestWorld {
  const fake = new FakeStripe();
  fake.addAccount(KEY_A);
  fake.addAccount(KEY_B);
  const credentials = new Map<string, StripeCredentials>([
    ['org-a', { secretKey: KEY_A, webhookSecret: WEBHOOK_SECRET_A }],
    ['org-b', { secretKey: KEY_B, webhookSecret: WEBHOOK_SECRET_B }],
  ]);
  const lookups: string[] = [];
  const provider = new StripePaymentProvider({
    credentials: async (orgId) => {
      lookups.push(orgId);
      return credentials.get(orgId);
    },
    fetch: fake.fetch,
    maxNetworkRetries: options.maxNetworkRetries ?? 0,
  });
  return { fake, provider, credentials, lookups };
}

let eventCounter = 0;

/** A Stripe event envelope around `object`, as Stripe posts it. */
export function stripeEvent(type: string, object: Record<string, unknown>): Record<string, unknown> {
  eventCounter += 1;
  return {
    id: `evt_fake_${eventCounter}`,
    object: 'event',
    api_version: '2026-12-16.endive',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  };
}

/** Sign a payload the way Stripe does, using the SDK's own test helper. */
export function signedWebhook(
  payload: Record<string, unknown> | string,
  options: { secret?: string; orgId?: string | null; timestamp?: number; headerName?: string } = {},
): RawWebhookRequest {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const header = Stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: options.secret ?? WEBHOOK_SECRET_A,
    ...(options.timestamp === undefined ? {} : { timestamp: options.timestamp }),
  });
  const request: RawWebhookRequest = { headers: { [options.headerName ?? 'stripe-signature']: header }, rawBody: Buffer.from(body) };
  if (options.orgId !== null) request.orgId = options.orgId ?? 'org-a';
  return request;
}
