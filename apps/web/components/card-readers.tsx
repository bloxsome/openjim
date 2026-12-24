'use client';

import { useState } from 'react';
import { api, failure, type CardReaders, type Location } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, ErrorNote, Field, Form, Modal, Notice, Select } from '@/app/ui';

/** The readers cards are held to at the till. Only there when the payment provider in use can drive one. */
export function CardReadersCard() {
  const { org, orgId, can } = useStaff();
  const allowed = can('retail.manage');
  const [connecting, setConnecting] = useState(false);
  const readers = useLoad<CardReaders>(allowed ? () => api.GET('/v1/orgs/{orgId}/card-readers', { params: { path: { orgId } } }) : null, [
    orgId,
    allowed,
    org.paymentProvider,
  ]);
  if (!allowed || (!readers.data?.supported && !readers.error)) return null;
  return (
    <Card
      title="Card readers"
      actions={
        readers.data && (
          <Button small variant="secondary" onClick={() => setConnecting(true)}>
            Connect a reader
          </Button>
        )
      }
    >
      <ErrorNote>{readers.error}</ErrorNote>
      {readers.data?.readers.length === 0 && <p className="text-sm text-muted">Connect a reader to take cards in person at the till.</p>}
      {!!readers.data?.readers.length && (
        <ul aria-label="Card readers" className="divide-y divide-border">
          {readers.data.readers.map((reader) => (
            <li key={reader.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{reader.label}</span>{' '}
                {reader.online === null ? <Badge>Not known</Badge> : reader.online ? <Badge tone="good">Online</Badge> : <Badge tone="warn">Offline</Badge>}
                <span className="block text-sm text-muted">{reader.location.name}</span>
              </span>
              <ActionButton
                variant="danger"
                confirm={{
                  title: `Disconnect ${reader.label}?`,
                  body: 'The till no longer offers it. It can be connected again at any time, without a new code.',
                  action: 'Disconnect',
                }}
                onAction={async () => {
                  const result = await api.DELETE('/v1/orgs/{orgId}/card-readers/{readerId}', { params: { path: { orgId, readerId: reader.id } } });
                  const message = failure(result, 'Could not disconnect the reader');
                  if (message) return message;
                  readers.reload();
                }}
              >
                Disconnect
              </ActionButton>
            </li>
          ))}
        </ul>
      )}
      {connecting && readers.data && (
        <Modal title="Connect a card reader" onClose={() => setConnecting(false)}>
          <ConnectForm
            available={readers.data.available}
            onCancel={() => setConnecting(false)}
            onDone={(now) => {
              readers.set(now);
              setConnecting(false);
            }}
          />
        </Modal>
      )}
    </Card>
  );
}

function ConnectForm({ available, onCancel, onDone }: { available: CardReaders['available']; onCancel: () => void; onDone: (readers: CardReaders) => void }) {
  const { org, orgId } = useStaff();
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const [known, setKnown] = useState('');
  return (
    <Form
      submit="Connect"
      busy="Connecting…"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const locationId = text(form, 'locationId');
        if (!locationId) return 'Add a location first, under Locations.';
        const result = await api.POST('/v1/orgs/{orgId}/card-readers', {
          params: { path: { orgId } },
          body: { locationId, label: text(form, 'label') ?? '', reader: known ? { providerReaderId: known } : { registrationCode: text(form, 'code') ?? '' } },
        });
        const message = failure(result, 'Could not connect the reader');
        if (message) return message;
        onDone(result.data!);
      }}
    >
      {org.paymentProvider === 'fake' && (
        <Notice tone="warning">
          <strong>Test readers.</strong> No real card is involved. The code <code>fake-reader-ok</code> takes any card, <code>fake-reader-decline</code> none, and{' '}
          <code>fake-reader-wait</code> waits until you cancel.
        </Notice>
      )}
      {available.length > 0 && (
        <Select label="Reader" value={known} onChange={(event) => setKnown(event.target.value)}>
          <option value="">A new reader</option>
          {available.map((r) => (
            <option key={r.providerReaderId} value={r.providerReaderId}>
              {r.label}
            </option>
          ))}
        </Select>
      )}
      {!known && <Field label="Registration code" name="code" required maxLength={200} autoComplete="off" hint="The reader shows it on its screen when you choose to pair it in its settings" />}
      <Field label="Name" name="label" required maxLength={60} placeholder="e.g. Front desk" hint="What the till calls it" />
      <Select label="Location" name="locationId">
        {(locations.data ?? []).map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </Select>
    </Form>
  );
}
