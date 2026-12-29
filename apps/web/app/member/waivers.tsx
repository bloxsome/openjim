'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, failure, type MyDocument } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { Badge, Card, ErrorNote, Field, Form } from '../ui';

/** The gym's documents: what is signed, and what is yet to be. Nothing at gyms without any. */
export function Waivers() {
  const { orgId } = useMembership();
  const documents = useMyDocuments(orgId);
  const unsigned = documents.data?.filter((d) => !d.signed) ?? [];
  if (!documents.error && !documents.data?.length) return null;
  return (
    <Card title="Waivers" id="waivers">
      <ErrorNote>{documents.error}</ErrorNote>
      {documents.data && (unsigned.length > 0 ? <ToSign documents={unsigned} onSigned={documents.reload} /> : <AllSigned documents={documents.data} />)}
    </Card>
  );
}

/**
 * What has to be signed before booking, to lead the page people book on. It stays there until the visit ends, so that signing
 * shows its result in place. Documents that nobody has to sign only get a line: they would lead the page for good.
 */
export function WaiversToBook() {
  const { orgId } = useMembership();
  const documents = useMyDocuments(orgId);
  const unsigned = documents.data?.filter((d) => !d.signed) ?? [];
  const required = unsigned.filter((d) => d.required);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (required.length > 0) setAsked(true);
  }, [required.length]);

  if (documents.error) return <ErrorNote>{documents.error}</ErrorNote>;
  if (required.length > 0) {
    return (
      <Card title="Waivers">
        <ToSign documents={required} onSigned={documents.reload} />
      </Card>
    );
  }
  if (unsigned.length > 0) {
    return (
      <p className="text-sm text-muted">
        The gym also has {unsigned.map((d) => `“${d.name}”`).join(', ')} for you to read.{' '}
        <Link href="/member/profile#waivers" className="font-semibold text-brand-ink underline">
          Read and sign
        </Link>
      </p>
    );
  }
  return asked && documents.data ? (
    <Card title="Waivers">
      <AllSigned documents={documents.data} />
    </Card>
  ) : null;
}

const useMyDocuments = (orgId: string) => useLoad<MyDocument[]>(() => api.GET('/v1/my/orgs/{orgId}/documents', { params: { path: { orgId } } }), [orgId]);

const AllSigned = ({ documents }: { documents: MyDocument[] }) => (
  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
    <Badge tone="good">All signed</Badge> <span className="text-muted">{documents.map((d) => d.name).join(', ')}</span>
  </p>
);

function ToSign({ documents, onSigned }: { documents: MyDocument[]; onSigned: () => void }) {
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">Read and sign {documents.some((d) => d.required) ? 'before you book a class' : 'these documents'}.</p>
      {documents.map((doc) => (
        <SignWaiver key={`${doc.id}:${doc.version}`} doc={doc} onSigned={onSigned} />
      ))}
    </div>
  );
}

function SignWaiver({ doc, onSigned }: { doc: MyDocument; onSigned: () => void }) {
  const { orgId, child } = useMembership();
  return (
    <section aria-label={doc.name}>
      <h3 className="font-semibold">
        {doc.name} {doc.required ? <Badge tone="warn">Required</Badge> : <Badge>Optional</Badge>}
      </h3>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- long text scrolls in here, also for those who use the keyboard */}
      <div tabIndex={0} className="mt-2 max-h-56 overflow-y-auto rounded-md border border-border bg-sunken/60 p-3 text-sm whitespace-pre-wrap">
        {doc.body}
      </div>
      <Form
        submit="Sign"
        busy="Signing…"
        className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
        inline
        onSubmit={async (form) => {
          const signedName = text(form, 'signedName') ?? '';
          if (signedName.length < 2) return 'Type your full name to sign.';
          const result = await api.POST('/v1/my/orgs/{orgId}/documents/{documentId}/sign', {
            params: { path: { orgId, documentId: doc.id } },
            body: { signedName, version: doc.version },
          });
          const message = failure(result, 'Could not sign');
          // A refusal usually means a newer version was published; show it.
          onSigned();
          if (message) return message;
        }}
      >
        <Field label={child ? `Type your own full name to sign “${doc.name}” for ${child.firstName}, as their guardian` : `Type your full name to sign “${doc.name}”`} name="signedName" required minLength={2} maxLength={160} autoComplete="name" />
      </Form>
    </section>
  );
}
