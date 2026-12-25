'use client';

import { useState } from 'react';
import { api, failure, type CommerceConnection, type CommerceLink, type CommerceLogEntry, type CommerceStatus } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useLoad, useNewest, usePoll } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Details, EmptyState, ErrorNote, LoadError, Loading, Modal, Notice, PageHeader, Select, Table, Td, Th } from '../../../ui';
import { Keys, products, Settings, type Owner, type Till } from './setup';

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
