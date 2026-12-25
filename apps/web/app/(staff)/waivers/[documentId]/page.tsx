'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, failure, type Document, type Signature } from '@/lib/api';
import { usePersonNames } from '@/components/people';
import { formatDateTime, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Card, Checkbox, EmptyState, ErrorNote, Field, Form, LinkButton, LoadError, Loading, Notice, PageHeader, Table, Td, Textarea, Th } from '../../../ui';

export default function WaiverPage() {
  const { documentId } = useParams<{ documentId: string }>();
  const { orgId, can, timezone } = useStaff();
  const manage = can('document.manage');
  // The API has no single-document read, so the document comes from the list.
  const documents = useLoad<Document[]>(() => api.GET('/v1/orgs/{orgId}/documents', { params: { path: { orgId } } }), [orgId]);
  const signatures = useLoad<Signature[]>(
    manage ? () => api.GET('/v1/orgs/{orgId}/documents/{documentId}/signatures', { params: { path: { orgId, documentId } } }) : null,
    [orgId, documentId, manage],
  );
  const names = usePersonNames((signatures.data ?? []).map((s) => s.personId));

  if (!documents.data && documents.error) return <ErrorNote>{documents.error}</ErrorNote>;
  if (!documents.data) return <Loading />;
  const doc = documents.data.find((d) => d.id === documentId);
  if (!doc) {
    return (
      <>
        <PageHeader title="Waiver" actions={<LinkButton href="/waivers">Back to waivers</LinkButton>} />
        <ErrorNote>This waiver does not exist.</ErrorNote>
      </>
    );
  }

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/waivers" className="text-brand-ink underline">
          ← Waivers
        </Link>
      </p>
      <PageHeader
        title={doc.name}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>Version {doc.version}</span>
            {doc.required ? <Badge tone="info">Required</Badge> : <Badge>Optional</Badge>}
            {doc.active ? <Badge tone="good">Active</Badge> : <Badge>Inactive</Badge>}
          </span>
        }
      />
      <div className="space-y-6">
        <LoadError error={documents.error} onRetry={documents.reload} />
        {manage ? (
          <Card title="Edit">
            <EditForm key={doc.id} doc={doc} onSaved={documents.reload} />
          </Card>
        ) : (
          <Card title="Text">
            <div className="text-sm whitespace-pre-wrap">{doc.body}</div>
          </Card>
        )}

        {manage && (
          <Card title="Signatures">
            <ErrorNote>{signatures.error}</ErrorNote>
            {!signatures.data && !signatures.error && <Loading />}
            {signatures.data?.length === 0 && (
              <EmptyState title="Nobody has signed yet">
                Members sign in the app or on their member page. You can also record a signature made in person from a person’s Waivers tab.
              </EmptyState>
            )}
            {signatures.data && signatures.data.length > 0 && (
              <Table
                caption="Signatures"
                head={
                  <>
                    <Th>Person</Th>
                    <Th>Signed as</Th>
                    <Th>Version</Th>
                    <Th>When</Th>
                  </>
                }
              >
                {signatures.data.map((s) => (
                  <tr key={s.id}>
                    <Td>
                      {can('people.read') ? (
                        <Link href={`/people/${s.personId}`} className="text-brand-ink underline">
                          {names.get(s.personId) ?? 'View person'}
                        </Link>
                      ) : (
                        <span className="text-muted">Hidden</span>
                      )}
                    </Td>
                    <Td>
                      {s.signedName}
                      {s.byGuardian && <span className="block text-xs text-muted">As their guardian</span>}
                    </Td>
                    <Td>
                      v{s.version} {s.version === doc.version ? <Badge tone="good">Current</Badge> : <Badge tone="warn">Older version</Badge>}
                    </Td>
                    <Td className="whitespace-nowrap">{formatDateTime(s.signedAt, timezone)}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        )}
      </div>
    </>
  );
}

function EditForm({ doc, onSaved }: { doc: Document; onSaved: () => void }) {
  const { orgId } = useStaff();
  const [body, setBody] = useState(doc.body);
  const [saved, setSaved] = useState(false);
  const textChanged = body !== doc.body;
  return (
    <Form
      submit={textChanged ? `Publish version ${doc.version + 1}` : 'Save changes'}
      onSubmit={async (form) => {
        setSaved(false);
        if (body.trim() === '') return 'The text cannot be empty.';
        if (textChanged && form.get('confirmVersion') !== 'on') return 'Tick the box to confirm that everyone must sign again.';
        const result = await api.PATCH('/v1/orgs/{orgId}/documents/{documentId}', {
          params: { path: { orgId, documentId: doc.id } },
          body: {
            name: text(form, 'name') ?? '',
            required: form.get('required') === 'on',
            active: form.get('active') === 'on',
            ...(textChanged ? { body } : {}),
          },
        });
        const message = failure(result, 'Could not save the waiver');
        if (message) return message;
        setSaved(true);
        onSaved();
      }}
    >
      <Field label="Name" name="name" required maxLength={120} defaultValue={doc.name} />
      <Textarea label="Text" rows={12} maxLength={100000} value={body} onChange={(event) => setBody(event.target.value)} />
      {textChanged && (
        <Notice tone="warning">
          <p>
            <strong>Changing the text publishes version {doc.version + 1}.</strong> Everyone must sign again, and members who have only signed version{' '}
            {doc.version} cannot book or check in until they do{doc.required ? '' : ' (if this waiver is required)'}. Earlier versions and their signatures are
            kept.
          </p>
          <div className="mt-2">
            <Checkbox name="confirmVersion" label="Publish a new version that everyone must sign again" />
          </div>
        </Notice>
      )}
      <Checkbox name="required" defaultChecked={doc.required} label="Required" hint="Members must sign before they can book a class or check in." />
      <Checkbox name="active" defaultChecked={doc.active} label="Active" hint="Inactive waivers are not shown to members and do not block booking." />
      {saved && (
        <p role="status" className="text-sm font-medium text-success">
          Saved.
        </p>
      )}
    </Form>
  );
}
