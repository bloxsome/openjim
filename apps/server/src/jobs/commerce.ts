import { lookAgain } from '../modules/commerce/sync.js';
import type { ScheduledJob } from './index.js';

export const commerceJobs: ScheduledJob[] = [
  {
    name: 'commerce.look-again',
    cron: '*/15 * * * *',
    run: (deps, now) => lookAgain(deps, now),
  },
];
