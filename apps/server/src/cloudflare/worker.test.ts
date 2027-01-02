import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../test/databases.js';
import { ORIGIN } from '../test/harness.js';
import { buildForCloudflare, withoutCompiling } from './build.js';

/** The bundle that goes to Cloudflare, in Cloudflare's runtime, against a database that has no tables yet. */
let database: TestDatabase;
let client: pg.Client;
let dir: string;
let server: Miniflare;
const errors: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openjim-'));
  const script = join(dir, 'worker.mjs');
  [database] = await Promise.all([createTestDatabase({ empty: true }), buildForCloudflare(script)]);
  client = new pg.Client({ connectionString: database.url });
  await client.connect();
  server = new Miniflare({
    ...convertV4MiniflareOptions({
      name: 'openjim-server',
      modules: [{ type: 'ESModule', path: 'worker.mjs', contents: await readFile(script, 'utf8') }],
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: { SERVER: { className: 'Server', useSQLite: true } },
      bindings: { NODE_ENV: 'development', DATABASE_URL: database.url, WEB_ORIGINS: ORIGIN, LOG_LEVEL: 'error', AUTH_RATE_LIMIT_PER_MINUTE: '3' },
    }),
    handleStructuredLogs({ level, message }) {
      // 50 is an error in the server's own log.
      if (level === 'error' || message.includes('"level":50')) errors.push(message);
    },
  });
}, 60_000);
afterAll(async () => {
  await server?.dispose();
  await client?.end();
  await database?.drop();
  await rm(dir, { recursive: true, force: true });
});

const call = (path: string, { headers, ...init }: { method?: string; body?: string; headers?: Record<string, string> } = {}) =>
  server.dispatchFetch(`http://api.test${path}`, { ...init, headers: { origin: ORIGIN, ...(init.body ? { 'content-type': 'application/json' } : {}), ...headers } });

describe('the server on Cloudflare', () => {
  it('sets up its database, answers, and does what follows from a request', async () => {
    expect(await (await call('/health')).json()).toEqual({ status: 'ok' });
    const registered = await call('/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'owner@example.com', password: 'correct horse battery', name: 'Olga', orgName: 'Iron Works' }),
    });
    expect(registered.status).toBe(201);
    const cookie = registered.headers.get('set-cookie')!.split(';')[0]!;
    const me = (await (await call('/v1/me', { headers: { cookie } })).json()) as { memberships: Array<{ org: { id: string } }> };
    const orgId = me.memberships[0]!.org.id;
    const added = await call(`/v1/orgs/${orgId}/people`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ firstName: 'Mia', lastName: 'Member' }) });
    expect(added.status).toBe(201);
    const { id } = (await added.json()) as { id: string };
    // Goes through the changed router, with two parts that vary.
    expect(await (await call(`/v1/orgs/${orgId}/people/${id}`, { headers: { cookie } })).json()).toMatchObject({ id, firstName: 'Mia' });
    expect((await call(`/v1/orgs/${orgId}/roles`, { headers: { cookie } })).status).toBe(200);

    const done = async () => (await client.query<{ n: number }>("select count(*)::int as n from pgboss.job where name like 'events.%' and state = 'completed'")).rows[0]!.n;
    await expect.poll(() => done().catch(() => 0), { timeout: 30_000 }).toBeGreaterThan(0);
    expect((await client.query('select 1 from outbox_events where dispatched_at is null')).rowCount).toBe(0);
    expect(errors).toEqual([]);
  }, 60_000);

  it('goes by the address that Cloudflare saw, whatever the caller says', async () => {
    const attempt = async (from: string, claimed: string) =>
      (await call('/v1/auth/login', { method: 'POST', body: JSON.stringify({ email: 'x@example.com', password: 'wrong password!' }), headers: { 'cf-connecting-ip': from, 'x-forwarded-for': claimed } })).status;
    const statuses = [];
    for (const claimed of ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4']) statuses.push(await attempt('203.0.113.7', claimed));
    expect(statuses).toEqual([401, 401, 401, 429]);
    expect(await attempt('203.0.113.8', '1.1.1.1')).toBe(401);
  }, 30_000);

  it('closes connections it no longer needs without taking them for lost', async () => {
    const mine = async () => (await client.query<{ n: number }>('select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()')).rows[0]!.n;
    await Promise.all(Array.from({ length: 8 }, () => call('/health')));
    const most = await mine();
    // They are kept for ten seconds.
    await expect.poll(mine, { timeout: 20_000 }).toBeLessThan(most);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(errors).toEqual([]);
  }, 30_000);

  it('is not built when the router no longer looks as expected', () => {
    expect(() => withoutCompiling('node.js', 'something new')).toThrow('has changed');
  });
});
