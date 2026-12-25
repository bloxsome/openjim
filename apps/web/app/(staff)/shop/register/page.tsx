'use client';

import { useState } from 'react';
import {
  api,
  failure,
  type CommerceConnection,
  type CommerceLink,
  type CommerceLogEntry,
  type CommercePreview,
  type CommerceStatus,
  type Location,
  type OutsideLocation,
} from '@/lib/api';
import { formatDateTime, text } from '@/lib/format';
import { useLoad, useNewest, usePoll } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, CopyLine, Details, EmptyState, ErrorNote, Field, Form, LoadError, Loading, Modal, Notice, PageHeader, Select, Table, Td, Th } from '../../../ui';

type Till = CommerceStatus['available'][number];
type Owner = CommerceConnection['owner'];

export default function RegisterPage() {
  const { orgId, can } = useStaff();
  const allowed = can('payments.configure');
  const status = useLoad<CommerceStatus>(() => api.GET('/v1/orgs/{orgId}/commerce', { params: { path: { orgId } } }), [orgId]);
  const [dialog, setDialog] = useState<'settings' | 'keys'>();
  const { data } = status;
  usePoll(!!data?.connection?.busy, status);

  if (!data) return status.error ? <LoadError error={status.error} onRetry={status.reload} /> : <Loading />;
  const { connection } = data;
  const till = data.available.find((a) => (connection ? a.provider === connection.provider : a.keysStored)) ?? data.available[0];
  if (!till) return <EmptyState title="No other register can be connected">This server has none installed.</EmptyState>;
  const done = (answer?: CommerceStatus) => {
    setDialog(undefined);
    if (answer) status.set(answer);
    else status.reload();
  };

  return (
    <>
      <PageHeader title={till.displayName} subtitle={`Keep products and stock alike when you sell at ${till.displayName}’s register as well as here.`} />
      <div className="space-y-6">
        <LoadError error={status.error} onRetry={status.reload} />
        {connection ? (
          <>
            <Connected connection={connection} onEdit={allowed ? setDialog : undefined} hasKeys={till.credentialFields.length > 0} onChanged={status.reload} />
            <Problems till={till} connection={connection} onChanged={status.reload} />
            <Log connection={connection} />
            <Links till={till} connection={connection} onChanged={status.reload} />
          </>
        ) : !allowed ? (
          <Notice>Nothing is connected. Someone who may configure payment providers can do that here.</Notice>
        ) : till.keysStored ? (
          <Card title="Connect">
            <Settings till={till} onDone={done} />
          </Card>
        ) : (
          <Card title={`Your ${till.displayName} keys`}>
            <Keys till={till} onDone={done} />
          </Card>
        )}
      </div>
      {dialog === 'settings' && (
        <Modal wide title="Change settings" onClose={() => setDialog(undefined)}>
          <Settings till={till} connection={connection!} onCancel={() => setDialog(undefined)} onDone={done} />
        </Modal>
      )}
      {dialog === 'keys' && (
        <Modal title={`Replace the ${till.displayName} keys`} onClose={() => setDialog(undefined)}>
          <Keys till={till} onCancel={() => setDialog(undefined)} onDone={done} />
        </Modal>
      )}
    </>
  );
}

// Setting it up ------------------------------------------------------------------------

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

