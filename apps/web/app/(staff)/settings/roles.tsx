'use client';

import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { api, failure, type PermissionInfo, type Role } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, ErrorNote, Field, Form, Loading, Modal } from '../../ui';

export function RolesCard() {
  const { orgId, can, reloadMe } = useStaff();
  const manage = can('role.manage');
  const outranks = useOutranks();
  const [dialog, setDialog] = useState<'new' | Role>();
  const roles = useLoad<Role[]>(() => api.GET('/v1/orgs/{orgId}/roles', { params: { path: { orgId } } }), [orgId]);
  const catalogue = useLoad<PermissionInfo[]>(() => api.GET('/v1/permissions'), []);
  const describe = new Map((catalogue.data ?? []).map((p) => [p.key, p.description]));

  return (
    <Card
      title="Roles"
      actions={
        manage && (
          <Button small onClick={() => setDialog('new')}>
            New role
          </Button>
        )
      }
    >
      <ErrorNote>{roles.error ?? catalogue.error}</ErrorNote>
      {!roles.data && !roles.error && <Loading />}
      {roles.data && (
        <ul className="divide-y divide-border">
          {roles.data.map((role) => (
            <li key={role.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {role.name} {role.isOwner && <Badge tone="info">Owner</Badge>}
                </p>
                {role.isOwner ? (
                  <p className="mt-0.5 text-sm text-muted">Every permission</p>
                ) : role.permissions.length === 0 ? (
                  <p className="mt-0.5 text-sm text-muted">No permissions yet</p>
                ) : (
                  <details className="group mt-0.5 text-sm">
                    <summary className="flex min-h-6 w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-muted hover:text-text coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                      <ChevronRight aria-hidden size={16} strokeWidth={1.75} className="shrink-0 transition-transform group-open:rotate-90" />
                      {role.permissions.length} of {catalogue.data?.length ?? role.permissions.length} permissions
                    </summary>
                    {/* Not a list in a list: the roles are the list here. */}
                    <div className="mt-1 mb-2 gap-x-8 text-muted sm:columns-2">
                      {role.permissions.map((key) => (
                        <p key={key} className="break-inside-avoid py-0.5">
                          {describe.get(key) ?? key}
                        </p>
                      ))}
                    </div>
                  </details>
                )}
              </div>
              {manage && !role.isOwner && (
                <span className="flex flex-wrap gap-2">
                  {outranks(role) && (
                    <Button small variant="secondary" onClick={() => setDialog(role)}>
                      Edit
                    </Button>
                  )}
                  <ActionButton
                    variant="danger"
                    confirm={{
                      title: `Delete the ${role.name} role?`,
                      body: 'A role can only be deleted when nobody holds it. This cannot be undone.',
                      action: 'Delete role',
                    }}
                    onAction={async () => {
                      const result = await api.DELETE('/v1/orgs/{orgId}/roles/{roleId}', { params: { path: { orgId, roleId: role.id } } });
                      const message = failure(result, 'Could not delete the role');
                      if (message) return message;
                      roles.reload();
                    }}
                  >
                    Delete
                  </ActionButton>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog && catalogue.data && (
        <Modal title={dialog === 'new' ? 'New role' : `Edit ${dialog.name}`} onClose={() => setDialog(undefined)} wide>
          <RoleForm
            role={dialog === 'new' ? undefined : dialog}
            catalogue={catalogue.data}
            onCancel={() => setDialog(undefined)}
            onDone={() => {
              setDialog(undefined);
              roles.reload();
              // The edited role may be the signed-in user's own.
              void reloadMe();
            }}
          />
        </Modal>
      )}
    </Card>
  );
}

/** Whether the signed-in person holds all that a role grants. The API lets only them change it, or whoever has it. */
export function useOutranks() {
  const { can, membership } = useStaff();
  return (role: Role | undefined) => membership.role.isOwner || (role !== undefined && !role.isOwner && role.permissions.every(can));
}

function RoleForm({ role, catalogue, onCancel, onDone }: { role?: Role; catalogue: PermissionInfo[]; onCancel: () => void; onDone: () => void }) {
  const { orgId, can } = useStaff();
  return (
    <Form
      submit={role ? 'Save role' : 'Create role'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const body = { name: text(form, 'name') ?? '', permissions: form.getAll('permissions').map(String) };
        const result = role
          ? await api.PATCH('/v1/orgs/{orgId}/roles/{roleId}', { params: { path: { orgId, roleId: role.id } }, body })
          : await api.POST('/v1/orgs/{orgId}/roles', { params: { path: { orgId } }, body });
        const message = failure(result, 'Could not save the role');
        if (message) return message;
        onDone();
      }}
    >
      <Field label="Role name" name="name" required maxLength={60} defaultValue={role?.name} placeholder="e.g. Head coach" />
      <fieldset>
        <legend className="text-sm font-medium">Permissions</legend>
        <p className="mt-1 text-xs text-muted">You can only grant permissions you hold yourself; the others are marked.</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {catalogue.map((permission) => (
            <label key={permission.key} className="flex items-start gap-2 rounded-md border border-border p-2 text-sm">
              <input
                type="checkbox"
                name="permissions"
                value={permission.key}
                defaultChecked={role?.permissions.includes(permission.key)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-(--oj-brand)"
              />
              <span>
                {permission.description}
                <span className="block font-mono text-xs text-muted">
                  {permission.key}
                  {!can(permission.key) && ' · you do not hold this'}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </Form>
  );
}
