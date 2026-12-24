import { eq } from 'drizzle-orm';
import { classSeries, locations } from '../db/schema.js';
import { generateSessions } from '../modules/schedule.service.js';
import type { ScheduledJob } from './index.js';

/**
 * Keep every active series' sessions generated up to the horizon. Runs daily,
 * but the result depends only on `now` and what already exists, so running it
 * late, twice or at the same time as another worker creates nothing extra.
 */
const generate: ScheduledJob = {
  name: 'schedule.generate',
  cron: '20 3 * * *',
  async run({ db, log }, now) {
    const due = await db.system
      .select({ id: classSeries.id, orgId: classSeries.orgId, timezone: locations.timezone })
      .from(classSeries)
      .innerJoin(locations, eq(locations.id, classSeries.locationId))
      .where(eq(classSeries.active, true));

    let created = 0;
    for (const { id, orgId, timezone } of due) {
      try {
        created += await db.withOrg(orgId, async (tx) => {
          // Re-read under a lock: the series may have been edited, or another worker may be generating it right now.
          const [series] = await tx.select().from(classSeries).where(eq(classSeries.id, id)).for('update');
          return series ? generateSessions(tx, series, timezone, now) : 0;
        });
      } catch (err) {
        // One gym's broken series must not stop the schedule of every other gym.
        log.error({ err, seriesId: id, orgId }, 'could not generate sessions for a class series');
      }
    }
    log.info({ series: due.length, sessionsCreated: created }, 'schedule.generate finished');
  },
};

export const scheduleJobs: ScheduledJob[] = [generate];
