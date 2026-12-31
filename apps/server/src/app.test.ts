import type { DomainEvent } from '@openjim/contracts';
import { FakePaymentProvider, PaymentProviderRegistry } from '@openjim/provider-kit';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase, type Database } from './db/client.js';
import { locations, orgMembers, outboxEvents, roles, sessions } from './db/schema.js';
import { createTestDatabase, type TestDatabase } from './test/databases.js';
import { addStaff, ORIGIN, registerOwner, unique } from './test/harness.js';
import { startWorker } from './worker.js';

let app: FastifyInstance;
let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await createTestDatabase();
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.url, WEB_ORIGINS: ORIGIN, AUTH_RATE_LIMIT_PER_MINUTE: '10000' });
  db = createDatabase(database.url);
  app = await buildApp({ config, db, payments: new PaymentProviderRegistry().register(new FakePaymentProvider()) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await db.close();
  await database.drop();
});

const register = (orgName?: string) => registerOwner({ app }, orgName);

describe('auth', () => {
  it('registers an owner with every permission and default roles', async () => {
    const owner = await register();
    const me = await app.inject({ url: '/v1/me', headers: owner.headers });
    expect(me.statusCode).toBe(200);
    const [membership] = me.json().memberships;
    expect(membership.role.isOwner).toBe(true);
    expect(membership.permissions).toContain('role.manage');
    const roles = (await app.inject({ url: `/v1/orgs/${owner.orgId}/roles`, headers: owner.headers })).json();
    expect(roles.map((r: { name: string }) => r.name).sort()).toEqual(['Admin', 'Coach', 'Front desk', 'Owner']);
  });

  it('rejects a duplicate email, a wrong password and a missing session', async () => {
    const owner = await register();
    const dup = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { email: owner.email.toUpperCase(), password: 'correct horse battery', name: 'X', orgName: 'Y' },
    });
    expect(dup.statusCode).toBe(409);
    const bad = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: owner.email, password: 'wrong password!' } });
    expect(bad.statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/me' })).statusCode).toBe(401);
  });

  it('lets only the first gym register on a server that is not open', async () => {
    const own = await createTestDatabase();
    const ownDb = createDatabase(own.url);
    const start = (REGISTRATION: string) => buildApp({ config: loadConfig({ NODE_ENV: 'test', DATABASE_URL: own.url, REGISTRATION }), db: ownDb, payments: new PaymentProviderRegistry() });
    const [closed, open] = [await start('first-gym'), await start('open')];
    const isOpen = async (server: FastifyInstance) => (await server.inject({ url: '/v1/auth/registration' })).json().open;
    const signUp = (server: FastifyInstance) =>
      server.inject({ method: 'POST', url: '/v1/auth/register', payload: { email: `first-${unique()}@example.com`, password: 'correct horse battery', name: 'Olive', orgName: 'Iron Works' } });
    try {
      expect(await isOpen(closed)).toBe(true);
      const together = await Promise.all([signUp(closed), signUp(closed), signUp(closed)]);
      expect(together.map((r) => r.statusCode).sort()).toEqual([201, 403, 403]);
      expect((await ownDb.pool.query('select (select count(*)::int from orgs) as orgs, (select count(*)::int from users) as users')).rows).toEqual([{ orgs: 1, users: 1 }]);

      expect(await isOpen(closed)).toBe(false);
      const refused = await signUp(closed);
      expect([refused.statusCode, refused.json().error.message]).toEqual([403, 'This server is not open for new gyms']);
      expect(await isOpen(open)).toBe(true);
      expect((await signUp(open)).statusCode).toBe(201);
    } finally {
      await Promise.all([closed.close(), open.close()]);
      await ownDb.close();
      await own.drop();
    }
  });

  it('validates input', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email: 'nope', password: 'short', name: '', orgName: '' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
  });

  it('accepts the session cookie, but blocks cookie writes from other origins', async () => {
    const owner = await register();
    const cookies = { oj_session: owner.cookie.value };
    expect(owner.cookie.httpOnly).toBe(true);
    expect((await app.inject({ url: '/v1/me', cookies })).statusCode).toBe(200);

    const url = `/v1/orgs/${owner.orgId}/locations`;
    const payload = { name: 'Downtown', timezone: 'America/Chicago' };
    expect((await app.inject({ method: 'POST', url, cookies, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url, cookies, payload, headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url, cookies, payload, headers: { origin: ORIGIN } })).statusCode).toBe(201);
  });

  it('rate-limits sign-in attempts', async () => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.url, AUTH_RATE_LIMIT_PER_MINUTE: '2' });
    const limited = await buildApp({ config, db, payments: new PaymentProviderRegistry() });
    const attempt = () => limited.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'nobody@example.com', password: 'wrong password!' } });
    try {
      expect((await attempt()).statusCode).toBe(401);
      expect((await attempt()).statusCode).toBe(401);
      const third = await attempt();
      expect(third.statusCode).toBe(429);
      expect(third.json().error.code).toBe('rate_limited');
    } finally {
      await limited.close();
    }
  });

  describe('from many addresses', () => {
    const someone = (i: number) => `someone-${i}@example.com`;
    const nobody = (i: number) => (i % 2 ? 'nobody@example.com' : 'Nobody@example.com');
    // Each attempt that gets through is one password hashed, which is slow on purpose.
    it.each<[string, Record<string, string>, (i: number) => string, (i: number) => string, number]>([
      ['counts none of them without a proxy: the caller made them up', {}, (i) => `10.0.0.${i}`, someone, 2],
      ['counts the one its own proxy saw, not one the caller made up', { TRUST_PROXY: '1' }, (i) => `10.0.0.${i}, 203.0.113.7`, someone, 2],
      ['lets each have its own attempts', { TRUST_PROXY: '1' }, (i) => `203.0.113.${i}`, someone, 12],
      ['runs out of guesses at one account all the same', { TRUST_PROXY: '1' }, (i) => `203.0.113.${i}`, nobody, 10],
    ])('%s', async (_, env, address, email, allowed) => {
      const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.url, AUTH_RATE_LIMIT_PER_MINUTE: '2', ...env });
      const limited = await buildApp({ config, db, payments: new PaymentProviderRegistry() });
      try {
        const codes = [];
        for (let i = 0; i < 12; i++) {
          const payload = { email: email(i), password: 'wrong password!' };
          codes.push((await limited.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'x-forwarded-for': address(i) }, payload })).statusCode);
        }
        expect(codes.filter((c) => c === 401)).toHaveLength(allowed);
      } finally {
        await limited.close();
      }
    });
  });

  it('counts guesses at one account together, whichever form they are typed into', async () => {
    const owner = await register();
    const member = await register('Elsewhere');
    const slug = (await app.inject({ url: `/v1/orgs/${owner.orgId}`, headers: owner.headers })).json().slug;
    const roleId = (await app.inject({ url: `/v1/orgs/${owner.orgId}/roles`, headers: owner.headers })).json().find((r: { name: string }) => r.name === 'Coach').id;
    const invited = await app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/invites`, headers: owner.headers, payload: { email: member.email, name: 'M', roleId } });
    const token = new URL(invited.json().url).searchParams.get('token');
    const limited = await buildApp({ config: loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.url, AUTH_RATE_LIMIT_PER_MINUTE: '1', TRUST_PROXY: '1' }), db, payments: new PaymentProviderRegistry() });
    const password = 'wrong password!';
    const forms = [
      { url: '/v1/auth/login', payload: { email: member.email, password } },
      { url: `/v1/public/orgs/${slug}/join`, payload: { email: member.email.toUpperCase(), password, firstName: 'M', lastName: 'M' } },
      { url: '/v1/public/invites/accept', payload: { token, password } },
    ];
    try {
      const codes = [];
      for (let i = 0; i < 9; i++) codes.push((await limited.inject({ method: 'POST', ...forms[i % 3]!, headers: { 'x-forwarded-for': `203.0.113.${i}` } })).statusCode);
      expect(codes).toEqual([401, 401, 401, 401, 401, 429, 429, 429, 429]);
    } finally {
      await limited.close();
    }
  });

  it('ends the session on logout', async () => {
    const owner = await register();
    expect((await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: owner.headers })).statusCode).toBe(204);
    expect((await app.inject({ url: '/v1/me', headers: owner.headers })).statusCode).toBe(401);
  });
});

describe('who may go on', () => {
  const answer = async (request: InjectOptions) => {
    const res = await app.inject(request);
    return [res.statusCode, res.json().error?.message];
  };

  it('is judged in one order: where a write comes from, then the session, the gym, the permission', async () => {
    const [here, elsewhere] = [await register(), await register()];
    const payload = { name: 'Downtown', timezone: 'UTC' };
    const write = (orgId: string, token: string, origin = ORIGIN) =>
      answer({ method: 'POST', url: `/v1/orgs/${orgId}/locations`, cookies: { oj_session: token }, payload, headers: { origin } });
    expect(await write(elsewhere.orgId, 'no such session', 'https://evil.example')).toEqual([403, 'Cross-site request blocked']);
    expect(await write(elsewhere.orgId, 'no such session')).toEqual([401, 'Sign in required']);
    expect(await write(elsewhere.orgId, here.cookie.value)).toEqual([404, 'Organization not found']);
    expect(await write(here.orgId, here.cookie.value)).toEqual([201, undefined]);
    await db.system.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, here.userId));
    for (const orgId of [here.orgId, elsewhere.orgId]) expect(await write(orgId, here.cookie.value)).toEqual([401, 'Sign in required']);
  });

  it('is asked anew for every request', async () => {
    const owner = await register();
    const admin = await addStaff({ app }, owner, 'Admin');
    const read = () => answer({ url: `/v1/orgs/${owner.orgId}/people`, headers: admin.headers });
    expect(await read()).toEqual([200, undefined]);
    await db.system.update(roles).set({ permissions: [] }).where(and(eq(roles.orgId, owner.orgId), eq(roles.name, 'Admin')));
    expect(await read()).toEqual([403, 'You do not have permission to do this']);
    await db.system.delete(orgMembers).where(eq(orgMembers.userId, admin.userId));
    expect(await read()).toEqual([404, 'Organization not found']);
  });
});

describe('tenancy', () => {
  it('hides one organization from another at the API', async () => {
    const a = await register('Gym A');
    const b = await register('Gym B');
    const created = await app.inject({
      method: 'POST',
      url: `/v1/orgs/${a.orgId}/locations`,
      headers: a.headers,
      payload: { name: 'A Main', timezone: 'Europe/London' },
    });
    expect(created.statusCode).toBe(201);

    expect((await app.inject({ url: `/v1/orgs/${a.orgId}/locations`, headers: b.headers })).statusCode).toBe(404);
    expect((await app.inject({ url: `/v1/orgs/${b.orgId}/locations`, headers: b.headers })).json()).toEqual([]);
    const patch = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${b.orgId}/locations/${created.json().id}`,
      headers: b.headers,
      payload: { name: 'Stolen' },
    });
    expect(patch.statusCode).toBe(404);
  });

  it('enforces isolation in the database even when a query has no org filter', async () => {
    const a = await register('Gym A');
    const b = await register('Gym B');
    await db.withOrg(a.orgId, (tx) => tx.insert(locations).values({ orgId: a.orgId, name: 'A only', timezone: 'UTC' }));

    const seenByB = await db.withOrg(b.orgId, (tx) => tx.select().from(locations));
    expect(seenByB).toEqual([]);
    const seenByA = await db.withOrg(a.orgId, (tx) => tx.select().from(locations));
    expect(seenByA.map((l) => l.name)).toEqual(['A only']);

    // Writing a row for another organization is refused by the row-level security check.
    await expect(db.withOrg(b.orgId, (tx) => tx.insert(locations).values({ orgId: a.orgId, name: 'planted', timezone: 'UTC' }))).rejects.toThrow();
    // Tenant transactions cannot read sessions or password hashes at all.
    await expect(db.withOrg(a.orgId, (tx) => tx.execute('select * from sessions'))).rejects.toThrow();
    await expect(db.withOrg(a.orgId, (tx) => tx.execute('select password_hash from users'))).rejects.toThrow();
    // ...and only see users who belong to them.
    const users = await db.withOrg(a.orgId, (tx) => tx.execute('select id from users'));
    expect(users.rows.map((r) => r.id)).toEqual([a.userId]);
  });

  it('rejects an unknown time zone', async () => {
    const a = await register();
    const res = await app.inject({
      method: 'POST',
      url: `/v1/orgs/${a.orgId}/locations`,
      headers: a.headers,
      payload: { name: 'Nowhere', timezone: 'Mars/Olympus' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('roles and permissions', () => {
  it('lets a coach read but not manage', async () => {
    const owner = await register();
    const coach = await addStaff({ app }, owner, 'Coach');
    const url = `/v1/orgs/${owner.orgId}`;
    expect((await app.inject({ url: `${url}/locations`, headers: coach.headers })).statusCode).toBe(200);
    expect((await app.inject({ url: `${url}/members`, headers: coach.headers })).statusCode).toBe(200);
    const res = await app.inject({ method: 'POST', url: `${url}/locations`, headers: coach.headers, payload: { name: 'X', timezone: 'UTC' } });
    expect(res.statusCode).toBe(403);
    expect((await app.inject({ url: `${url}/payment-providers`, headers: coach.headers })).statusCode).toBe(403);
  });

  it('supports custom roles and stops people granting what they do not hold', async () => {
    const owner = await register();
    const url = `/v1/orgs/${owner.orgId}/roles`;
    const custom = await app.inject({ method: 'POST', url, headers: owner.headers, payload: { name: 'Manager', permissions: ['location.manage', 'member.read'] } });
    expect(custom.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url, headers: owner.headers, payload: { name: 'Manager', permissions: [] } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url, headers: owner.headers, payload: { name: 'Bogus', permissions: ['root.everything'] } })).statusCode).toBe(400);

    // Admin holds role.manage but not payments.configure, so cannot mint a role that has it...
    const admin = await addStaff({ app }, owner, 'Admin');
    const roles = (await app.inject({ url, headers: owner.headers })).json();
    const escalate = await app.inject({ method: 'POST', url, headers: admin.headers, payload: { name: 'Sneaky', permissions: ['payments.configure'] } });
    expect(escalate.statusCode).toBe(403);
    // ...nor promote anyone to owner, nor edit the owner role.
    const ownerRole = roles.find((r: { isOwner: boolean }) => r.isOwner);
    const promote = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${owner.orgId}/members/${admin.userId}`,
      headers: admin.headers,
      payload: { roleId: ownerRole.id },
    });
    expect(promote.statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: `${url}/${ownerRole.id}`, headers: owner.headers, payload: { name: 'King' } })).statusCode).toBe(403);

    // A role in use cannot be deleted; an unused one can.
    const adminRole = roles.find((r: { name: string }) => r.name === 'Admin');
    expect((await app.inject({ method: 'DELETE', url: `${url}/${adminRole.id}`, headers: owner.headers })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `${url}/${custom.json().id}`, headers: owner.headers })).statusCode).toBe(204);
  });

  it('keeps at least one owner', async () => {
    const owner = await register();
    const roles = (await app.inject({ url: `/v1/orgs/${owner.orgId}/roles`, headers: owner.headers })).json();
    const coach = roles.find((r: { name: string }) => r.name === 'Coach');
    const res = await app.inject({
      method: 'PATCH',
      url: `/v1/orgs/${owner.orgId}/members/${owner.userId}`,
      headers: owner.headers,
      payload: { roleId: coach.id },
    });
    expect(res.statusCode).toBe(409);
  });

  it('lists installed payment providers with capabilities', async () => {
    const owner = await register();
    const res = await app.inject({ url: `/v1/orgs/${owner.orgId}/payment-providers`, headers: owner.headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()[0]).toMatchObject({ id: 'fake', capabilities: { offSessionCharges: true } });
  });
});

describe('events', () => {
  it('writes events with the state change and delivers them to subscribers', async () => {
    const owner = await register('Event Gym');
    await app.inject({
      method: 'POST',
      url: `/v1/orgs/${owner.orgId}/locations`,
      headers: owner.headers,
      payload: { name: 'HQ', timezone: 'Australia/Sydney' },
    });
    const pending = await db.system.select().from(outboxEvents).where(eq(outboxEvents.orgId, owner.orgId));
    expect(pending.map((e) => e.type).sort()).toEqual(['location.created', 'org.created']);

    const received: DomainEvent[] = [];
    const worker = await startWorker({
      databaseUrl: database.url,
      db,
      relayIntervalMs: 0,
      log: { info() {}, error() {} },
      subscribers: [
        { name: `test-${unique()}`, events: ['location.created'], handle: async (e) => void (e.orgId === owner.orgId && received.push(e)) },
      ],
    });
    try {
      while ((await worker.relayNow()) > 0);
      await expect.poll(() => received.length, { timeout: 15_000 }).toBe(1);
      expect(received[0]).toMatchObject({ type: 'location.created', payload: { name: 'HQ', timezone: 'Australia/Sydney' } });
      const after = await db.system.select().from(outboxEvents).where(eq(outboxEvents.orgId, owner.orgId));
      expect(after.every((e) => e.dispatchedAt !== null)).toBe(true);
    } finally {
      await worker.stop();
    }
  }, 30_000);

  it('does not record an event when the change rolls back', async () => {
    const owner = await register();
    const before = await db.system.select().from(outboxEvents).where(eq(outboxEvents.orgId, owner.orgId));
    const url = `/v1/orgs/${owner.orgId}/roles`;
    await app.inject({ method: 'POST', url, headers: owner.headers, payload: { name: 'Dup', permissions: [] } });
    const second = await app.inject({ method: 'POST', url, headers: owner.headers, payload: { name: 'Dup', permissions: [] } });
    expect(second.statusCode).toBe(409);
    const after = await db.system.select().from(outboxEvents).where(eq(outboxEvents.orgId, owner.orgId));
    expect(after.length - before.length).toBe(1);
  });
});

describe('failures', () => {
  it('tells callers what they did wrong, and nothing about what we did wrong', async () => {
    const owner = await register();
    const malformed = await app.inject({
      method: 'POST',
      url: `/v1/orgs/${owner.orgId}/locations`,
      headers: { ...owner.headers, 'content-type': 'application/json' },
      payload: '{"name":',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('bad_request');

    const withOrg = db.withOrg;
    db.withOrg = () => Promise.reject(new Error('relation "secret_table" does not exist'));
    try {
      const broken = await app.inject({ url: `/v1/orgs/${owner.orgId}/locations`, headers: owner.headers });
      expect(broken.statusCode).toBe(500);
      expect(broken.json()).toEqual({ error: { code: 'internal_error', message: 'Something went wrong' } });
    } finally {
      db.withOrg = withOrg;
    }
  });

  it('lets no browser guess the type of an answer, whatever the answer is', async () => {
    const statuses = [];
    for (const url of ['/health', '/v1/openapi.json', '/v1/source', '/v1/me', '/v1/nothing-here', '/nothing-here', '/v1/%zz']) {
      const res = await app.inject({ url });
      statuses.push(res.statusCode);
      expect(res.headers['x-content-type-options'], url).toBe('nosniff');
    }
    expect(statuses).toEqual([200, 200, 302, 401, 404, 404, 400]);
  });

  it('leads to the source code of the version that is running', async () => {
    const own = 'https://git.example.com/our-gym/openjim';
    const changed = await buildApp({ config: loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.url, SOURCE_URL: own }), db, payments: new PaymentProviderRegistry() });
    for (const [server, url] of [[app, 'https://github.com/bloxsome/openjim'], [changed, own]] as const) {
      const res = await server.inject({ url: '/v1/source' });
      expect([res.statusCode, res.headers.location]).toEqual([302, url]);
    }
    await changed.close();
    expect(() => loadConfig({ DATABASE_URL: database.url, SOURCE_URL: 'javascript:alert(1)' })).toThrow('SOURCE_URL');
  });

  it('reports itself unhealthy without its database', async () => {
    expect((await app.inject({ url: '/health' })).json()).toEqual({ status: 'ok' });
    const gone = createDatabase(database.url);
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.url });
    const cutOff = await buildApp({ config, db: gone, payments: new PaymentProviderRegistry() });
    await gone.close();
    const res = await cutOff.inject({ url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'database_unavailable' });
    await cutOff.close();
  });
});

describe('api contract', () => {
  it('publishes an OpenAPI document covering the routes', async () => {
    const doc = (await app.inject({ url: '/v1/openapi.json' })).json();
    expect(doc.openapi).toMatch(/^3\./);
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(['/v1/auth/register', '/v1/me', '/v1/orgs/{orgId}/locations', '/v1/orgs/{orgId}/roles/{roleId}']),
    );
  });

  it('names each schema of the contracts once, and what is taken apart from what is given only where these differ', async () => {
    const doc = (await app.inject({ url: '/v1/openapi.json' })).json();
    const { schemas } = doc.components;
    const text = JSON.stringify(doc);
    const names = [...new Set([...text.matchAll(/"\$ref":"#\/components\/schemas\/(\w+)"/g)].map((m) => m[1]!))];
    expect(names.sort()).toEqual(Object.keys(schemas).sort());
    // Whatever stands beside a $ref is ignored.
    expect(text).not.toMatch(/"\$ref":"[^"]+",|,"\$ref":/);
    expect(doc.paths['/v1/auth/login'].post.responses[401]).toEqual({ $ref: '#/components/responses/Refusal' });
    expect(schemas.RegisterBody.required).not.toContain('defaultCurrency');
    expect(schemas).not.toHaveProperty('RegisterBodyInput');
    for (const name of names.filter((n) => n.endsWith('Input'))) expect(schemas[name], name).not.toEqual(schemas[name.slice(0, -5)]);
    // `nullable` counts only beside a type.
    const loose: unknown[] = [];
    JSON.parse(text, (_key, value) => {
      if (value?.nullable === true && !value.type) loose.push(value);
      return value;
    });
    expect(loose).toEqual([]);
  });
});
