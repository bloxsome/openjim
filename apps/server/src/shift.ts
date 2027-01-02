import type { Outlook, Worker } from './worker.js';

export interface ShiftOptions {
  start: () => Promise<Pick<Worker, 'settle' | 'stop'>>;
  log: { info(obj: object, msg: string): void; error(obj: object, msg: string): void };
  /** How long to stay after somebody used the server: they are likely to do more. */
  lingerMs?: number;
  /** The longest rest. Timed jobs that were missed run after it, so this is how late they can be. */
  maxRestMs?: number;
  /** How often to ask whether everything is done. */
  checkEveryMs?: number;
  /** How long `run` may take before it returns to be called again. */
  maxRunMs?: number;
}

export interface Shift {
  /** Somebody is using the server, so there may be something to do. */
  touch(): void;
  /** Have the worker work until nothing is left. Returns when to call this again. */
  run(): Promise<Date>;
  /** End the work at once. */
  stop(): Promise<void>;
}

const MINUTE = 60_000;

/**
 * Runs the worker only while there is something to do, for a database that is
 * paid by the hour and sleeps when nobody asks it anything. A worker that runs
 * asks all the time.
 */
export function createShift(opts: ShiftOptions): Shift {
  const { lingerMs = MINUTE, maxRestMs = 30 * MINUTE, checkEveryMs = 2000, maxRunMs = 10 * MINUTE } = opts;
  let touched = 0;
  let touches = 0;
  let worker: Awaited<ReturnType<ShiftOptions['start']>> | undefined;

  const stop = async () => {
    const stopping = worker;
    worker = undefined;
    await stopping?.stop();
  };

  return {
    touch() {
      touched = Date.now();
      touches++;
    },
    stop,
    async run() {
      const began = Date.now();
      if (!worker) {
        worker = await opts.start();
        opts.log.info({}, 'worker started');
      }
      while (Date.now() - began < maxRunMs) {
        await new Promise((resolve) => setTimeout(resolve, checkEveryMs));
        if (!worker) break;
        if (Date.now() - touched < lingerMs) continue;
        const before = touches;
        const { busy, nextAt }: Outlook = await worker.settle();
        if (busy || touches !== before) continue;
        await stop();
        const now = Date.now();
        // Whoever came while it stopped may have left something to do.
        const next = touches === before ? new Date(Math.min(now + maxRestMs, Math.max(now, nextAt?.getTime() ?? Infinity))) : new Date(now);
        opts.log.info({ next }, 'worker resting');
        return next;
      }
      return new Date();
    },
  };
}
