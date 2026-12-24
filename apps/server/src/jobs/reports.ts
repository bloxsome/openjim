import { reportSummaries } from '../db/schema.js';
import { sendSummary } from '../modules/reports/summaries.js';
import type { ScheduledJob } from './index.js';

export const reportJobs: ScheduledJob[] = [
  {
    // Hourly, because the morning after a week or month begins at a different moment in every time zone.
    name: 'reports.summaries',
    cron: '10 * * * *',
    async run(deps, now) {
      const readers = await deps.db.system.select({ orgId: reportSummaries.orgId, userId: reportSummaries.userId }).from(reportSummaries);
      let sent = 0;
      for (const { orgId, userId } of readers) {
        try {
          if (await sendSummary(deps, orgId, userId, now)) sent += 1;
        } catch (err) {
          deps.log.error({ err, job: 'reports.summaries', orgId, userId }, 'could not send a report summary');
        }
      }
      if (sent > 0) deps.log.info({ sent }, 'reports.summaries finished');
    },
  },
];
