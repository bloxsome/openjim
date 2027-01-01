import type { DomainEvent } from '@openjim/contracts';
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
    await boss.schedule(queue, job.cron);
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
    if (opts.checkReceipts) poll(opts.checkReceipts, 'asking about notifications failed');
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
