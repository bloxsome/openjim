import { createHash } from 'node:crypto';
import { ProviderAccessError, WebhookVerificationError, type CredentialField, type RawWebhookRequest } from '@openjim/provider-kit';
import { LIVE_URL, SANDBOX_URL, SquareApiError, SquareClient, type SquareLocation } from './client.js';
import { verifySignature, type SquareEvent } from './webhook.js';

export interface SquareCredentials {
  /** Says as well whether the account is Square's sandbox or the real thing. */
  applicationId: string;
  accessToken: string;
  /** Every payment belongs to one of the seller's locations, and is in that location's currency. */
  locationId: string;
  webhookSignatureKey: string;
  /** What the location takes payments in, as verifyCredentials found it. */
  currency?: string;
}

export interface SquareOptions {
  /**
   * Looks up the Square credentials an organization entered. Called on every
   * operation, so a replaced token takes effect on the next call. Return
   * undefined when the organization has not connected Square.
   */
  credentials: (orgId: string) => Promise<SquareCredentials | undefined>;
  /** Replaces the HTTP transport, for tests. */
  fetch?: typeof fetch;
  /** How long to wait for a complete answer. Default 30 seconds. */
  timeoutMs?: number;
  /** Automatic retries of lost connections, rate limits and 5xx answers. Default 2. */
  maxNetworkRetries?: number;
  /** Pause before the first retry; it doubles each time. Default 300 ms. */
  retryDelayMs?: number;
}

export const NOT_CONNECTED_MESSAGE = 'Square is not connected for this organization';

const CREDENTIAL_FIELDS: readonly CredentialField[] = [
  {
    key: 'applicationId',
    label: 'Application ID',
    help: 'On the Credentials page of your application in the Square Developer Console. Starts with sq0idp-, or sandbox-sq0idb- for the sandbox.',
    secret: false,
  },
  {
    key: 'accessToken',
    label: 'Access token',
    help: 'On the same page. Take it from the same tab, Production or Sandbox, as the application ID.',
    secret: true,
  },
  {
    key: 'locationId',
    label: 'Location ID',
    help: 'On the Locations page of your application. Payments are taken at this location and in its currency.',
    secret: false,
  },
  {
    key: 'webhookSignatureKey',
    label: 'Webhook signature key',
    help: 'Shown on the webhook subscription after you add the webhook address.',
    secret: true,
  },
];

const LIVE_APPLICATION = /^sq0idp-/;
const SANDBOX_APPLICATION = /^sandbox-sq0idb-/;

/** Printable ASCII only. Anything else makes fetch throw an error that quotes the Authorization header. */
const TOKEN_PATTERN = /^[\x21-\x7e]+$/;

/** From this age on, a repeated request first looks for what the earlier one made. */
export const TRUST_KEY_MS = 12 * 3_600_000;

/** Fits Square's limit whatever goes in: 43 characters. */
export const hashKey = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url');

export const isSandbox = (applicationId: string) => SANDBOX_APPLICATION.test(applicationId);

/**
 * The Square account each gym connects: its keys, its API and its webhooks.
 * Cards and the register use the same one, so a gym enters its keys once and
 * registers one webhook address.
 */
export abstract class SquareAccounts {
  readonly id = 'square';
  readonly displayName = 'Square';
  readonly credentialFields = CREDENTIAL_FIELDS;

  constructor(protected readonly options: SquareOptions) {}

  async verifyCredentials(credentials: Record<string, string>, gym?: { currency: string }): Promise<Record<string, string>> {
    const { applicationId = '', accessToken = '', locationId = '' } = credentials;
    if (!LIVE_APPLICATION.test(applicationId) && !isSandbox(applicationId)) {
      throw new Error('The application ID must start with sq0idp-, or with sandbox-sq0idb- for the sandbox.');
    }
    if (LIVE_APPLICATION.test(accessToken) || isSandbox(accessToken)) {
      throw new Error('That is an application ID, not an access token. Both are on the Credentials page of your application.');
    }
    if (!TOKEN_PATTERN.test(accessToken)) throw new Error('The access token must not contain spaces. Copy it again in full.');

    const tab = isSandbox(applicationId) ? 'Sandbox' : 'Production';
    let locations: SquareLocation[];
    try {
      ({ locations = [] } = await this.clientOf({ applicationId, accessToken }).request<{ locations?: SquareLocation[] }>('GET', '/v2/locations'));
    } catch (err) {
      if (err instanceof SquareApiError && err.status === 401) {
        throw new Error(`Square did not accept this access token. Copy it in full from the ${tab} tab, the one the application ID is from.`);
      }
      if (err instanceof SquareApiError && err.status === 403) {
        throw new Error('Square accepted the access token, but it is not allowed to read locations. Use the access token on the Credentials page.');
      }
      throw new Error('Could not check these details with Square right now. Try again in a moment.');
    }

    const location = locations.find((l) => l.id === locationId);
    if (!location) {
      const others = locations.filter((l) => l.status === 'ACTIVE').map((l) => `${l.name ?? 'Unnamed'} (${l.id})`);
      throw new Error(`This Square account has no location with that ID.${others.length ? ` It has: ${others.join(', ')}.` : ''}`);
    }
    if (location.status !== 'ACTIVE') throw new Error('This Square location is not active.');
    if (!location.capabilities?.includes('CREDIT_CARD_PROCESSING')) {
      throw new Error('This Square location cannot take card payments yet. Finish activating it in Square first.');
    }
    if (!location.currency) throw new Error('Square did not say which currency this location uses. Try again in a moment.');
    if (gym && gym.currency !== location.currency) {
      throw new Error(`This Square location takes payments in ${location.currency}, but your gym’s prices are in ${gym.currency}. Square cannot charge another currency.`);
    }
    return { currency: location.currency };
  }

  /** The event in a webhook, once its signature is found to be Square's. */
  protected async genuineEvent(request: RawWebhookRequest): Promise<SquareEvent> {
    if (!request.orgId) throw new WebhookVerificationError('Square webhooks must arrive on an organization-specific address');
    const credentials = await this.options.credentials(request.orgId);
    if (!credentials) throw new WebhookVerificationError(NOT_CONNECTED_MESSAGE);
    verifySignature(request, credentials.webhookSignatureKey);
    try {
      return (JSON.parse(request.rawBody.toString('utf8')) as SquareEvent | null) ?? {};
    } catch {
      throw new WebhookVerificationError('The webhook body is not a Square event');
    }
  }

  protected async connect({ orgId }: { orgId: string }): Promise<{ client: SquareClient; credentials: SquareCredentials }> {
    const credentials = await this.options.credentials(orgId);
    if (!credentials) throw new ProviderAccessError(NOT_CONNECTED_MESSAGE);
    return { client: this.clientOf(credentials), credentials };
  }

  private clientOf({ applicationId, accessToken }: Pick<SquareCredentials, 'applicationId' | 'accessToken'>): SquareClient {
    return new SquareClient({
      baseUrl: isSandbox(applicationId) ? SANDBOX_URL : LIVE_URL,
      accessToken,
      fetch: this.options.fetch ?? fetch,
      timeoutMs: this.options.timeoutMs ?? 30_000,
      maxNetworkRetries: this.options.maxNetworkRetries ?? 2,
      retryDelayMs: this.options.retryDelayMs ?? 300,
    });
  }
}
