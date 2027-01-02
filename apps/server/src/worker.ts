import type { DomainEvent } from '@openjim/contracts';
import { sql } from 'drizzle-orm';
import { PgBoss, type JobResult } from 'pg-boss';
import type { Database } from './db/client.js';
import { relayOutbox } from './events/outbox.js';
import { wants, type EventSubscriber } from './events/subscribers.js';
import type { JobDeps, ScheduledJob } from './jobs/index.js';

/** The wait doubles from a second or two, so the last try is between one and two hours after the first. */
const RETRIES = { retryLimit: 12, retryBackoff: true };

/**
 * How often a queue is looked at by itself. Whoever relays an event wakes the subscribers in the same process at once, so
 * this is for what another process relayed and for retries. The schedule of a timed job goes by the minute.
 */
const EVENTS_EVERY_SECONDS = 5;
const JOBS_EVERY_SECONDS = 10;

const queueFor = (subscriber: EventSubscriber) => `events.${subscriber.name}`;

export interface Worker {
  /** Relay pending outbox events now. Returns how many were moved to job queues. */
  relayNow(): Promise<number>;
  /** Finish what is due, and say whether the worker could be stopped now and when it would be needed again. */
  settle(): Promise<Outlook>;
  stop(): Promise<void>;
}

export interface Outlook {
  /** Something is being worked on or waits for its turn. */
  busy: boolean;
  /** When the next thing that is already known falls due. Timed jobs are not counted: they catch up when the worker starts. */
  nextAt?: Date;
}

export interface WorkerOptions {
  databaseUrl: string;
  db: Database;
  subscribers: EventSubscriber[];
  /** Timed jobs (renewals, payment retries, schedule generation). */
  jobs?: ScheduledJob[];
  jobDeps?: JobDeps;
  /** Send queued messages; returns how many were handled. Polled alongside the outbox. */
  deliverMessages?: () => Promise<number>;
  /** Ask what became of notifications that were sent; returns 0 when none is due. Polled the same way. */
  checkReceipts?: () => Promise<number>;
  /** Compare the next gym with its outside till; returns 0 when none is due. Polled the same way. */
  syncCommerce?: () => Promise<number>;
  log: { info(obj: object, msg: string): void; error(obj: object, msg: string): void };
  /** How often to poll the outbox. 0 disables polling (tests call relayNow). */
  relayIntervalMs?: number;
}

/**
 * The worker role. It relays outbox events into one durable job queue per
 * subscriber, so a slow or failing subscriber retries on its own without
 * blocking the others, and runs those subscribers.
 */
