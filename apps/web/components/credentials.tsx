'use client';

import { useState } from 'react';
import { api, failure, type CheckinCredential, type CreatedCheckinCredential, type Person } from '@/lib/api';
import { formatDate, formatDateTime, fullName, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Field, Form, LoadError, Loading, Modal, Select } from '@/app/ui';
import { oneOf } from './choice';
import { QrCode } from './qr';

const kinds: Record<CheckinCredential['kind'], string> = { qr: 'App or member page', card_code: 'Card or key tag', nfc: 'NFC tag' };

/** The cards and tags a person checks in with, and the devices that show codes for them. */
export function CredentialsCard({ person }: { person: Person }) {
  const { orgId, timezone } = useStaff();
  const path = { orgId, personId: person.id };
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState<CreatedCheckinCredential>();
  const list = useLoad<CheckinCredential[]>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/checkin-credentials', { params: { path } }), [orgId, person.id]);

  return (
    <Card
      title="Cards, tags and devices"
      actions={
        <Button small onClick={() => setAdding(true)}>
          Add a card or tag
        </Button>
      }
    >
      <LoadError error={list.error} onRetry={list.reload} />
      {!list.data && !list.error && <Loading />}
      {list.data?.length === 0 && (
        <p className="text-sm text-muted">{person.firstName} has no card or tag, and has not opened the check-in code in the app yet.</p>
      )}
      {list.data && list.data.length > 0 && (
        <ul aria-label="Cards, tags and devices" className="divide-y divide-border">
          {list.data.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>
                <span className="font-medium">{c.label ?? kinds[c.kind]}</span> {c.status === 'revoked' && <Badge tone="bad">Revoked</Badge>}
                <span className="block text-xs text-muted">
                  {c.label && `${kinds[c.kind]} · `}Added {formatDate(c.createdAt, timezone)} · {c.lastUsedAt ? `last used ${formatDateTime(c.lastUsedAt, timezone)}` : 'never used'}
                </span>
              </span>
              {c.status === 'active' && (
                <ActionButton
                  variant="danger"
                  confirm={{
                    title: c.kind === 'qr' ? 'Stop check-in codes on this device?' : 'Revoke this card or tag?',
                    body:
                      c.kind === 'qr'
                        ? `Codes from this device are refused from now on. ${person.firstName} gets new ones by signing out and in again. If the phone was stolen, they should also reset their password.`
                        : 'It is refused everywhere from now on. It can then be given to someone else.',
                    action: 'Revoke',
                  }}
                  onAction={async () => {
                    const result = await api.DELETE('/v1/orgs/{orgId}/checkin-credentials/{credentialId}', { params: { path: { orgId, credentialId: c.id } } });
                    const message = failure(result, 'Could not revoke it');
                    if (message) return message;
                    list.reload();
                  }}
                >
                  Revoke
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      )}

      {adding && (
        <AddCredential
          person={person}
          onClose={() => setAdding(false)}
          onAdded={(created) => {
            setAdding(false);
            list.reload();
            if (created?.value) setMade(created);
          }}
        />
      )}
      {made?.value && (
        <Modal title="New card number" onClose={() => setMade(undefined)}>
          <div className="space-y-4 text-sm">
            <p>Print this on {fullName(person)}’s card now. It cannot be shown again.</p>
            <div className="mx-auto w-48">
              <QrCode text={made.value} label={`QR code for ${made.value}`} />
              <p data-testid="card-number" className="mt-2 text-center font-mono text-lg tracking-wider select-all">
                {made.value}
              </p>
            </div>
            <Button onClick={() => setMade(undefined)}>Done</Button>
          </div>
        </Modal>
      )}
    </Card>
  );
}

function AddCredential({ person, onClose, onAdded }: { person: Person; onClose: () => void; onAdded: (created: CreatedCheckinCredential | undefined) => void }) {
  const { orgId } = useStaff();
  const path = { orgId, personId: person.id };
  const [kind, setKind] = useState<'card_code' | 'nfc'>('card_code');
  const nfc = kind === 'nfc';
  return (
    <Modal title={`Add a card or tag for ${person.firstName}`} onClose={onClose}>
      <Form
        submit="Add"
        busy="Adding…"
        onCancel={onClose}
        onSubmit={async (form) => {
          const value = text(form, 'value');
          const label = text(form, 'label');
          const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/checkin-credentials', {
            params: { path },
            body: { kind, ...(value ? { value } : {}), ...(label ? { label } : {}) },
          });
          const message = failure(result, 'Could not add it');
          if (message) return message;
          onAdded(result.data);
        }}
      >
        <Select label="Kind" value={kind} onChange={(event) => setKind(oneOf(['card_code', 'nfc'], event.target.value) ?? kind)}>
          <option value="card_code">Card or key tag with a bar code or QR code</option>
          <option value="nfc">NFC tag or fob</option>
        </Select>
        <Field
          key={kind}
          label="Number"
          name="value"
          autoFocus
          autoComplete="off"
          maxLength={128}
          required={nfc}
          hint={
            nfc
              ? 'Click here and hold the tag to a reader that types like a keyboard, or type the number. Use the same reader model as at the door: they do not all write numbers the same way.'
              : 'Click here and scan the card, or type its number. Leave empty to have a number made up for a card you print yourself.'
          }
        />
        <Field label="Label (optional)" name="label" autoComplete="off" maxLength={60} placeholder="Blue key tag" />
      </Form>
    </Modal>
  );
}
