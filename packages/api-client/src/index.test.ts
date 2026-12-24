import { expect, it } from 'vitest';
import { createApiClient } from './index.js';

function recorder() {
  const requests: Request[] = [];
  const fetch = async (request: RequestInfo | URL) => {
    requests.push(request as Request);
    return Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 });
  };
  return { requests, fetch: fetch as typeof globalThis.fetch };
}

it('sends the current token with each request, and none once it is gone', async () => {
  const { requests, fetch } = recorder();
  let token: string | null = 'first';
  const api = createApiClient({ baseUrl: 'https://gym.example', fetch, getToken: async () => token });
  await api.GET('/v1/me');
  token = 'second';
  await api.GET('/v1/me');
  token = null;
  await api.GET('/v1/me');
  expect(requests.map((r) => r.headers.get('authorization'))).toEqual(['Bearer first', 'Bearer second', null]);
  expect(requests[0]!.url).toBe('https://gym.example/v1/me');
});

it('leaves it to the session cookie without one, and hands errors back instead of throwing', async () => {
  const { requests, fetch } = recorder();
  const { data, error, response } = await createApiClient({ baseUrl: 'https://gym.example', fetch }).GET('/v1/me');
  expect(requests[0]!.credentials).toBe('include');
  expect(requests[0]!.headers.has('authorization')).toBe(false);
  expect({ data, error, status: response.status }).toMatchObject({ data: undefined, error: { error: { code: 'not_found' } }, status: 404 });
});

it('names whom a guardian acts for on their own routes at that gym only, as chosen when the call was made', async () => {
  const { requests, fetch } = recorder();
  let chosen: string | undefined = 'kim';
  const api = createApiClient({
    baseUrl: 'https://gym.example',
    fetch,
    getToken: () => new Promise((resolve) => setTimeout(resolve, 5, 'token')),
    actingFor: (orgId) => (orgId === 'gym' ? chosen : undefined),
  });
  const mine = (orgId: string, header?: { 'x-person-id': string }) =>
    api.GET('/v1/my/orgs/{orgId}/reservations', { params: { path: { orgId }, ...(header ? { header } : {}) } });
  const calls = [mine('gym'), mine('gym', { 'x-person-id': 'max' }), mine('other'), api.GET('/v1/orgs/{orgId}/plans', { params: { path: { orgId: 'gym' } } })];
  chosen = undefined;
  await Promise.all(calls);
  await mine('gym');
  expect(requests.map((r) => r.headers.get('x-person-id'))).toEqual(['kim', 'max', null, null, null]);
});
