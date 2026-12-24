import { announceDue } from '../modules/training/workouts.service.js';
import type { ScheduledJob } from './index.js';

export const workoutJobs: ScheduledJob[] = [
  {
    // Members can read a workout from its publish time on, whether or not this has run; it sends the event.
    name: 'workouts.publish',
    cron: '* * * * *',
    async run({ db, log }, now) {
      const announced = await announceDue(db, now, (err, orgId) => log.error({ err, orgId }, 'could not announce published workouts'));
      if (announced > 0) log.info({ announced }, 'workouts.publish finished');
    },
  },
];
