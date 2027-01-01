'use client';

import { api, type OrgMember } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';

/** Who can own a lead: everyone the signed-in user may see, or at least themselves. */
export function useStaffList(): Array<{ id: string; name: string }> {
  const { orgId, me, can } = useStaff();
  const allowed = can('member.read');
  const members = useLoad<OrgMember[]>(allowed ? () => api.GET('/v1/orgs/{orgId}/members', { params: { path: { orgId } } }) : null, [orgId, allowed]);
  return allowed ? (members.data ?? []).map((m) => ({ id: m.user.id, name: m.user.name })) : [{ id: me.user.id, name: me.user.name }];
}
