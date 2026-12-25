'use client';

import { useState } from 'react';
import { api, failure, type CheckinSettings, type Kiosk, type KioskWithCode, type Location } from '@/lib/api';
import { formatDateTime, formatTime, text, wholeNumber } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, Field, Form, LinkButton, LoadError, Loading, Modal, Select, type Tone } from '@/app/ui';
import { oneOf } from './choice';

/** Check-in rules, kiosks and posters, for those who may manage them. */
export function CheckinCards() {
  const { orgId, can } = useStaff();
  const manage = can('checkin.manage');
  const settings = useLoad<CheckinSettings>(manage ? () => api.GET('/v1/orgs/{orgId}/checkin-settings', { params: { path: { orgId } } }) : null, [orgId, manage]);
  const locations = useLoad<Location[]>(manage ? () => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }) : null, [orgId, manage]);
  if (!manage) return null;
  return (
    <>
      <Card title="Check-in rules">
        <LoadError error={settings.error} onRetry={settings.reload} />
        {!settings.data && !settings.error && <Loading />}
        {settings.data && <RulesForm settings={settings.data} onSaved={settings.set} />}
      </Card>
      <Card title="Kiosks">
        <LoadError error={locations.error} onRetry={locations.reload} />
        {!locations.data && !locations.error && <Loading />}
        {locations.data?.length === 0 && <p className="text-sm text-muted">Add a location first: a kiosk checks people in at one location.</p>}
        {locations.data && locations.data.length > 0 && <Kiosks locations={locations.data} />}
      </Card>
      {settings.data?.appCheckin === 'gym_code' && locations.data && locations.data.length > 0 && <Posters locations={locations.data} />}
    </>
  );
}

const policies = (
  <>
    <option value="block">Refuse</option>
    <option value="warn">Let in, and send to the front desk</option>
    <option value="allow">Let in</option>
  </>
);

function RulesForm({ settings, onSaved }: { settings: CheckinSettings; onSaved: (settings: CheckinSettings) => void }) {
  const { orgId } = useStaff();
  const [saved, setSaved] = useState(false);
  return (
    <Form
      submit="Save rules"
      className="space-y-5"
      onSubmit={async (form) => {
        setSaved(false);
        const policy = (name: 'waiverPolicy' | 'membershipPolicy' | 'pastDuePolicy') => oneOf(['block', 'warn', 'allow'], form.get(name)) ?? settings[name];
        const result = await api.PATCH('/v1/orgs/{orgId}/checkin-settings', {
          params: { path: { orgId } },
          body: {
            waiverPolicy: policy('waiverPolicy'),
            membershipPolicy: policy('membershipPolicy'),
            pastDuePolicy: policy('pastDuePolicy'),
            opensMinutesBefore: wholeNumber(form, 'opensMinutesBefore') ?? settings.opensMinutesBefore,
            repeatMinutes: wholeNumber(form, 'repeatMinutes') ?? settings.repeatMinutes,
            appCheckin: oneOf(['off', 'anywhere', 'gym_code', 'kiosk_code'], form.get('appCheckin')) ?? settings.appCheckin,
            kioskLookup: form.get('kioskLookup') === 'on',
            kioskOpenGym: form.get('kioskOpenGym') === 'on',
          },
        });
        const message = failure(result, 'Could not save the rules');
        if (message) return message;
        onSaved(result.data!);
        setSaved(true);
      }}
    >
      <p className="text-sm text-muted">They apply at the front desk, at kiosks and in the app. Staff can set a refusal aside for one check-in by giving a reason.</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Select label="Waiver not signed" name="waiverPolicy" defaultValue={settings.waiverPolicy}>
          {policies}
        </Select>
        <Select label="No membership or credits" name="membershipPolicy" defaultValue={settings.membershipPolicy}>
          {policies}
        </Select>
        <Select label="Payment past due" name="pastDuePolicy" defaultValue={settings.pastDuePolicy}>
          {policies}
        </Select>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Check-in opens (minutes before class)"
          name="opensMinutesBefore"
          type="number"
          min={5}
          max={240}
          required
          defaultValue={settings.opensMinutesBefore}
          hint="For kiosks and the app. It closes when the class ends."
        />
        <Field
          label="Same open-gym visit (minutes)"
          name="repeatMinutes"
          type="number"
          min={1}
          max={1440}
          required
          defaultValue={settings.repeatMinutes}
          hint="Checking in again within this time does not count as another visit."
        />
      </div>
      <div className="max-w-md">
        <Select
          label="Check-in from members’ phones"
          name="appCheckin"
          defaultValue={settings.appCheckin}
          hint="Asking for a code keeps people from checking in at home. A photo of a poster can be passed around; the code on a kiosk changes every minute."
        >
          <option value="anywhere">Allowed anywhere</option>
          <option value="gym_code">With the code on a poster or kiosk</option>
          <option value="kiosk_code">With the changing code on a kiosk only</option>
          <option value="off">Not allowed</option>
        </Select>
      </div>
      <div className="space-y-3">
        <Checkbox
          name="kioskLookup"
          defaultChecked={settings.kioskLookup}
          label="Kiosks find people by name and phone number"
          hint="For people without a code or card. They enter their name and the last 4 digits of their phone number; the kiosk never lists anyone."
        />
        <Checkbox name="kioskOpenGym" defaultChecked={settings.kioskOpenGym} label="Kiosks offer open gym" hint="A visit that is not for a class. It uses one credit if the membership counts them." />
      </div>
      {saved && (
        <p role="status" className="text-sm font-medium text-success">
          Rules saved.
        </p>
      )}
    </Form>
  );
}

