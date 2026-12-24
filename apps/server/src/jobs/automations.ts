import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { automationRuns, automations } from '../db/schema.js';
import { advanceRun, enterLapsed } from '../modules/messaging/automations.js';
import { prepareBroadcast, unprepared } from '../modules/messaging/broadcasts.js';
import type { ScheduledJob } from './index.js';

/** Longer than preparing takes to begin, so this normally finds nothing. */
const STUCK_AFTER_MS = 10 * 60_000;

/** Like the billing jobs: what is due is listed with system access, then each item is claimed and checked again in its own transaction. */
export const automationJobs: ScheduledJob[] = [
  {
    name: 'messages.automations',
    cron: '*/5 * * * *',
    async run(deps, now) {
      const { db, log } = deps;
      const failed = (err: unknown, what: object) => log.error({ err, job: 'messages.automations', ...what }, 'automation item failed');

      const waiting = await db.system
        .select({ id: automations.id, orgId: automations.orgId })
        .from(automations)
        .where(and(eq(automations.status, 'active'), sql`${automations.trigger} ->> 'type' = 'no_checkin'`));
      for (const a of waiting) {
        try {
          await enterLapsed(deps, a.orgId, a.id, now, (err, personId) => failed(err, { automationId: a.id, personId }));
        } catch (err) {
          failed(err, { automationId: a.id });
        }
      }

      const due = await db.system
        .select({ id: automationRuns.id, orgId: automationRuns.orgId, automationId: automationRuns.automationId })
        .from(automationRuns)
        .innerJoin(automations, eq(automations.id, automationRuns.automationId))
        .where(and(eq(automations.status, 'active'), eq(automationRuns.status, 'active'), lte(automationRuns.nextStepAt, now)))
        .orderBy(asc(automationRuns.nextStepAt));
      for (const run of due) {
        try {
          await advanceRun(deps, run.orgId, run, now);
        } catch (err) {
          failed(err, { runId: run.id });
        }
      }
    },
  },
  {
    name: 'messages.broadcasts',
    cron: '*/5 * * * *',
    async run(deps, now) {
      for (const b of await unprepared(deps.db, new Date(now.getTime() - STUCK_AFTER_MS))) {
        try {
          await prepareBroadcast(deps, b.orgId, b.id);
        } catch (err) {
          deps.log.error({ err, job: 'messages.broadcasts', broadcastId: b.id }, 'could not prepare a broadcast');
        }
      }
    },
  },
];
