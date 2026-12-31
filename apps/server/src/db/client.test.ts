import type { Socket } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../test/databases.js';
import { createDatabase, type Database, type Db } from './client.js';
import { orgs } from './schema.js';

// An 'error' event without a listener is an uncaught exception, which fails the test run.
let scratch: TestDatabase;
let db: Database;
let admin: Database;
const log = { error: vi.fn() };
beforeAll(async () => {
  scratch = await createTestDatabase();
  db = createDatabase(scratch.url, log);
  admin = createDatabase(scratch.url);
});
beforeEach(() => vi.clearAllMocks());
afterAll(async () => {
  await db.close();
  await admin.close();
  await scratch.drop();
});

const terminate = (pid: number) => admin.pool.query('select pg_terminate_backend($1)', [pid]);
const answers = async () => (await db.pool.query('select 1 as one')).rows;
const lost = [expect.objectContaining({ err: expect.any(Error) }), 'database connection lost'];

it('opens a new connection after PostgreSQL closed an idle one', async () => {
  const { rows } = await db.pool.query<{ pid: number }>('select pg_backend_pid() as pid');
  expect(db.pool.idleCount).toBe(1);
  await terminate(rows[0]!.pid);
  await expect.poll(() => db.pool.totalCount).toBe(0);
  expect(log.error.mock.calls).toEqual([lost]);
  expect(await answers()).toEqual([{ one: 1 }]);
});

it('fails the transaction whose connection was lost, and does not hand that connection out again', async () => {
  const work = db.system.transaction(async (tx) => {
    const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    await terminate(rows[0]!.pid);
    // Between two statements, as when the code in the transaction is waiting for something else.
    await expect.poll(() => log.error.mock.calls.length).toBeGreaterThan(0);
    await tx.execute(sql`select 1`);
  });
  await expect(work).rejects.toThrow();
  expect(log.error.mock.calls).toEqual([lost]);
  expect(db.pool.totalCount).toBe(0);
  expect(await answers()).toEqual([{ one: 1 }]);
});

it('does not lose room for a connection that breaks before its transaction begins', async () => {
  await answers();
  db.pool.once('acquire', (client) => void (client as unknown as { connection: { stream: Socket } }).connection.stream.destroy());
  await expect(db.system.transaction(async () => undefined)).rejects.toThrow();
  expect(db.pool.totalCount).toBe(0);
  expect(await answers()).toEqual([{ one: 1 }]);
});

describe('withOrg', () => {
  type Seen = { pid: number; role: string; org: string | null; orgs: string[] };
  const look = async (tx: Pick<Db, 'execute'>): Promise<Seen> =>
    (await tx.execute<Seen>(sql`select pg_backend_pid() as pid, current_user::text as role, nullif(current_setting('app.org_id', true), '') as org, array(select id::text from orgs order by id) as orgs`)).rows[0]!;
  let all: string[];
  beforeAll(async () => {
    const made = await db.system.insert(orgs).values(['a', 'b'].map((slug) => ({ name: slug, slug }))).returning();
    all = made.map((o) => o.id).sort();
  });

  it('confines a transaction to one organization, and leaves nothing of that on the connection however it ends', async () => {
    const owner = await look(db.system);
    expect(owner).toMatchObject({ org: null, orgs: all });
    const confined = (orgId: string) => ({ pid: owner.pid, role: 'openjim_app', org: orgId, orgs: [orgId] });
    const [a, b] = all as [string, string];

    expect(await db.withOrg(a, look)).toEqual(confined(a));
    expect(await look(db.system)).toEqual(owner);

    await expect(db.withOrg(a, async () => { throw new Error('refused'); })).rejects.toThrow('refused');
    expect(await look(db.system)).toEqual(owner);

    await expect(db.withOrg(a, (tx) => tx.execute(sql`select 1 / 0`))).rejects.toThrow();
    expect(await look(db.system)).toEqual(owner);

    // The next gym on the same connection, and a part of its transaction that is taken back.
    expect(
      await db.withOrg(b, async (tx) => {
        await tx.transaction(() => Promise.reject(new Error('part'))).catch(() => undefined);
        return look(tx);
      }),
    ).toEqual(confined(b));
    expect(await db.system.transaction(look)).toEqual(owner);
  });

  it('keeps organizations apart that are served at the same time', async () => {
    const seen = await Promise.all(Array.from({ length: 40 }, (_, i) => db.withOrg(all[i % 2]!, look)));
    for (const [i, s] of seen.entries()) expect(s).toMatchObject({ role: 'openjim_app', org: all[i % 2], orgs: [all[i % 2]] });
    for (const s of await Promise.all(Array.from({ length: 10 }, () => look(db.system)))) expect(s).toMatchObject({ org: null, orgs: all });
  });
});
