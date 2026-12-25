import type { PaymentProviderRegistry } from '@openjim/provider-kit';
import type { Config } from '../config.js';
import type { Database } from '../db/client.js';
import type { Messenger } from '../modules/messaging/messenger.js';
import { appointmentJobs } from './appointments.js';
import { automationJobs } from './automations.js';
import { billingJobs } from './billing.js';
import { cleanupJobs } from './cleanup.js';
import { coachingJobs } from './coaching.js';
import { commerceJobs } from './commerce.js';
import { messageJobs } from './messages.js';
import { reportJobs } from './reports.js';
import { scheduleJobs } from './schedule.js';
import { workoutJobs } from './workouts.js';

export interface JobDeps {
  db: Database;
  payments: PaymentProviderRegistry;
  messenger: Messenger;
  config: Config;
  log: { info(obj: object, msg: string): void; error(obj: object, msg: string): void };
}

/**
 * Work the worker runs on a timer. A job must be safe to run twice and safe
 * to run late: it looks at the database for what is due as of `now` instead of
 * assuming it runs exactly on schedule.
 */
export interface ScheduledJob {
  /** Unique name; also the job queue's name. */
  name: string;
  /** Five-field cron expression, evaluated in UTC. */
  cron: string;
  run(deps: JobDeps, now: Date): Promise<void>;
}

export const scheduledJobs: ScheduledJob[] = [...billingJobs, ...scheduleJobs, ...coachingJobs, ...appointmentJobs, ...messageJobs, ...automationJobs, ...workoutJobs, ...reportJobs, ...commerceJobs, ...cleanupJobs];
