'use client';

import { useState } from 'react';
import { api, failure, type CommerceConnection, type CommercePreview, type CommerceStatus, type Location, type OutsideLocation } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { CopyLine, Field, Form, LoadError, Loading, Select } from '../../../ui';

export type Till = CommerceStatus['available'][number];
export type Owner = CommerceConnection['owner'];

function Webhook({ till }: { till: Till }) {
  return (
    <div>
      <h3 className="text-sm font-medium">Webhook address</h3>
      <p className="mt-1 mb-2 text-sm text-muted">
        Register this address at {till.displayName} and subscribe it to {till.webhookEvents.join(' and ')}, so that changes there show up here at once. Without that they take up to a quarter of an
        hour.
      </p>
      <CopyLine value={till.webhookUrl} testId="webhook-url" />
    </div>
  );
}

export function Keys({ till, onCancel, onDone }: { till: Till; onCancel?: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  return (
    <Form
      className="max-w-lg space-y-4"
      submit="Save keys"
      busy="Checking…"
      {...(onCancel ? { onCancel } : {})}
      onSubmit={async (form) => {
        const credentials = Object.fromEntries(till.credentialFields.map((f) => [f.key, text(form, f.key) ?? '']));
        const result = await api.PUT('/v1/orgs/{orgId}/commerce/{provider}/keys', { params: { path: { orgId, provider: till.provider } }, body: { credentials } });
        const message = failure(result, 'Could not save the keys');
        if (message) return message;
        onDone();
      }}
    >
      <Webhook till={till} />
      <p className="text-sm text-muted">
        Enter this gym’s own keys. They are stored encrypted and can never be shown again. If you charge cards through {till.displayName} too, it uses the same ones.
      </p>
      {till.credentialFields.map((f) => (
        <Field key={f.key} label={f.label} name={f.key} type={f.secret ? 'password' : 'text'} autoComplete="off" autoCapitalize="off" spellCheck={false} required maxLength={500} hint={f.help} />
      ))}
    </Form>
  );
}

export function Settings({ till, connection, onCancel, onDone }: { till: Till; connection?: CommerceConnection; onCancel?: () => void; onDone: (status: CommerceStatus) => void }) {
  const { orgId } = useStaff();
  const path = { orgId };
  const own = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path } }), [orgId]);
  const outside = useLoad<OutsideLocation[]>(
    () => api.GET('/v1/orgs/{orgId}/commerce/{provider}/locations', { params: { path: { orgId, provider: till.provider } } }),
    [orgId, till.provider],
  );
  const [owner, setOwner] = useState<Owner | undefined>(connection?.owner);
  const [preview, setPreview] = useState<CommercePreview>();
  const failed = own.error ? own : outside.error ? outside : undefined;
  if (failed) return <LoadError error={failed.error} onRetry={failed.reload} />;
  if (!own.data || !outside.data) return <Loading />;
  if (!own.data.length) return <p className="text-sm">Stock is kept at a location. Add one in Settings first.</p>;
  const open = outside.data.filter((l) => l.active);
  // One on each side can only be the same.
  const obvious = own.data.length === 1 && open.length === 1 ? open[0]!.id : '';
  const paired = (l: Location) => (connection ? (connection.locations.find((c) => c.locationId === l.id)?.externalId ?? '') : obvious);
  const winner = (value: Owner, label: string, hint: string) => (
    <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm has-checked:border-brand-ink">
      <input type="radio" name="owner" value={value} required checked={owner === value} onChange={() => setOwner(value)} className="mt-0.5 h-4 w-4 shrink-0 accent-(--oj-brand)" />
      <span>
        <span className="font-medium">{label}</span>
        <span className="mt-0.5 block text-muted">{hint}</span>
      </span>
    </label>
  );

  return (
    <Form
      submit={!preview ? 'See what would change' : connection ? 'Save settings' : 'Connect'}
      busy={preview ? 'Saving…' : 'Comparing…'}
      {...(onCancel ? { onCancel } : {})}
      onSubmit={async (form) => {
        const locations = own.data!.flatMap((l) => {
          const externalId = text(form, `location-${l.id}`);
          return externalId ? [{ locationId: l.id, externalId }] : [];
        });
        if (!locations.length) return `Choose which of ${till.displayName}’s locations is yours.`;
        const body = { provider: till.provider, owner: owner!, locations };
        if (!preview) {
          const result = await api.POST('/v1/orgs/{orgId}/commerce/preview', { params: { path }, body });
          const message = failure(result, 'Could not compare');
          if (message) return message;
          setPreview(result.data);
          return;
        }
        const result = await api.PUT('/v1/orgs/{orgId}/commerce', { params: { path }, body });
        const message = failure(result, 'Could not connect');
        if (message) return message;
        onDone(result.data!);
      }}
    >
      {/* A different answer makes what was said about the first one untrue. */}
      <div className="space-y-4" onChange={() => setPreview(undefined)}>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Where do you keep products and stock?</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {winner(
              'outside',
              `In ${till.displayName}`,
              `Products, prices and deliveries are entered in ${till.displayName}. Products that are only there are added here.`,
            )}
            {winner('openjim', 'In OpenJim', `They are entered here, and changed back if someone changes them in ${till.displayName}. Products that are only here are added there.`)}
          </div>
          <p className="text-sm text-muted">What is sold or returned at either till comes off the stock on both sides, whichever you choose.</p>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          {own.data.map((l) => (
            <Select key={l.id} label={own.data!.length > 1 ? `${l.name} is` : `${l.name} in ${till.displayName}`} name={`location-${l.id}`} defaultValue={paired(l)}>
              <option value="">{own.data!.length > 1 ? `Not in ${till.displayName}` : 'Choose'}</option>
              {open.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          ))}
        </div>
        {!connection && <Webhook till={till} />}
      </div>
      {preview && <Preview preview={preview} owner={owner!} till={till} />}
    </Form>
  );
}

const SHOWN = 10;

function Names({ title, names }: { title: string; names: string[] }) {
  if (!names.length) return null;
  return (
    <div>
      <h4 className="font-medium">{title}</h4>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {names.slice(0, SHOWN).map((name, i) => (
          <li key={i}>{name}</li>
        ))}
        {names.length > SHOWN && <li>and {names.length - SHOWN} more</li>}
      </ul>
    </div>
  );
}

export const products = (n: number) => `${n} ${n === 1 ? 'product' : 'products'}`;

function Preview({ preview, owner, till }: { preview: CommercePreview; owner: Owner; till: Till }) {
  const { linked, created, changes, questions } = preview;
  const [following, there] = owner === 'outside' ? ['here', till.displayName] : [`in ${till.displayName}`, 'OpenJim'];
  return (
    <section aria-label="What would change" className="space-y-3 rounded-md border border-border bg-background p-3 text-sm">
      <h3 className="font-semibold">What would change</h3>
      <p>
        {linked === 0 ? 'No product was found on both sides.' : `${products(linked)} found on both sides.`}
        {linked + created.length > 0 && ` Stock ${following} is set to what ${there} says.`}
      </p>
      <Names title={`${products(created.length)} added ${following}`} names={created} />
      <Names title={`${products(changes.length)} changed ${following}`} names={changes} />
      <Names title={`${questions.length} left for you to decide afterwards`} names={questions} />
    </section>
  );
}
