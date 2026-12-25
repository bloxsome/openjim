'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, failure, type Document } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, EmptyState, ErrorNote, Field, Form, Loading, Modal, PageHeader, Table, Td, Textarea, Th } from '../../ui';

export default function WaiversPage() {
  const { orgId, can } = useStaff();
  const manage = can('document.manage');
  const [creating, setCreating] = useState(false);
  const documents = useLoad<Document[]>(() => api.GET('/v1/orgs/{orgId}/documents', { params: { path: { orgId } } }), [orgId]);

  const patch = (doc: Document, body: { active?: boolean; required?: boolean }) => async () => {
    const result = await api.PATCH('/v1/orgs/{orgId}/documents/{documentId}', { params: { path: { orgId, documentId: doc.id } }, body });
    const message = failure(result, 'Could not update the waiver');
    if (message) return message;
    documents.reload();
  };

  return (
    <>
      <PageHeader
        title="Waivers"
        subtitle="Documents members sign before they book or check in"
        actions={manage && <Button onClick={() => setCreating(true)}>New waiver</Button>}
      />
      <Card>
        <ErrorNote>{documents.error}</ErrorNote>
        {!documents.data && !documents.error && <Loading />}
        {documents.data?.length === 0 && (
          <EmptyState title="No waivers yet" action={manage ? <Button onClick={() => setCreating(true)}>New waiver</Button> : undefined}>
            Add your liability waiver or house rules. Members must sign every required waiver before they can book a class or check in.
          </EmptyState>
        )}
        {documents.data && documents.data.length > 0 && (
          <Table
            caption="Waivers"
            head={
              <>
                <Th>Document</Th>
                <Th>Version</Th>
                <Th>Signing</Th>
                <Th>Status</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </>
            }
          >
            {documents.data.map((doc) => (
              <tr key={doc.id}>
                <Td>
                  {manage ? (
                    <Link href={`/waivers/${doc.id}`} className="font-medium text-brand-ink underline">
                      {doc.name}
                    </Link>
                  ) : (
                    <span className="font-medium">{doc.name}</span>
                  )}
                </Td>
                <Td>v{doc.version}</Td>
                <Td>{doc.required ? <Badge tone="info">Required</Badge> : <Badge>Optional</Badge>}</Td>
                <Td>{doc.active ? <Badge tone="good">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                <Td>
                  {manage && (
                    <span className="flex flex-wrap gap-2">
                      <ActionButton
                        confirm={
                          doc.required
                            ? undefined
                            : {
                                title: `Require ${doc.name}?`,
                                body: 'Members who have not signed the current version will be unable to book or check in until they do.',
                                action: 'Make required',
                              }
                        }
                        onAction={patch(doc, { required: !doc.required })}
                      >
                        {doc.required ? 'Make optional' : 'Make required'}
                      </ActionButton>
                      <ActionButton
                        confirm={
                          doc.active
                            ? {
                                title: `Deactivate ${doc.name}?`,
                                body: 'Members are no longer asked to sign it and it no longer blocks booking. Existing signatures are kept.',
                                action: 'Deactivate',
                              }
                            : undefined
                        }
                        onAction={patch(doc, { active: !doc.active })}
                      >
                        {doc.active ? 'Deactivate' : 'Activate'}
                      </ActionButton>
                    </span>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {creating && (
        <NewWaiverDialog
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            documents.reload();
          }}
        />
      )}
    </>
  );
}

function NewWaiverDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { orgId } = useStaff();
  return (
    <Modal title="New waiver" onClose={onClose} wide>
      <Form
        submit="Create waiver"
        busy="Creating…"
        onCancel={onClose}
        onSubmit={async (form) => {
          const body = String(form.get('body') ?? '');
          if (body.trim() === '') return 'Write the text members will read and sign.';
          const result = await api.POST('/v1/orgs/{orgId}/documents', {
            params: { path: { orgId } },
            body: { name: text(form, 'name') ?? '', body, required: form.get('required') === 'on' },
          });
          const message = failure(result, 'Could not create the waiver');
          if (message) return message;
          onCreated();
        }}
      >
        <Field label="Name" name="name" required maxLength={120} placeholder="e.g. Liability waiver" />
        <Textarea label="Text" name="body" required rows={10} maxLength={100000} hint="Plain text. Members see it exactly as written." />
        <Checkbox name="required" defaultChecked label="Required" hint="Members must sign before they can book a class or check in." />
      </Form>
    </Modal>
  );
}
