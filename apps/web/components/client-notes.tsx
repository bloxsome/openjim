'use client';

import { useState } from 'react';
import { api, errorCode, failure, newRequestId, type ClientNote } from '@/lib/api';
import { formatDateTime, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Button, Card, ErrorNote, Form, Loading, Textarea } from '@/app/ui';

/** What a coach keeps for themself about a client. */
export function ClientNotes({ personId }: { personId: string }) {
  const { orgId, timezone } = useStaff();
  const path = { orgId, personId };
  const notes = useLoad<ClientNote[]>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/client-notes', { params: { path } }), [orgId, personId]);
  const [requestId, setRequestId] = useState(newRequestId);
  const [editing, setEditing] = useState<string>();
  return (
    <Card title="My private notes">
      <p className="mb-4 text-sm text-muted">Only you can read what you write here. Not the client, not other staff, not the owner.</p>
      <Form
        submit="Add note"
        resetOnSuccess
        onSubmit={async (form) => {
          const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/client-notes', { params: { path }, body: { requestId, body: text(form, 'body') ?? '' } });
          const message = failure(result, 'Could not save the note');
          // There is no form to close here: the first version appears in the list below, and what is sent after that is another note.
          if (errorCode(result.error) === 'already_sent') {
            setRequestId(newRequestId());
            notes.reload();
            return 'This note was already saved as you first wrote it. Look at it below, and change it there.';
          }
          if (message) return message;
          setRequestId(newRequestId());
          notes.reload();
        }}
      >
        <Textarea label="New note" name="body" rows={3} required maxLength={5000} />
      </Form>
      <ErrorNote>{notes.error}</ErrorNote>
      {!notes.data && !notes.error && <Loading />}
      {!!notes.data?.length && (
        <ul aria-label="My private notes" className="mt-4 divide-y divide-border border-t border-border">
          {notes.data.map((note) => (
            <li key={note.id} className="space-y-2 py-3 text-sm">
              <p className="text-xs text-muted">{formatDateTime(note.createdAt, timezone)}</p>
              {editing === note.id ? (
                <Form
                  submit="Save"
                  onCancel={() => setEditing(undefined)}
                  onSubmit={async (form) => {
                    const result = await api.PATCH('/v1/orgs/{orgId}/people/{personId}/client-notes/{noteId}', {
                      params: { path: { ...path, noteId: note.id } },
                      body: { body: text(form, 'body') ?? '' },
                    });
                    const message = failure(result, 'Could not save the note');
                    if (message) return message;
                    setEditing(undefined);
                    notes.reload();
                  }}
                >
                  <Textarea label="Note" name="body" rows={3} required maxLength={5000} defaultValue={note.body} />
                </Form>
              ) : (
                <>
                  <p className="break-words whitespace-pre-wrap">{note.body}</p>
                  <div className="flex gap-2">
                    <Button small variant="secondary" onClick={() => setEditing(note.id)}>
                      Edit
                    </Button>
                    <ActionButton
                      variant="danger"
                      confirm={{ title: 'Delete this note?', body: 'It cannot be brought back.', action: 'Delete note' }}
                      onAction={async () => {
                        const result = await api.DELETE('/v1/orgs/{orgId}/people/{personId}/client-notes/{noteId}', { params: { path: { ...path, noteId: note.id } } });
                        const message = failure(result, 'Could not delete the note');
                        if (message) return message;
                        notes.reload();
                      }}
                    >
                      Delete
                    </ActionButton>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
