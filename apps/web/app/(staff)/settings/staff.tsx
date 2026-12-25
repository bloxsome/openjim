'use client';

import { useState } from 'react';
import { api, failure, type OrgMember, type Role } from '@/lib/api';
import { StaffInvites } from '@/components/invites';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Card, EmptyState, ErrorNote, Loading, Table, Td, Th } from '../../ui';
import { useOutranks } from './roles';

export function StaffCard() {
  const { orgId, can, me, reloadMe } = useStaff();
  const allowed = can('member.read');
  const manage = can('member.manage');
  const members = useLoad<OrgMember[]>(allowed ? () => api.GET('/v1/orgs/{orgId}/members', { params: { path: { orgId } } }) : null, [orgId, allowed]);
  const roles = useLoad<Role[]>(() => api.GET('/v1/orgs/{orgId}/roles', { params: { path: { orgId } } }), [orgId]);
  const roleOf = new Map((roles.data ?? []).map((r) => [r.id, r]));
  const outranks = useOutranks();

  if (!allowed) return null;

  return (
    <Card title="Staff">
      <ErrorNote>{members.error ?? roles.error}</ErrorNote>
      {(!members.data || !roles.data) && !members.error && !roles.error && <Loading />}
      {members.data && roles.data && members.data.length === 0 && <EmptyState title="No staff yet">Invite someone below.</EmptyState>}
      {members.data && roles.data && members.data.length > 0 && (
        <Table
          caption="Staff members"
          head={
            <>
              <Th>Name</Th>
              <Th className="hidden sm:table-cell">Email</Th>
              <Th>Role</Th>
              {manage && <Th>Actions</Th>}
            </>
          }
        >
          {members.data.map((member) => (
            <tr key={member.user.id}>
              <Td>
                <span className="font-medium">{member.user.name}</span> {member.user.id === me.user.id && <Badge>You</Badge>}
                <span className="block max-w-[14rem] truncate text-xs text-muted sm:hidden">{member.user.email}</span>
              </Td>
              <Td className="hidden sm:table-cell">{member.user.email}</Td>
              <Td>
                {manage && outranks(roleOf.get(member.roleId)) ? (
                  <RoleChanger
                    member={member}
                    roles={roles.data!}
                    onChanged={() => {
                      members.reload();
                      if (member.user.id === me.user.id) void reloadMe();
                    }}
                  />
                ) : (
                  (roleOf.get(member.roleId)?.name ?? '—')
                )}
              </Td>
              {manage && (
                <Td>
                  {member.user.id !== me.user.id && outranks(roleOf.get(member.roleId)) && (
                    <ActionButton
                      confirm={{
                        title: `Take ${member.user.name} off the staff?`,
                        body: 'They lose access to this gym at once. Classes they coached and hours they worked stay on record. Upcoming classes they lead stay on the schedule and are marked as needing a coach.',
                        action: 'Take off the staff',
                      }}
                      onAction={async () => {
                        const result = await api.DELETE('/v1/orgs/{orgId}/members/{userId}', { params: { path: { orgId, userId: member.user.id } } });
                        const message = failure(result, 'Could not take them off the staff');
                        if (message) return message;
                        members.reload();
                      }}
                    >
                      Remove<span className="sr-only"> {member.user.name}</span>
                    </ActionButton>
                  )}
                </Td>
              )}
            </tr>
          ))}
        </Table>
      )}
      {manage && roles.data && <StaffInvites roles={roles.data} />}
    </Card>
  );
}

function RoleChanger({ member, roles, onChanged }: { member: OrgMember; roles: Role[]; onChanged: () => void }) {
  const { orgId } = useStaff();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <span className="inline-flex flex-col gap-1">
      <select
        aria-label={`Role for ${member.user.name}`}
        value={member.roleId}
        disabled={busy}
        className="min-h-9 rounded-md border border-border-strong bg-surface px-2 py-1 text-sm disabled:opacity-50 coarse:min-h-11"
        onChange={async (event) => {
          const roleId = event.target.value;
          setBusy(true);
          setError(undefined);
          try {
            const result = await api.PATCH('/v1/orgs/{orgId}/members/{userId}', {
              params: { path: { orgId, userId: member.user.id } },
              body: { roleId },
            });
            const message = failure(result, 'Could not change the role');
            if (message) setError(message);
            else onChanged();
          } catch {
            setError('Could not reach the server. Try again.');
          }
          setBusy(false);
        }}
      >
        {roles.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      {error && (
        <span role="alert" className="max-w-xs text-xs whitespace-normal text-danger">
          {error}
        </span>
      )}
    </span>
  );
}
