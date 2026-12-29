import createClient, { type Client } from 'openapi-fetch';
import type { components, paths } from './schema.js';

export type { components, paths };
export { bookingKey, isOver, RequestId } from './requests.js';
export type Schemas = components['schemas'];
export type ApiClient = Client<paths>;

export interface ClientOptions {
  /** Server origin, e.g. https://gym.example. Leave empty to call the current origin (web app behind its proxy). */
  baseUrl?: string;
  /** Returns the bearer token for mobile and API clients. Web clients rely on the session cookie instead. */
  getToken?: () => string | null | undefined | Promise<string | null | undefined>;
  /** At this gym, the child whom the signed-in guardian acts for; nothing when they act for themselves. */
  actingFor?: (orgId: string) => string | undefined;
  fetch?: typeof globalThis.fetch;
}

/** Typed client generated from the server's OpenAPI document. */
export function createApiClient(options: ClientOptions = {}): ApiClient {
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? '',
    credentials: 'include',
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  if (options.actingFor) {
    const actingFor = options.actingFor;
    client.use({
      // First, so that it is read as the call is made: whoever is chosen while the request waits is not meant.
      onRequest({ request, schemaPath, params }) {
        if (!schemaPath.startsWith('/v1/my/orgs/{orgId}/') || request.headers.has('x-person-id')) return;
        const personId = actingFor(String(params.path?.['orgId']));
        if (personId) request.headers.set('x-person-id', personId);
        return request;
      },
    });
  }
  if (options.getToken) {
    const getToken = options.getToken;
    client.use({
      async onRequest({ request }) {
        const token = await getToken();
        if (token) request.headers.set('authorization', `Bearer ${token}`);
        return request;
      },
    });
  }
  return client;
}
