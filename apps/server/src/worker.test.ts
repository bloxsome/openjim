import type { DomainEvent } from '@openjim/contracts';
import { setTimeout as pause } from 'node:timers/promises';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createDatabase, type Database } from './db/client.js';
import { messages, orgs } from './db/schema.js';
import { emit } from './events/outbox.js';
import type { EventSubscriber } from './events/subscribers.js';
import type { JobDeps } from './jobs/index.js';
import { createTestDatabase, type TestDatabase } from './test/databases.js';
import { unique } from './test/harness.js';
import { startWorker, type Worker, type WorkerOptions } from './worker.js';

// A database of its own: a worker takes every organization's events.
let scratch: TestDatabase;
let db: Database;
let orgId: string;
beforeAll(async () => {
  scratch = await createTestDatabase();
  db = createDatabase(scratch.url);
  const [org] = await db.system.insert(orgs).values({ name: 'Iron Works', slug: 'iron-works' }).returning();
  orgId = org!.id;
});
afterAll(async () => {
  await db.close();
  await scratch.drop();
});

let workers: Worker[];
const log = { info: vi.fn<WorkerOptions['log']['info']>(), error: vi.fn<WorkerOptions['log']['error']>() };
beforeEach(() => {
  workers = [];
  vi.clearAllMocks();
});
afterEach(async () => {
  await Promise.all(workers.map((w) => w.stop()));
});

async function start(options: Partial<WorkerOptions>): Promise<Worker> {
  const worker = await startWorker({ databaseUrl: scratch.url, db, subscribers: [], relayIntervalMs: 0, log, ...options });
  workers.push(worker);
  return worker;
}
const rename = (name: string) => emit(db.system, orgId, 'org.updated', { orgId, name });
const waiting = async () => (await db.pool.query('select 1 from outbox_events where dispatched_at is null')).rowCount;
const collector = (received: string[], handle?: (event: DomainEvent) => void): EventSubscriber => ({
  name: `test-${unique()}`,
  events: ['org.updated'],
  async handle(event) {
    handle?.(event);
    received.push((event.payload as { name: string }).name);
  },
});
const soon = { timeout: 20_000 };

