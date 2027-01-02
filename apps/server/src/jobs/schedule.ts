import { eq } from 'drizzle-orm';
import { classSeries, locations } from '../db/schema.js';
import { assertLocation, dueOf, generateSessions } from '../modules/schedule.service.js';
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
    const all = await db.system
      .select({ series: classSeries, timezone: locations.timezone })
      .from(classSeries)
      .innerJoin(locations, eq(locations.id, classSeries.locationId))
      .where(eq(classSeries.active, true));

    let created = 0;
    for (const { series: listed, timezone } of all) {
      const { id, orgId } = listed;
      try {
        // On most days the horizon reaches no further class of a weekly series.
        if (!dueOf(listed, timezone, now)?.times.length) continue;
        created += await db.withOrg(orgId, async (tx) => {
          // Re-read under a lock: the series may have been edited, or another worker may be generating it right now.
          const [series] = await tx.select().from(classSeries).where(eq(classSeries.id, id)).for('update');
          if (!series) return 0;
          // Read after the lock, which a change of time zone also takes.
          const location = await assertLocation(tx, series.locationId);
          return generateSessions(tx, series, location.timezone, now);
        });
      } catch (err) {
        // One gym's broken series must not stop the schedule of every other gym.
        log.error({ err, seriesId: id, orgId }, 'could not generate sessions for a class series');
      }
    }
    log.info({ series: all.length, sessionsCreated: created }, 'schedule.generate finished');
  },
};

export const scheduleJobs: ScheduledJob[] = [generate];
