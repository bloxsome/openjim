'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, failure, type CommerceStatus, type Location, type ProviderInfo } from '@/lib/api';
import { BrandColorForm } from '@/components/brand-color';
import { CardReadersCard } from '@/components/card-readers';
import { CheckinCards } from '@/components/checkin-settings';
import { LeadSettingsCard } from '@/components/lead-settings';
import { BillingSettingsCard } from '@/components/memberships';
import { MessagingCard } from '@/components/messaging-settings';
import { SettingsSections } from '@/components/settings-nav';
import { StaffPushCard } from '@/components/push-preferences';
import { ProviderForm } from '@/components/provider-form';
import { TaxRatesCard } from '@/components/tax-rates';
import { browserZone, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, ErrorNote, Field, Form, Loading, Modal, Notice, PageHeader } from '../../ui';
import { RolesCard } from './roles';
import { StaffCard } from './staff';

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
        <StaffPushCard />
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
        {can('org.update') && <BrandColorForm />}
        <div>
          <h3 className="text-sm font-medium">Public join link</h3>
          <p className="mt-1 text-sm text-muted">Share this link so members can create their own account at your gym.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <a href={`/join/${org.slug}`} data-testid="join-link" className="rounded-md border border-border bg-sunken px-3 py-2 font-mono text-sm break-all text-brand-ink underline">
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
    if ('supportedValuesOf' in Intl) setZones(Intl.supportedValuesOf('timeZone'));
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
                    <Link href="/shop/register" className="text-brand-ink underline">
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