describe('worker', () => {
  it('relays new events by itself, each once although two workers poll', async () => {
    const received: string[] = [];
    const subscriber = collector(received);
    await start({ subscribers: [subscriber], relayIntervalMs: 20 });
    await start({ subscribers: [subscriber], relayIntervalMs: 20 });
    const names = Array.from({ length: 150 }, (_, i) => `Name ${i}`);
    for (const name of names) await rename(name);
    await expect.poll(() => received.length, soon).toBeGreaterThanOrEqual(names.length);
    expect([...received].sort()).toEqual([...names].sort());
    expect(await waiting()).toBe(0);
  }, 30_000);

  it('hands over what it relays at once, and more than one batch of it without waiting', async () => {
    const received: string[] = [];
    const worker = await start({ subscribers: [collector(received)] });
    // By now its queue has been found empty, and is not looked at by itself for seconds.
    await pause(500);
    const names = Array.from({ length: 120 }, (_, i) => `Name ${i}`);
    for (const name of names) await rename(name);
    while ((await worker.relayNow()) > 0);
    await expect.poll(() => received.length, { timeout: 2500 }).toBe(names.length);
  }, 30_000);

  it('puts events into the queue of every subscriber in the order they happened', async () => {
    const subscribers = [collector([]), collector([]), collector([])];
    const worker = await start({ subscribers });
    const names = Array.from({ length: 30 }, (_, i) => `Name ${i}`);
    for (const name of names) await rename(name);
    expect(await worker.relayNow()).toBe(names.length);
    for (const { name } of subscribers) {
      const { rows } = await db.pool.query("select data -> 'payload' ->> 'name' as name from pgboss.job where name = $1 order by created_on", [`events.${name}`]);
      expect(rows.map((r) => r.name)).toEqual(names);
    }
    expect(log.info.mock.calls.filter(([, msg]) => msg === 'domain event')).toHaveLength(names.length);
  }, 30_000);

  it('relays a batch again only once nothing of the failed one is still on its way', async () => {
    const [failing, slow] = [collector([]), collector([])];
    const worker = await start({ subscribers: [failing, slow] });
    for (const name of ['First', 'Second']) await rename(name);
    const send = PgBoss.prototype.send as (queue: string, event: object) => Promise<string | null>;
    const spy = vi.spyOn(PgBoss.prototype, 'send') as unknown as MockInstance<typeof send>;
    spy.mockRejectedValueOnce(new Error('connection lost')).mockImplementationOnce(async function (this: PgBoss, queue, event) {
      await pause(300);
      return send.call(this, queue, event);
    });
    try {
      await expect(worker.relayNow()).rejects.toThrow('connection lost');
      expect(await worker.relayNow()).toBe(2);
    } finally {
      spy.mockRestore();
    }
    await pause(400);
    const { rows } = await db.pool.query("select data -> 'payload' ->> 'name' as name from pgboss.job where name = $1 order by created_on", [`events.${slow.name}`]);
    expect(rows.map((r) => r.name)).toEqual(['First', 'First', 'Second']);
  }, 30_000);

  it('delivers again to a subscriber that failed, without holding up the others', async () => {
    const steady: string[] = [];
    const shaky: string[] = [];
    let attempts = 0;
    const failOnce = () => {
      if (++attempts === 1) throw new Error('not now');
    };
    const worker = await start({ subscribers: [collector(shaky, failOnce), collector(steady)] });
    await rename('Steel Works');
    expect(await worker.relayNow()).toBe(1);
    await expect.poll(() => steady, soon).toEqual(['Steel Works']);
    await expect.poll(() => shaky, soon).toEqual(['Steel Works']);
    expect(attempts).toBe(2);
  }, 30_000);

  it('handles the events around one that keeps failing once, and logs every failure until it gives up', async () => {
    const received: string[] = [];
    const subscriber = collector(received, (event) => {
      if ((event.payload as { name: string }).name === 'Poison') throw new Error('always fails');
    });
    const worker = await start({ subscribers: [subscriber] });
    const names = Array.from({ length: 20 }, (_, i) => `Name ${i}`);
    for (const name of [...names.slice(0, 10), 'Poison', ...names.slice(10)]) await rename(name);
    await worker.relayNow();
    await expect.poll(() => received.length, soon).toBeGreaterThanOrEqual(names.length);
    const failure = (attempt: number) => ({
      err: new Error('always fails'),
      subscriber: subscriber.name,
      eventId: expect.any(String),
      type: 'org.updated',
      orgId,
      attempt,
    });
    await expect.poll(() => log.error.mock.calls, soon).toEqual([[failure(1), 'event not handled, will try again']]);

    // Its last retry, now instead of hours later.
    const queue = `events.${subscriber.name}`;
    const jobs = async (state: string) => (await db.pool.query('select 1 from pgboss.job where name = $1 and state = $2', [queue, state])).rowCount;
    await expect.poll(() => jobs('retry'), soon).toBe(1);
    await db.pool.query("update pgboss.job set retry_limit = 1, start_after = now() where name = $1 and state = 'retry'", [queue]);
    await expect.poll(() => log.error.mock.calls[1], soon).toEqual([failure(2), 'event not handled, giving up']);
    await expect.poll(() => jobs('failed'), soon).toBe(1);
    expect([...received].sort()).toEqual([...names].sort());
  }, 30_000);

  it('tries for over an hour, also in a queue that an earlier version made', async () => {
    const subscriber = collector([], () => {
      throw new Error('not now');
    });
    const queue = `events.${subscriber.name}`;
    await (await start({ subscribers: [subscriber] })).stop();
    workers = [];
    await db.pool.query('update pgboss.queue set retry_limit = 5 where name = $1', [queue]);
    const worker = await start({ subscribers: [subscriber] });
    await rename('Late');
    await worker.relayNow();
    const { rows } = await db.pool.query('select retry_limit, retry_backoff from pgboss.job where name = $1', [queue]);
    expect(rows).toEqual([{ retry_limit: 12, retry_backoff: true }]);
  }, 30_000);

  it('keeps events when they cannot be queued', async () => {
    const worker = await start({ subscribers: [collector([])] });
    await worker.stop();
    workers = [];
    await rename('Kept');
    await expect(worker.relayNow()).rejects.toThrow();
    expect(await waiting()).toBe(1);

    const received: string[] = [];
    await (await start({ subscribers: [collector(received)] })).relayNow();
    await expect.poll(() => received, soon).toEqual(['Kept']);
  }, 30_000);

  it('goes on after a failed delivery round, never runs two at once, and lets the last one finish', async () => {
    let rounds = 0;
    let running = 0;
    let most = 0;
    let release = () => {};
    const worker = await start({
      relayIntervalMs: 5,
      async deliverMessages() {
        rounds++;
        if (rounds === 1) throw new Error('database gone');
        most = Math.max(most, ++running);
        await new Promise<void>((resolve) => (release = resolve));
        running--;
        return 1;
      },
    });
    await expect.poll(() => rounds, soon).toBe(2);
    expect(log.error).toHaveBeenCalledWith({ err: new Error('database gone') }, 'message delivery failed');
    release();
    await expect.poll(() => rounds, soon).toBe(3);
    let stopped = false;
    const stopping = worker.stop().then(() => (stopped = true));
    workers = [];
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect({ running, most, rounds }).toEqual({ running: 0, most: 1, rounds: 3 });
  }, 30_000);

  it('says when everything is done, and when something is due again', async () => {
    const received: string[] = [];
    let release = () => {};
    const subscriber = collector(received);
    const { handle } = subscriber;
    subscriber.handle = async (event) => {
      await new Promise<void>((resolve) => (release = resolve));
      await handle(event);
    };
    const worker = await start({ subscribers: [subscriber] });
    expect(await worker.settle()).toEqual({ busy: false });

    // Being handled is not done.
    await rename('Slow');
    expect((await worker.settle()).busy).toBe(true);
    expect(await waiting()).toBe(0);
    await expect.poll(() => (release(), received), soon).toEqual(['Slow']);
    await expect.poll(async () => (await worker.settle()).busy, soon).toBe(false);

    const message = (sendAfter: Date) => ({ orgId, channel: 'email' as const, category: 'transactional' as const, recipient: 'a@example.com', subject: 'x', bodyText: 'x', idempotencyKey: unique(), sendAfter });
    // Long overdue and still there: nobody here sends it, so there is no point in waiting for it.
    await db.system.insert(messages).values(message(new Date(Date.now() - 3_600_000)));
    expect(await worker.settle()).toEqual({ busy: false });
    const at = new Date(Date.now() + 3_600_000);
    await db.system.insert(messages).values(message(at));
    expect(await worker.settle()).toEqual({ busy: false, nextAt: at });
    await db.system.delete(messages);
  }, 30_000);

  it('comes back for an event that failed', async () => {
    const worker = await start({
      subscribers: [
        collector([], () => {
          throw new Error('not now');
        }),
      ],
    });
    // Its first retry is seconds away; a later one is due in minutes.
    await rename('Again');
    await worker.relayNow();
    await expect.poll(() => log.error.mock.calls.length, soon).toBeGreaterThan(0);
    await db.pool.query("update pgboss.job set start_after = now() + interval '10 minutes' where state = 'retry'");
    const { busy, nextAt } = await worker.settle();
    expect(busy).toBe(false);
    expect(nextAt!.getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    await db.pool.query("delete from pgboss.job where state = 'retry'");
  }, 30_000);

  it('catches up once on a timed job whose times passed while no worker ran', async () => {
    const run = vi.fn(async () => undefined);
    const jobs = [{ name: `test-${unique()}`, cron: '*/5 * * * *', run }];
    const jobDeps = { db } as JobDeps;
    await (await start({ jobs, jobDeps })).stop();
    workers = [];
    run.mockClear();
    await db.pool.query("update pgboss.version set cron_on = now() - interval '3 hours'");
    await db.pool.query("update pgboss.schedule set created_on = now() - interval '1 day', sent_on = now() - interval '3 hours'");
    const worker = await start({ jobs, jobDeps });
    await expect.poll(async () => (await worker.settle()).busy, soon).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('runs scheduled jobs from the queue', async () => {
    const run = vi.fn(async () => undefined);
    const name = `test-${unique()}`;
    const jobDeps = { db } as JobDeps;
    await start({ jobs: [{ name, cron: '* * * * *', run }], jobDeps });
    expect((await db.pool.query('select cron from pgboss.schedule where name = $1', [`jobs.${name}`])).rows).toEqual([{ cron: '* * * * *' }]);
    // What the schedule does when its minute comes.
    await db.pool.query('insert into pgboss.job (name, policy) values ($1, $2)', [`jobs.${name}`, 'singleton']);
    await expect.poll(() => run.mock.calls, soon).toEqual([[jobDeps, expect.any(Date)]]);
  }, 30_000);
});
