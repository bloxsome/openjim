import type { DomainEvent } from '@openjim/contracts';
import { PgBoss } from 'pg-boss';
import type { Database } from './db/client.js';
import { relayOutbox } from './events/outbox.js';
import { wants, type EventSubscriber } from './events/subscribers.js';
import type { JobDeps, ScheduledJob } from './jobs/index.js';

const queueFor = (subscriber: EventSubscriber) => `events.${subscriber.name}`;

export interface Worker {
  /** Relay pending outbox events now. Returns how many were moved to job queues. */
  relayNow(): Promise<number>;
  stop(): Promise<void>;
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
  await boss.start();

  for (const subscriber of opts.subscribers) {
    const queue = queueFor(subscriber);
    await boss.createQueue(queue, { retryLimit: 5, retryBackoff: true });
    await boss.work<DomainEvent>(queue, { pollingIntervalSeconds: 0.5, batchSize: 50 }, async (jobs) => {
      for (const job of jobs) await subscriber.handle(job.data);
    });
  }

  for (const job of opts.jobs ?? []) {
    const queue = `jobs.${job.name}`;
    // One run at a time per job: a slow run is not overlapped by the next tick.
    await boss.createQueue(queue, { policy: 'singleton', retryLimit: 0 });
    await boss.work(queue, async () => {
      if (!opts.jobDeps) throw new Error('Scheduled jobs need jobDeps');
      await job.run(opts.jobDeps, new Date());
    });
    await boss.schedule(queue, job.cron);
  }

  const relayNow = () =>
    relayOutbox(opts.db.system, async (event) => {
      for (const subscriber of opts.subscribers) {
        if (wants(subscriber, event.type)) await boss.send(queueFor(subscriber), event);
      }
    });

  const timers: NodeJS.Timeout[] = [];
  let stopping = false;
  const active = new Set<Promise<void>>();
  const interval = opts.relayIntervalMs ?? 1000;
  /** Every interval, call `step` until it finds nothing left; never two at once. */
  const poll = (step: () => Promise<number>, failure: string) => {
    let running = false;
    const drain = async () => {
      running = true;
      try {
        while (!stopping && (await step()) > 0);
      } catch (err) {
        opts.log.error({ err }, failure);
      } finally {
        running = false;
      }
    };
    timers.push(
      setInterval(() => {
        if (running) return;
        const run = drain();
        active.add(run);
        void run.finally(() => active.delete(run));
      }, interval),
    );
  };
  if (interval > 0) {
    poll(relayNow, 'outbox relay failed');
    // Its own loop: a slow email provider must not hold up domain events.
    if (opts.deliverMessages) poll(opts.deliverMessages, 'message delivery failed');
    if (opts.syncCommerce) poll(opts.syncCommerce, 'commerce sync failed');
  }

  return {
    relayNow,
    async stop() {
      stopping = true;
      for (const timer of timers) clearInterval(timer);
      // Let sends in progress record their outcome.
      await Promise.all(active);
      await boss.stop();
    },
  };
}
