import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { registerOwner, startHarness, unique, type Harness } from '../test/harness.js';
import { serializeError } from './log.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

it('keeps the values of a failed query out of the log', async () => {
  const owner = await registerOwner(h);
  const err = await h.db.system
    .execute(sql`insert into users (email, name, password_hash) values (${owner.email}, 'X', ${'secret-hash'})`)
    .then(() => undefined, (e: unknown) => e);
  // Guards the test itself: the raw error does contain them.
  expect((err as Error).message).toContain('secret-hash');
  const logged = JSON.stringify(serializeError(new AggregateError([err], 'several failed')));
  expect(logged).not.toContain('secret-hash');
  expect(logged).not.toContain(owner.email);
  expect(logged).toContain('insert into users');
  expect(logged).toContain('users_email_key');
});

it('keeps what people search for out of the log', async () => {
  const dev = await startHarness({ sameDatabaseAs: h, env: { NODE_ENV: 'development', LOG_LEVEL: 'silent' } });
  try {
    const serializers = (dev.app.log as unknown as Record<symbol, { req(req: object): object }>)[Symbol.for('pino.serializers')]!;
    const logged = serializers.req({ method: 'GET', url: '/v1/orgs/1/people?q=mia%40example.com&limit=5', headers: {}, socket: {}, ip: '203.0.113.7' });
    expect(logged).toMatchObject({ method: 'GET', url: '/v1/orgs/1/people', remoteAddress: '203.0.113.7' });
    expect(JSON.stringify(logged)).not.toContain('mia');
  } finally {
    await dev.close();
  }
});

it('answers simultaneous sign-ups with the same email clearly', async () => {
  const payload = { email: `twice-${unique()}@example.com`, password: 'long-enough-password', name: 'Twice', orgName: 'Gym', defaultCurrency: 'USD' };
  const codes = await Promise.all([1, 2, 3].map(async () => (await h.app.inject({ method: 'POST', url: '/v1/auth/register', payload })).statusCode));
  expect(codes.sort()).toEqual([201, 409, 409]);
});
