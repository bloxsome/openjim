import type { ProviderAccountRef, RawWebhookRequest } from '@openjim/provider-kit';
import type { SquareCredentials, SquareOptions } from '../account.js';
import { SquareCommerceProvider } from '../commerce.js';
import { SquarePaymentProvider } from '../provider.js';
import { signatureOf } from '../webhook.js';
import { FakeSquare, LIVE } from './fakeSquare.js';

export const TOKEN_A = 'EAAA-sandbox-token-of-gym-a';
export const TOKEN_B = 'EAAA-live-token-of-gym-b';

export const CREDENTIALS_A = {
  applicationId: 'sandbox-sq0idb-gym-a',
  accessToken: TOKEN_A,
  locationId: 'LMAIN',
  webhookSignatureKey: 'signature-key-a',
} satisfies SquareCredentials;

export const ORG_A: ProviderAccountRef = { orgId: 'org-a', account: {} };
export const ORG_B: ProviderAccountRef = { orgId: 'org-b', account: {} };

export interface TestWorld {
  fake: FakeSquare;
  provider: SquarePaymentProvider;
  commerce: SquareCommerceProvider;
  /** Mutable, so tests can replace or remove an organization's credentials. */
  credentials: Map<string, SquareCredentials>;
}

/** Gym A on Square's sandbox in dollars, gym B on a live account in euros. */
export function createWorld(options: Partial<SquareOptions> = {}): TestWorld {
  const fake = new FakeSquare();
  fake.addAccount(TOKEN_A);
  fake.addAccount(TOKEN_B, [{ id: 'LEURO', currency: 'EUR' }], LIVE);
  const credentials = new Map<string, SquareCredentials>([
    ['org-a', { ...CREDENTIALS_A, currency: 'USD' }],
    ['org-b', { applicationId: 'sq0idp-gym-b', accessToken: TOKEN_B, locationId: 'LEURO', webhookSignatureKey: 'signature-key-b', currency: 'EUR' }],
  ]);
  const settings: SquareOptions = {
    credentials: async (orgId) => credentials.get(orgId),
    fetch: fake.fetch,
    maxNetworkRetries: 0,
    retryDelayMs: 0,
    ...options,
  };
  return { fake, provider: new SquarePaymentProvider(settings), commerce: new SquareCommerceProvider(settings), credentials };
}

let eventCounter = 0;

/** An event as Square posts it, around the object it is about. */
export function squareEvent(type: string, object: Record<string, unknown>): Record<string, unknown> {
  eventCounter += 1;
  const kind = type.split('.')[0]!;
  return {
    merchant_id: 'MERCHANT_FAKE',
    type,
    event_id: `event-fake-${eventCounter}`,
    created_at: new Date().toISOString(),
    data: { type: kind, id: object.id, object: { [kind]: object } },
  };
}

export const WEBHOOK_URL = 'https://api.gym.example/v1/webhooks/payments/square/org-a';

/** Sign a payload the way Square does. */
export function signedWebhook(payload: Record<string, unknown> | string, options: { key?: string; orgId?: string; url?: string } = {}): RawWebhookRequest & { url: string } {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const url = options.url ?? WEBHOOK_URL;
  return {
    orgId: options.orgId ?? 'org-a',
    url,
    headers: { 'x-square-hmacsha256-signature': signatureOf(url, body, options.key ?? CREDENTIALS_A.webhookSignatureKey) },
    rawBody: Buffer.from(body),
  };
}