export async function startWorker(opts: WorkerOptions): Promise<Worker> {
  const boss = new PgBoss(opts.databaseUrl);
  boss.on('error', (err: Error) => opts.log.error({ err }, 'job queue error'));
  const { rows: started } = await opts.db.pool.query<{ at: Date }>('select now() as at');
  await boss.start();

  /** What wakes each subscriber's queue. */
  const workerIds = new Map<EventSubscriber, string>();
  for (const subscriber of opts.subscribers) {
    const queue = queueFor(subscriber);
    await boss.createQueue(queue, RETRIES);
    // Creating a queue that exists already leaves its settings as they were.
    await boss.updateQueue(queue, RETRIES);
    const options = { pollingIntervalSeconds: EVENTS_EVERY_SECONDS, batchSize: 50, burstWhenBatchFull: true, includeMetadata: true, perJobResults: true } as const;
    const workerId = await boss.work<DomainEvent, void, typeof options>(queue, options, async (jobs) => {
      // A batch holds events of many gyms, so each settles by itself.
      const results: JobResult[] = [];
      for (const { id, data: event, retryCount, retryLimit } of jobs) {
        try {
          await subscriber.handle(event);
          results.push({ id, status: 'completed' });
        } catch (err) {
          const about = { err, subscriber: subscriber.name, eventId: event.id, type: event.type, orgId: event.orgId, attempt: retryCount + 1 };
          opts.log.error(about, retryCount < retryLimit ? 'event not handled, will try again' : 'event not handled, giving up');
          results.push({ id, status: 'failed', output: err });
        }
      }
      return results;
    });
    workerIds.set(subscriber, workerId);
  }

  for (const job of opts.jobs ?? []) {
    const queue = `jobs.${job.name}`;
    // One run at a time per job: a slow run is not overlapped by the next tick.
    await boss.createQueue(queue, { policy: 'singleton', retryLimit: 0 });
    await boss.work(queue, { pollingIntervalSeconds: JOBS_EVERY_SECONDS }, async () => {
      if (!opts.jobDeps) throw new Error('Scheduled jobs need jobDeps');
      await job.run(opts.jobDeps, new Date());
    });
    // After a time in which no worker ran, once for all the runs that were missed.
    await boss.schedule(queue, job.cron, null, { missed: 'once' });
  }

  const relayNow = async () => {
    const woken = new Set<EventSubscriber>();
    const relayed = await relayOutbox(opts.db.system, async (event) => {
      const wanting = opts.subscribers.filter((s) => wants(s, event.type));
      // One event after the other, so that each queue holds them in order. The queues need not wait for each other, but a
      // failure waits for them all: the batch is then relayed again, and a send still on its way would land behind newer events.
      const sent = await Promise.allSettled(wanting.map((s) => boss.send(queueFor(s), event)));
      const failed = sent.find((s) => s.status === 'rejected');
      if (failed) throw failed.reason;
      opts.log.info({ eventId: event.id, type: event.type, orgId: event.orgId }, 'domain event');
      for (const s of wanting) woken.add(s);
    });
    for (const s of woken) boss.notifyWorker(workerIds.get(s)!);
    return relayed;
  };

  const steps: Array<{ run: () => Promise<number>; failure: string }> = [{ run: relayNow, failure: 'outbox relay failed' }];
  // Each has its own loop: a slow email provider must not hold up domain events.
  if (opts.deliverMessages) steps.push({ run: opts.deliverMessages, failure: 'message delivery failed' });
  if (opts.checkReceipts) steps.push({ run: opts.checkReceipts, failure: 'asking about notifications failed' });
  if (opts.syncCommerce) steps.push({ run: opts.syncCommerce, failure: 'commerce sync failed' });

  let stopping = false;
  const active = new Map<(typeof steps)[number], Promise<void>>();
  /** Call a step until it finds nothing left; never two at once. */
  const drain = (step: (typeof steps)[number]): Promise<void> => {
    const running = active.get(step);
    if (running) return running;
    const run = (async () => {
      try {
        while (!stopping && (await step.run()) > 0);
      } catch (err) {
        opts.log.error({ err }, step.failure);
      }
    })().finally(() => active.delete(step));
    active.set(step, run);
    return run;
  };
  const interval = opts.relayIntervalMs ?? 1000;
  const timers = interval > 0 ? steps.map((step) => setInterval(() => void drain(step), interval)) : [];

  let caughtUp = !opts.jobs?.length;
  const queues = [...opts.subscribers.map(queueFor), ...(opts.jobs ?? []).map((job) => `jobs.${job.name}`)];

  return {
    relayNow,
    async settle() {
      // What fell due before this and is still there afterwards is stuck, and no reason to stay. A clock may be a little off.
      const since = new Date(Date.now() - 5000).toISOString();
      await Promise.all(steps.map(drain));
      // Which timed jobs were missed is looked at once after the start. It is marked as done before its jobs are queued.
      if (!caughtUp) {
        const { rows: passes } = await opts.db.pool.query('select 1 from pgboss.version where cron_on >= $1', [started[0]!.at]);
        caughtUp = passes.length > 0;
      }
      if (!caughtUp || boss.isTimekeeping()) return { busy: true };
      const { rows } = await opts.db.system.execute<{ busy: boolean; next_at: string | null }>(sql`
        with due (at) as (
          select min(send_after) from messages where status = 'queued' and send_after > ${since}
          -- One that is being sent belongs to a process that died if it takes this long.
          union all select min(claimed_at) + interval '5 minutes' from messages where status = 'sending' and claimed_at + interval '5 minutes' > ${since}
          union all select min(check_at) from push_receipts where check_at > ${since}
          union all select min(catalogue_due_at) from commerce_connections where catalogue_due_at > ${since}
          union all select min(stock_due_at) from commerce_connections where stock_due_at > ${since}
          union all select min(syncing_until) from commerce_connections where syncing_until > ${since}
          -- Announced by a job that looks once a minute.
          union all select min(publish_at) + interval '1 minute' from workouts
            where status = 'published' and announced_at is null and publish_at + interval '1 minute' > ${since}
          union all select min(start_after) from pgboss.job where name = any(${sql.param(queues)}::text[]) and state in ('created', 'retry') and start_after > now()
        )
        select
          exists (select 1 from outbox_events where dispatched_at is null)
            or exists (
              select 1 from pgboss.job
              where name = any(${sql.param(queues)}::text[]) and (state = 'active' or state in ('created', 'retry') and start_after <= now())
            )
            as busy,
          (select min(at) from due) as next_at`);
      const { busy, next_at } = rows[0]!;
      return { busy, ...(next_at ? { nextAt: new Date(next_at) } : {}) };
    },
    async stop() {
      stopping = true;
      for (const timer of timers) clearInterval(timer);
      // Let sends in progress record their outcome.
      await Promise.all(active.values());
      // Cut off halfway, a look at the timed jobs would count as done without having queued them.
      while (boss.isTimekeeping()) await new Promise((resolve) => setTimeout(resolve, 10));
      await boss.stop();
    },
  };
}
