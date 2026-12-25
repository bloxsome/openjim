'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, failure, type CommerceStatus, type Location, type OrgMember, type PermissionInfo, type ProviderInfo, type Role } from '@/lib/api';
import { CardReadersCard } from '@/components/card-readers';
import { CheckinCards } from '@/components/checkin-settings';
import { StaffInvites } from '@/components/invites';
import { LeadSettingsCard } from '@/components/lead-settings';
import { BillingSettingsCard } from '@/components/memberships';
import { MessagingCard } from '@/components/messaging-settings';
import { SettingsSections } from '@/components/settings-nav';
import { ProviderForm } from '@/components/provider-form';
import { TaxRatesCard } from '@/components/tax-rates';
import { browserZone, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, EmptyState, ErrorNote, Field, Form, Loading, Modal, Notice, PageHeader, Table, Td, Th } from '../../ui';

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <SettingsSections label="Settings sections">
        <GymCard />
        <LocationsCard />
        <CheckinCards />
        <BillingSettingsCard />
        <ProviderCard />
        <CardReadersCard />
        <TaxRatesCard />
        <MessagingCard />
        <LeadSettingsCard />
        <RolesCard />
        <StaffCard />
      </SettingsSections>
    </>
  );
}

// Gym --------------------------------------------------------------------------

