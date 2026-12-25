'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, failure, type Person } from '@/lib/api';
import { fullName, text } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { PersonFields, statusLabels, statusTones } from '@/components/people';
import { Badge, Button, Card, EmptyState, ErrorNote, Field, Form, Loading, Modal, PageHeader, Select, Table, Td, Th } from '../../ui';

const PAGE = 50;
type Status = Person['status'];

export default function PeoplePage() {
  const { orgId, can } = useStaff();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [offset, setOffset] = useState(0);
  const [adding, setAdding] = useState(false);
  const search = useDebounced(q.trim());

  const people = useLoad<Person[]>(
    () =>
      api.GET('/v1/orgs/{orgId}/people', {
        params: { path: { orgId }, query: { ...(search ? { q: search } : {}), ...(status ? { status } : {}), limit: PAGE, offset } },
      }),
    [orgId, search, status, offset],
  );

  const filtered = search !== '' || status !== '';
  const rows = people.data ?? [];

  return (
    <>
      <PageHeader
        title="People"
        subtitle="Members and leads"
        actions={can('people.manage') && <Button onClick={() => setAdding(true)}>Add person</Button>}
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_12rem]">
          <Field
            label="Search"
            type="search"
            placeholder="Name or email"
            value={q}
            maxLength={100}
            onChange={(event) => {
              setQ(event.target.value);
              setOffset(0);
            }}
          />
          <Select
            label="Status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as Status | '');
              setOffset(0);
            }}
          >
            <option value="">All</option>
            <option value="lead">Leads</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
        </div>
        <ErrorNote>{people.error}</ErrorNote>
        {!people.data && !people.error && <Loading />}
        {people.data && rows.length === 0 && offset === 0 && (
          <EmptyState
            title={filtered ? 'Nobody matches' : 'No people yet'}
            action={!filtered && can('people.manage') ? <Button onClick={() => setAdding(true)}>Add person</Button> : undefined}
          >
            {filtered
              ? 'Try a different name or clear the status filter.'
              : 'Add your first member or lead here, or share your join link (in Settings) so members can sign up themselves.'}
          </EmptyState>
        )}
        {people.data && rows.length === 0 && offset > 0 && <p className="text-sm text-muted">No more people.</p>}
        {rows.length > 0 && (
          <Table
            caption="People"
            head={
              <>
                <Th>Name</Th>
                <Th className="hidden sm:table-cell">Email</Th>
                <Th className="hidden md:table-cell">Phone</Th>
                <Th>Status</Th>
                <Th className="hidden sm:table-cell">Account</Th>
              </>
            }
          >
            {rows.map((p) => (
              <tr key={p.id}>
                <Td>
                  <Link href={`/people/${p.id}`} className="font-medium text-brand-ink underline">
                    {fullName(p)}
                  </Link>
                  <span className="block max-w-[14rem] truncate text-xs text-muted sm:hidden">{p.email ?? 'No email'}</span>
                </Td>
                <Td className="hidden sm:table-cell">{p.email ?? <span className="text-muted">—</span>}</Td>
                <Td className="hidden md:table-cell">{p.phone ?? <span className="text-muted">—</span>}</Td>
                <Td>
                  <Badge tone={statusTones[p.status]}>{statusLabels[p.status]}</Badge>
                </Td>
                <Td className="hidden sm:table-cell">{p.hasAccount ? 'Signed up' : <span className="text-muted">No account</span>}</Td>
              </tr>
            ))}
          </Table>
        )}
        {(offset > 0 || rows.length === PAGE) && (
          <div className="mt-4 flex items-center justify-between gap-2">
            <Button variant="secondary" small disabled={offset === 0 || people.loading} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              Previous
            </Button>
            <span className="text-sm text-muted">
              {rows.length > 0 ? `${offset + 1}–${offset + rows.length}` : ''}
            </span>
            <Button variant="secondary" small disabled={rows.length < PAGE || people.loading} onClick={() => setOffset(offset + PAGE)}>
              Next
            </Button>
          </div>
        )}
      </Card>

      {adding && (
        <Modal title="Add person" onClose={() => setAdding(false)}>
          <Form
            submit="Add person"
            busy="Adding…"
            onCancel={() => setAdding(false)}
            onSubmit={async (form) => {
              const email = text(form, 'email');
              const phone = text(form, 'phone');
              const notes = text(form, 'notes');
              const result = await api.POST('/v1/orgs/{orgId}/people', {
                params: { path: { orgId } },
                body: {
                  firstName: text(form, 'firstName') ?? '',
                  lastName: text(form, 'lastName') ?? '',
                  status: String(form.get('status')) as Status,
                  ...(email ? { email } : {}),
                  ...(phone ? { phone } : {}),
                  ...(notes ? { notes } : {}),
                },
              });
              const message = failure(result, 'Could not add the person');
              if (message) return message;
              if (result.data) router.push(`/people/${result.data.id}`);
            }}
          >
            <PersonFields />
          </Form>
        </Modal>
      )}
    </>
  );
}
