import type { Socket } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../test/databases.js';
import { createDatabase, type Database } from './client.js';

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