const statuses: Record<Kiosk['status'], [string, Tone]> = { waiting: ['Not paired yet', 'warn'], paired: ['Paired', 'good'], revoked: ['Access removed', 'neutral'] };

function Kiosks({ locations }: { locations: Location[] }) {
  const { orgId } = useStaff();
  const kiosks = useLoad<Kiosk[]>(() => api.GET('/v1/orgs/{orgId}/kiosks', { params: { path: { orgId } } }), [orgId]);
  const [pairing, setPairing] = useState<KioskWithCode>();
  const [renaming, setRenaming] = useState<Kiosk>();
  const byId = new Map(locations.map((l) => [l.id, l]));
  const closePairing = () => {
    setPairing(undefined);
    kiosks.reload();
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        A kiosk is a tablet or computer at the door where members check themselves in. It has access of its own, to check-in at one location and nothing else.
      </p>
      <LoadError error={kiosks.error} onRetry={kiosks.reload} />
      {!kiosks.data && !kiosks.error && <Loading />}
      {kiosks.data && kiosks.data.length > 0 && (
        <ul aria-label="Kiosks" className="divide-y divide-border">
          {kiosks.data.map((k) => {
            const location = byId.get(k.locationId);
            const [label, tone] = statuses[k.status];
            const path = { orgId, kioskId: k.id };
            return (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <span>
                  <span className="font-medium">{k.name}</span> <Badge tone={tone}>{label}</Badge>
                  <span className="block text-xs text-muted">
                    {location?.name} · {k.lastSeenAt ? `last seen ${formatDateTime(k.lastSeenAt, location?.timezone)}` : 'never connected'}
                  </span>
                </span>
                {k.status !== 'revoked' && (
                  <span className="flex flex-wrap gap-2">
                    <ActionButton
                      onAction={async () => {
                        const result = await api.POST('/v1/orgs/{orgId}/kiosks/{kioskId}/pairing-code', { params: { path } });
                        const message = failure(result, 'Could not make a code');
                        if (message) return message;
                        setPairing(result.data);
                      }}
                    >
                      {k.status === 'waiting' ? 'Pair' : 'Pair another tablet'}
                    </ActionButton>
                    <Button small variant="secondary" onClick={() => setRenaming(k)}>
                      Rename
                    </Button>
                    <ActionButton
                      variant="danger"
                      confirm={{
                        title: `Remove access for ${k.name}?`,
                        body: 'The tablet stops checking people in at once. To use it again, add a new kiosk.',
                        action: 'Remove access',
                      }}
                      onAction={async () => {
                        const result = await api.DELETE('/v1/orgs/{orgId}/kiosks/{kioskId}', { params: { path } });
                        const message = failure(result, 'Could not remove access');
                        if (message) return message;
                        kiosks.reload();
                      }}
                    >
                      Remove access
                    </ActionButton>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Form
        submit="Add kiosk"
        busy="Adding…"
        resetOnSuccess
        inline
        className="grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={async (form) => {
          const result = await api.POST('/v1/orgs/{orgId}/kiosks', {
            params: { path: { orgId } },
            body: { name: text(form, 'name') ?? '', locationId: String(form.get('locationId')) },
          });
          const message = failure(result, 'Could not add the kiosk');
          if (message) return message;
          setPairing(result.data);
          kiosks.reload();
        }}
      >
        <Field label="Kiosk name" name="name" required maxLength={60} placeholder="Front door" />
        <Select label="Location" name="locationId">
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </Select>
      </Form>

      {pairing && <PairingDialog kiosk={pairing} onClose={closePairing} />}
      {renaming && (
        <RenameKiosk
          kiosk={renaming}
          onClose={() => setRenaming(undefined)}
          onSaved={() => {
            setRenaming(undefined);
            kiosks.reload();
          }}
        />
      )}
    </div>
  );
}

function PairingDialog({ kiosk, onClose }: { kiosk: KioskWithCode; onClose: () => void }) {
  const { timezone } = useStaff();
  return (
    <Modal title={`Pair ${kiosk.name}`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            On the tablet, open <span className="font-mono break-all">{window.location.origin}/kiosk</span>
          </li>
          <li>Enter this code:</li>
        </ol>
        <p data-testid="pairing-code" className="rounded-md border border-border bg-background py-4 text-center font-mono text-3xl font-semibold tracking-widest select-all">
          {kiosk.pairingCode}
        </p>
        <p className="text-muted">
          It works once, until {formatTime(kiosk.pairingExpiresAt, timezone)}. If someone is signed in to OpenJim in that browser, pairing signs them out, so that the tablet
          gives nobody access to the console.
        </p>
        <Button onClick={onClose}>Done</Button>
      </div>
    </Modal>
  );
}

function RenameKiosk({ kiosk, onClose, onSaved }: { kiosk: Kiosk; onClose: () => void; onSaved: () => void }) {
  const { orgId } = useStaff();
  return (
    <Modal title={`Rename ${kiosk.name}`} onClose={onClose}>
      <Form
        submit="Save name"
        onCancel={onClose}
        onSubmit={async (form) => {
          const result = await api.PATCH('/v1/orgs/{orgId}/kiosks/{kioskId}', {
            params: { path: { orgId, kioskId: kiosk.id } },
            body: { name: text(form, 'name') ?? '' },
          });
          const message = failure(result, 'Could not save the name');
          if (message) return message;
          onSaved();
        }}
      >
        <Field label="Kiosk name" name="name" required maxLength={60} defaultValue={kiosk.name} />
      </Form>
    </Modal>
  );
}

function Posters({ locations }: { locations: Location[] }) {
  const { orgId } = useStaff();
  return (
    <Card title="Check-in posters">
      <p className="mb-2 text-sm text-muted">Hang one up at each location. Members scan it, or enter the code printed on it, to check in with their phone.</p>
      <ul className="divide-y divide-border">
        {locations.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="font-medium">{l.name}</span>
            <span className="flex flex-wrap gap-2">
              <LinkButton small href={`/poster/${orgId}/${l.id}`}>
                Open poster
              </LinkButton>
              <ActionButton
                variant="danger"
                confirm={{
                  title: `Replace the code for ${l.name}?`,
                  body: 'Posters already printed for this location stop working at once. Use this when a photo of the poster is going around.',
                  action: 'Replace code',
                }}
                onAction={async () =>
                  failure(
                    await api.POST('/v1/orgs/{orgId}/locations/{locationId}/gym-code/replace', { params: { path: { orgId, locationId: l.id } } }),
                    'Could not replace the code',
                  )
                }
              >
                Replace code
              </ActionButton>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
