import type { paths } from '@openjim/api-client';

type CancelBody = NonNullable<paths['/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/cancel']['post']['requestBody']>['content']['application/json'];
export type CancelReason = NonNullable<CancelBody['reason']>;

/** Why someone cancels, in the words the web app uses too (CANCEL_REASONS in packages/contracts/src/reports.ts). */
export const CANCEL_REASONS: Record<CancelReason, string> = {
  moving: 'Moving away',
  cost: 'Too expensive',
  time: 'Not enough time',
  health: 'Injury or health',
  other_gym: 'Going to another gym',
  plan_change: 'Changing to another plan',
  other: 'Something else',
};