function GymCard() {
  const { org, orgId, can, reloadMe } = useStaff();
  const [origin, setOrigin] = useState('');
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);
  const link = `${origin}/join/${org.slug}`;

  return (
    <Card title="Gym">
      <div className="space-y-6">
        {can('org.update') ? (
          <Form
            submit="Save name"
            className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
            inline
            onSubmit={async (form) => {
              setSaved(false);
              const result = await api.PATCH('/v1/orgs/{orgId}', { params: { path: { orgId } }, body: { name: text(form, 'name') ?? '' } });
              const message = failure(result, 'Could not save the name');
              if (message) return message;
              await reloadMe();
              setSaved(true);
            }}
          >
            <Field label="Gym name" name="name" required maxLength={120} defaultValue={org.name} />
          </Form>
        ) : (
          <p className="text-sm">
            <span className="text-muted">Gym name:</span> {org.name}
          </p>
        )}
        {saved && (
          <p role="status" className="text-sm font-medium text-success">
            Name saved.
          </p>
        )}
        <div>
          <h3 className="text-sm font-medium">Public join link</h3>
          <p className="mt-1 text-sm text-muted">Share this link so members can create their own account at your gym.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <a href={`/join/${org.slug}`} data-testid="join-link" className="rounded-control border border-border bg-sunken px-3 py-2 font-mono text-sm break-all text-brand underline">
              {link}
            </a>
            <Button
              variant="secondary"
              small
              onClick={() => {
                void navigator.clipboard?.writeText(link).then(
                  () => setCopied(true),
                  () => setCopied(false),
                );
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
        <p className="text-sm text-muted">Default currency: {org.defaultCurrency}</p>
      </div>
    </Card>
  );
}

// Locations ---------------------------------------------------------------------

function TimeZoneField({ defaultValue, hint = true }: { defaultValue: string; hint?: boolean }) {
  const [zones, setZones] = useState<string[]>([]);
  useEffect(() => {
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    if (supported) setZones(supported('timeZone'));
  }, []);
  return (
    <>
      <Field
        label="Time zone"
        name="timezone"
        required
        maxLength={64}
        defaultValue={defaultValue}
        list="timezones"
        autoComplete="off"
        placeholder="e.g. America/New_York"
        hint={hint ? 'IANA name, e.g. America/New_York. Class times are shown in this zone, and memberships sold from now on renew by the clock of the first location.' : undefined}
      />
      <datalist id="timezones">
        {zones.map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
    </>
  );
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function LocationsCard() {
  const { orgId, can, reloadMe } = useStaff();
  const manage = can('location.manage');
  const [editing, setEditing] = useState<Location>();
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const saved = () => {
    locations.reload();
    // The first location's zone is the gym's.
    void reloadMe();
  };

  return (
    <Card title="Locations">
      <ErrorNote>{locations.error}</ErrorNote>
      {!locations.data && !locations.error && <Loading />}
      {locations.data?.length === 0 && (
        <p className="mb-4 text-sm text-muted">No locations yet. {manage ? 'Add your first one below: classes are scheduled at a location.' : 'Ask an admin to add one.'}</p>
      )}
      {locations.data && locations.data.length > 0 && (
        <ul className="mb-4 divide-y divide-border">
          {locations.data.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{l.name}</span>
                <span className="ml-2 text-sm text-muted">{l.timezone}</span>
              </span>
              {manage && (
                <Button small variant="secondary" onClick={() => setEditing(l)}>
                  Edit
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {manage && (
        <Form
          submit="Add location"
          busy="Adding…"
          resetOnSuccess
          className="grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          inline
          onSubmit={async (form) => {
            const timezone = text(form, 'timezone') ?? '';
            if (!validZone(timezone)) return `“${timezone}” is not a time zone this browser knows. Use an IANA name such as Europe/London.`;
            const result = await api.POST('/v1/orgs/{orgId}/locations', {
              params: { path: { orgId } },
              body: { name: text(form, 'name') ?? '', timezone },
            });
            const message = failure(result, 'Could not add the location');
            if (message) return message;
            saved();
          }}
        >
          <Field label="Location name" name="name" required maxLength={120} />
          <TimeZoneField defaultValue={browserZone()} hint={false} />
        </Form>
      )}
      {editing && (
        <Modal title={`Edit ${editing.name}`} onClose={() => setEditing(undefined)}>
          <Form
            submit="Save location"
            onCancel={() => setEditing(undefined)}
            onSubmit={async (form) => {
              const timezone = text(form, 'timezone') ?? '';
              if (!validZone(timezone)) return `“${timezone}” is not a time zone this browser knows. Use an IANA name such as Europe/London.`;
              const result = await api.PATCH('/v1/orgs/{orgId}/locations/{locationId}', {
                params: { path: { orgId, locationId: editing.id } },
                body: { name: text(form, 'name') ?? '', timezone },
              });
              const message = failure(result, 'Could not save the location');
              if (message) return message;
              setEditing(undefined);
              saved();
            }}
          >
            <Field label="Location name" name="name" required maxLength={120} defaultValue={editing.name} />
            <TimeZoneField defaultValue={editing.timezone} />
          </Form>
        </Modal>
      )}
    </Card>
  );
}

// Payment provider -----------------------------------------------------------------

type ProviderConnection = { provider: string | null; connected: boolean; webhookUrl: string | null };

function ProviderCard() {
  const { org, orgId, can, reloadMe } = useStaff();
  const allowed = can('payments.configure');
  const providers = useLoad<ProviderInfo[]>(
    allowed ? () => api.GET('/v1/orgs/{orgId}/payment-providers', { params: { path: { orgId } } }) : null,
    [orgId, allowed],
  );
  const connection = useLoad<ProviderConnection>(
    allowed ? () => api.GET('/v1/orgs/{orgId}/payment-provider', { params: { path: { orgId } } }) : null,
    [orgId, allowed],
  );
  // What the API says is in use; the organization record is the fallback until that answer is in.
  const active = connection.data ? connection.data.provider : org.paymentProvider;
  const current = providers.data?.find((p) => p.id === active);
  const registers = useLoad<CommerceStatus>(
    allowed && can('retail.manage') ? () => api.GET('/v1/orgs/{orgId}/commerce', { params: { path: { orgId } } }) : null,
    [orgId, allowed],
  );

  if (!allowed) {
    return (
      <Card title="Payment provider">
        <p className="text-sm">
          {org.paymentProvider ? `Card payments go through “${org.paymentProvider}”.` : 'No payment provider is set: only payments taken outside OpenJim can be recorded.'}{' '}
          <span className="text-muted">You do not have permission to change this.</span>
        </p>
      </Card>
    );
  }

  return (
    <Card title="Payment provider">
      <ErrorNote>{providers.error}</ErrorNote>
      {!providers.data && !providers.error && <Loading />}
      {providers.data && (
        <ProviderForm
          providers={providers.data}
          active={active}
          label="Charge cards through"
          hint="Providers installed on this server. With none, you can still record payments taken outside OpenJim."
          none="None (manual payments only)"
          submit="Save provider"
          savedText="Payment provider saved."
          webhook={{ carries: 'payment results', gives: (p) => `${p.displayName} gives you a key for it: enter that below.`, testId: 'webhook-url' }}
          save={async (body) => {
            const result = await api.PUT('/v1/orgs/{orgId}/payment-provider', { params: { path: { orgId } }, body });
            const message = failure(result, 'Could not change the payment provider');
            if (message) return message;
            providers.reload();
            connection.reload();
            await reloadMe();
          }}
        >
          {(chosen) => {
            const register = registers.data?.available.find((a) => a.provider === chosen.id);
            return (
              <>
                {register && !chosen.blocked && (
                  <p className="text-sm">
                    Do you also sell at {register.displayName}’s own register?{' '}
                    <Link href="/shop/register" className="text-brand underline">
                      Keep products and stock alike
                    </Link>
                    . You can do that whatever you charge cards through.
                  </p>
                )}
                {current && (
                  <p className="text-sm text-muted">
                    {current.displayName}: accepts {current.capabilities.methods.join(', ').replaceAll('_', ' ') || 'no methods'}
                    {current.capabilities.currencies.length > 0 && ` in ${current.capabilities.currencies.join(', ')}`}; {current.capabilities.partialRefunds ? 'partial refunds supported' : 'full refunds only'}.
                  </p>
                )}
                {current?.connected && current.credentialFields.length > 0 && current.capabilities.testMode && (
                  <Notice tone="warning">These are test keys: {current.displayName} moves no real money. Replace them with live keys before charging members.</Notice>
                )}
                {active === 'fake' && (
                  <Notice tone="warning">The fake provider is for development only. It moves no money; use the test payment methods on a person’s page.</Notice>
                )}
                {current && current.credentialFields.length > 0 && <ErrorNote>{connection.error}</ErrorNote>}
                {current && current.credentialFields.length > 0 && connection.data && connection.data.provider === current.id && !connection.data.connected && (
                  <Notice tone="warning">{current.displayName} is selected but has no keys stored, so cards cannot be charged yet. Enter the keys above.</Notice>
                )}
              </>
            );
          }}
        </ProviderForm>
      )}
    </Card>
  );
}

// Roles ---------------------------------------------------------------------------

function RolesCard() {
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
                    <summary className="flex w-fit min-h-6 cursor-pointer list-none items-center gap-1 rounded-sm text-muted hover:text-text coarse:min-h-11 [&::-webkit-details-marker]:hidden">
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
function useOutranks() {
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
            <label key={permission.key} className="flex items-start gap-2 rounded-control border border-border p-2 text-sm">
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

// Staff -----------------------------------------------------------------------------

function StaffCard() {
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
        className="min-h-9 rounded-control border border-border-strong bg-surface px-2 py-1 text-sm disabled:opacity-50 coarse:min-h-11"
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
