import { afterEach, expect, it, vi } from 'vitest';
import { actFor, api, failure, newRequestId } from './api';

afterEach(() => vi.unstubAllGlobals());

it('makes valid, different request ids also without https, where randomUUID is missing', () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  expect(newRequestId()).toMatch(uuid);
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  const ids = Array.from({ length: 50 }, newRequestId);
  for (const id of ids) expect(id).toMatch(uuid);
  expect(new Set(ids).size).toBe(50);
});

it('passes on the server’s words for a failure, and has its own when there are none', () => {
  const refused = new Response(null, { status: 409 });
  expect(failure({ response: refused, error: { error: { code: 'conflict', message: 'This class is full' } } })).toBe('This class is full');
  expect(failure({ response: refused, error: '<html>' }, 'Could not book')).toBe('Could not book');
  expect(failure({ response: new Response(null, { status: 200 }) })).toBeUndefined();
});

it('asks once for what several parts of a page want at the same moment, and again after that', async () => {
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    sent.push(`${request.method} ${new URL(request.url).pathname} ${request.headers.get('x-person-id')}`);
    return Response.json([sent.length]);
  });
  const [baseUrl, orgId] = ['https://gym.example', 'o'];
  const read = async () => (await api.GET('/v1/my/orgs/{orgId}/coaches', { baseUrl, params: { path: { orgId } } })).data;
  const about = '/v1/my/orgs/o/coaches';

  expect(await Promise.all([read(), read()])).toEqual([[1], [1]]);
  // A change that is over by the time they ask again.
  await api.POST('/v1/auth/logout', { baseUrl });
  expect(await read()).toEqual([3]);
  await new Promise((resolve) => setTimeout(resolve));

  const own = read();
  actFor({ orgId, personId: 'child' });
  await Promise.all([own, read()]);
  actFor();
  expect(sent).toEqual([`GET ${about} null`, 'POST /v1/auth/logout null', `GET ${about} null`, `GET ${about} null`, `GET ${about} child`]);
});
