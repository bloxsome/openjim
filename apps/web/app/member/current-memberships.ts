'use client';

import { api, type Subscription } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useMembership } from '@/lib/session';

export const isCurrent = (s: Subscription) => s.status === 'active' || s.status === 'past_due';

/** The memberships of others that they pay for. That is about them, so there are none while the pages are about a child. */
export function usePaidFor() {
  const { orgId, child } = useMembership();
  return useLoad<Subscription[]>(child ? null : () => api.GET('/v1/my/orgs/{orgId}/paid-memberships', { params: { path: { orgId } } }), [orgId, child]);
}