function Keys({ till, onCancel, onDone }: { till: Till; onCancel?: () => void; onDone: () => void }) {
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

function Settings({ till, connection, onCancel, onDone }: { till: Till; connection?: CommerceConnection; onCancel?: () => void; onDone: (status: CommerceStatus) => void }) {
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
    <label className="flex items-start gap-2 rounded-control border border-border p-3 text-sm has-checked:border-brand">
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

const products = (n: number) => `${n} ${n === 1 ? 'product' : 'products'}`;

function Preview({ preview, owner, till }: { preview: CommercePreview; owner: Owner; till: Till }) {
  const { linked, created, changes, questions } = preview;
  const [following, there] = owner === 'outside' ? ['here', till.displayName] : [`in ${till.displayName}`, 'OpenJim'];
  return (
    <section aria-label="What would change" className="space-y-3 rounded-control border border-border bg-background p-3 text-sm">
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

// Once it is connected --------------------------------------------------------------------

function Connected({ connection, hasKeys, onEdit, onChanged }: { connection: CommerceConnection; hasKeys: boolean; onEdit: ((dialog: 'settings' | 'keys') => void) | undefined; onChanged: () => void }) {
  const { orgId, timezone } = useStaff();
  const path = { orgId };
  const { displayName, busy, lastSyncedAt, nextAttemptAt } = connection;
  return (
    <Card
      title="Connection"
      actions={
        <>
          <ActionButton
            onAction={async () => {
              const result = await api.POST('/v1/orgs/{orgId}/commerce/sync', { params: { path } });
              const message = failure(result, 'Could not start');
              if (message) return message;
              onChanged();
            }}
          >
            Compare now
          </ActionButton>
          {onEdit && (
            <>
              <Button small variant="secondary" onClick={() => onEdit('settings')}>
                Change settings
              </Button>
              {hasKeys && (
                <Button small variant="secondary" onClick={() => onEdit('keys')}>
                  Replace keys
                </Button>
              )}
              <ActionButton
                variant="danger"
                confirm={{
                  title: `Disconnect ${displayName}?`,
                  body: 'Products and stock stay as they are on both sides, and from then on each side goes its own way. What is linked with what, and the activity below, are forgotten.',
                  action: 'Disconnect',
                }}
                onAction={async () => {
                  const result = await api.DELETE('/v1/orgs/{orgId}/commerce', { params: { path } });
                  const message = failure(result, 'Could not disconnect');
                  if (message) return message;
                  onChanged();
                }}
              >
                Disconnect
              </ActionButton>
            </>
          )}
        </>
      }
    >
      <Details
        items={[
          ['Products and stock are kept', connection.owner === 'outside' ? `In ${displayName}` : 'In OpenJim'],
          ['Kept alike', products(connection.linked)],
          ['Last compared', busy ? <span role="status">Comparing…</span> : lastSyncedAt ? formatDateTime(lastSyncedAt, timezone) : 'Not yet'],
          [`Locations in ${displayName}`, connection.locations.map((l) => l.externalName).join(', ')],
        ]}
      />
      {nextAttemptAt && !busy && (
        <div className="mt-4">
          <Notice tone="warning">The last attempt did not work. The next one is at {formatDateTime(nextAttemptAt, timezone)}.</Notice>
        </div>
      )}
    </Card>
  );
}

const logOf = (orgId: string, show: 'all' | 'open') => (limit: number, offset: number) => api.GET('/v1/orgs/{orgId}/commerce/log', { params: { path: { orgId }, query: { show, limit, offset } } });

/** Read again when a comparison ends. */
const newsOf = ({ busy, lastSyncedAt, problems }: CommerceConnection) => [busy, lastSyncedAt, problems];

function Problems({ till, connection, onChanged }: { till: Till; connection: CommerceConnection; onChanged: () => void }) {
  const { orgId } = useStaff();
  const problems = useNewest<CommerceLogEntry>(logOf(orgId, 'open'), [orgId, ...newsOf(connection)]);
  if (!problems.rows.length && !problems.error) return null;
  return (
    <Card title="Needs you">
      <ErrorNote>{problems.error}</ErrorNote>
      <ul aria-label="Needs you" className="divide-y divide-border">
        {problems.rows.map((entry) => (
          <Problem
            key={entry.id}
            entry={entry}
            till={till}
            owner={connection.owner}
            onChanged={() => {
              problems.reload();
              onChanged();
            }}
          />
        ))}
      </ul>
      {problems.more && (
        <Button small variant="secondary" onClick={problems.loadMore}>
          Load more
        </Button>
      )}
    </Card>
  );
}

function Problem({ entry, till, owner, onChanged }: { entry: CommerceLogEntry; till: Till; owner: Owner; onChanged: () => void }) {
  const { orgId } = useStaff();
  const { actions, candidates } = entry.problem!;
  const [candidateId, setCandidateId] = useState(candidates[0]?.id ?? '');
  const settle = (body: { action: 'link'; candidateId: string } | { action: 'create' | 'exclude' }) => async () => {
    const result = await api.POST('/v1/orgs/{orgId}/commerce/log/{entryId}/resolve', { params: { path: { orgId, entryId: entry.id } }, body });
    const message = failure(result, 'Could not settle this');
    if (message) return message;
    onChanged();
  };
  return (
    <li className="space-y-3 py-4 text-sm first:pt-0 last:pb-0">
      <p>{entry.message}</p>
      {actions.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          {actions.includes('link') && candidates.length > 0 && (
            <>
              <div className="w-full sm:w-64">
                <Select label="It is the same as" value={candidateId} onChange={(event) => setCandidateId(event.target.value)}>
                  {candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </div>
              <ActionButton small={false} variant="primary" onAction={settle({ action: 'link', candidateId })}>
                Link them
              </ActionButton>
            </>
          )}
          {actions.includes('create') && (
            <ActionButton small={false} onAction={settle({ action: 'create' })}>
              {owner === 'outside' ? 'Add it here as new' : `Add it to ${till.displayName}`}
            </ActionButton>
          )}
          {actions.includes('exclude') && (
            <ActionButton small={false} onAction={settle({ action: 'exclude' })}>
              Leave it out
            </ActionButton>
          )}
        </div>
      )}
    </li>
  );
}

function Log({ connection }: { connection: CommerceConnection }) {
  const { orgId, timezone } = useStaff();
  const log = useNewest<CommerceLogEntry>(logOf(orgId, 'all'), [orgId, ...newsOf(connection)]);
  return (
    <Card title="Activity">
      <ErrorNote>{log.error}</ErrorNote>
      {!log.data && !log.error && <Loading />}
      {log.data?.length === 0 && <p className="text-sm text-muted">Nothing has been changed yet.</p>}
      {log.rows.length > 0 && (
        <ul aria-label="Activity" className="divide-y divide-border">
          {log.rows.map(({ id, createdAt, message, problem }) => (
            <li key={id} className="py-3 text-sm first:pt-0 last:pb-0 sm:flex sm:gap-6">
              <p className="shrink-0 text-xs text-muted sm:w-40 sm:text-sm">{formatDateTime(createdAt, timezone)}</p>
              <div className="min-w-0 break-words">
                {message}
                {problem && (
                  <p className="mt-1 text-xs text-muted">
                    {problem.resolvedAt ? (
                      `Settled ${formatDateTime(problem.resolvedAt, timezone)}${problem.resolvedBy ? ` by ${problem.resolvedBy}` : ''}`
                    ) : (
                      <Badge tone="warn">Needs you</Badge>
                    )}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {log.more && (
        <div className="mt-4">
          <Button small variant="secondary" disabled={log.loading} onClick={log.loadMore}>
            Load more
          </Button>
        </div>
      )}
    </Card>
  );
}

function Links({ till, connection, onChanged }: { till: Till; connection: CommerceConnection; onChanged: () => void }) {
  const { orgId } = useStaff();
  const links = useLoad<CommerceLink[]>(() => api.GET('/v1/orgs/{orgId}/commerce/links', { params: { path: { orgId } } }), [orgId, ...newsOf(connection)]);
  const set = (linkId: string, excluded: boolean) => async () => {
    const result = await api.PUT('/v1/orgs/{orgId}/commerce/links/{linkId}', { params: { path: { orgId, linkId } }, body: { excluded } });
    const message = failure(result, 'Could not change this');
    if (message) return message;
    links.reload();
    onChanged();
  };
  if (!links.data?.length && !links.error) return null;
  return (
    <Card title="Products">
      <ErrorNote>{links.error}</ErrorNote>
      {!!links.data?.length && (
        <Table
          caption="Products"
          head={
            <>
              <Th>Here</Th>
              <Th>In {till.displayName}</Th>
              <Th>Actions</Th>
            </>
          }
        >
          {links.data.map((l) => (
            <tr key={l.id}>
              <Td>{l.product?.name ?? '—'}</Td>
              <Td>{l.state !== 'create' && l.name} {l.state === 'excluded' && <Badge>Left out</Badge>}
                {l.state === 'create' && <Badge tone="info">Being added</Badge>}</Td>
              <Td>
                {l.state === 'excluded' ? (
                  <ActionButton onAction={set(l.id, false)}>Take it in again</ActionButton>
                ) : (
                  <ActionButton
                    confirm={{
                      title: `Leave out ${l.name}?`,
                      body: `It stays as it is on both sides, and is no longer kept alike. Selling it at one till then no longer changes the stock at the other.`,
                      action: 'Leave it out',
                    }}
                    onAction={set(l.id, true)}
                  >
                    Leave it out
                  </ActionButton>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
