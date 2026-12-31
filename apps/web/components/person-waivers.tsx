'use client';

import { useState } from 'react';
import { api, failure, type Document, type Family, type Person, type Signature } from '@/lib/api';
import { formatDateTime, fullName, text } from '@/lib/format';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorNote, Field, Form, LinkButton, Loading, Modal, Select, Table, Td, Th } from '@/app/ui';
import { guardiansFor } from './family-data';

export function WaiversTab({ person, family }: { person: Person; family: Loaded<Family | null> }) {
  const { orgId, can } = useStaff();
  const [signing, setSigning] = useState<Document>();
  const documents = useLoad<Document[]>(() => api.GET('/v1/orgs/{orgId}/documents', { params: { path: { orgId } } }), [orgId]);
  const signatures = useLoad<Signature[]>(
    () => api.GET('/v1/orgs/{orgId}/people/{personId}/signatures', { params: { path: { orgId, personId: person.id } } }),
    [orgId, person.id],
  );
  const guardians = guardiansFor(family.data, person.id);
  const [guardianId, setGuardianId] = useState('');
  const guardian = guardians.find((g) => g.personId === guardianId) ?? guardians[0];
  const active = (documents.data ?? []).filter((d) => d.active);
  // What a guardian signed counts only for a child.
  const signedCurrent = (doc: Document) =>
    (signatures.data ?? []).some((s) => s.documentId === doc.id && s.version === doc.version && (!s.byGuardian || guardians.length > 0));

  return (
    <div className="space-y-6">
      <Card title="Waivers to sign">
        <ErrorNote>{documents.error ?? family.error}</ErrorNote>
        {!documents.data && !documents.error && <Loading />}
        {documents.data && active.length === 0 && (
          <EmptyState title="No active waivers" action={<LinkButton href="/waivers" variant="primary">Go to waivers</LinkButton>}>
            Create a waiver for members to sign.
          </EmptyState>
        )}
        {active.length > 0 && signatures.data && family.data !== undefined && (
          <ul className="divide-y divide-border">
            {active.map((doc) => (
              <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>
                  <span className="font-medium">{doc.name}</span> <span className="text-muted">v{doc.version}</span>{' '}
                  {doc.required ? <Badge tone="info">Required</Badge> : <Badge>Optional</Badge>}
                </span>
                <span className="flex items-center gap-2">
                  {signedCurrent(doc) ? (
                    <Badge tone="good">Signed</Badge>
                  ) : (
                    <>
                      <Badge tone="warn">Not signed</Badge>
                      {can('people.manage') && (
                        <Button small variant="secondary" onClick={() => setSigning(doc)}>
                          Record signature
                        </Button>
                      )}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <SignatureHistory person={person} signatures={signatures} />

      {signing && (
        <Modal title={`Record signature: ${signing.name}`} onClose={() => setSigning(undefined)} wide>
          <Form
            submit="Record signature"
            onCancel={() => setSigning(undefined)}
            onSubmit={async (form) => {
              const signedName = text(form, 'signedName') ?? '';
              if (signedName.length < 2) return 'Type the signer’s full name.';
              if (!form.get('witnessed')) return 'Confirm that you saw them sign.';
              const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/documents/{documentId}/sign', {
                params: { path: { orgId, personId: person.id, documentId: signing.id } },
                body: { signedName, version: signing.version, ...(guardian ? { guardianId: guardian.personId } : {}) },
              });
              const message = failure(result, 'Could not record the signature');
              if (message) {
                documents.reload();
                return message;
              }
              setSigning(undefined);
              signatures.reload();
            }}
          >
            <p className="text-sm text-muted">For a signature made in person, such as on a front-desk tablet. Your staff account is recorded with it.</p>
            <div className="max-h-56 overflow-y-auto rounded-md border border-border bg-sunken p-3 text-sm whitespace-pre-wrap">{signing.body}</div>
            {guardian && (
              <Select label={`Guardian who signs for ${person.firstName}`} value={guardian.personId} onChange={(event) => setGuardianId(event.target.value)}>
                {guardians.map((g) => (
                  <option key={g.personId} value={g.personId}>
                    {fullName(g)}
                  </option>
                ))}
              </Select>
            )}
            <Field key={guardian?.personId} label="Signer’s full name" name="signedName" required minLength={2} maxLength={160} defaultValue={fullName(guardian ?? person)} />
            <Checkbox name="witnessed" label={`I saw ${(guardian ?? person).firstName} read and sign version ${signing.version} of this document`} />
          </Form>
        </Modal>
      )}
    </div>
  );
}

function SignatureHistory({ person, signatures }: { person: Person; signatures: Loaded<Signature[]> }) {
  const { timezone } = useStaff();
  return (
    <Card title="Signature history">
      <ErrorNote>{signatures.error}</ErrorNote>
      {!signatures.data && !signatures.error && <Loading />}
      {signatures.data?.length === 0 && <p className="text-sm text-muted">{person.firstName} has not signed anything yet.</p>}
      {signatures.data && signatures.data.length > 0 && (
        <Table
          caption="Signed documents"
          head={
            <>
              <Th>Document</Th>
              <Th>Version</Th>
              <Th>Signed as</Th>
              <Th>When</Th>
            </>
          }
        >
          {signatures.data.map((s) => (
            <tr key={s.id}>
              <Td>{s.documentName}</Td>
              <Td>v{s.version}</Td>
              <Td>
                {s.signedName}
                {s.byGuardian && <span className="block text-xs text-muted">As guardian of {s.personName}</span>}
              </Td>
              <Td className="whitespace-nowrap">{formatDateTime(s.signedAt, timezone)}</Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
