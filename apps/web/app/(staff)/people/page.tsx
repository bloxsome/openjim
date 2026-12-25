'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, failure, type Person } from '@/lib/api';
import { fullName, text } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { PersonFields, statusLabels, statusTones } from '@/components/people';
import { Avatar, Badge, Button, Card, EmptyState, ErrorNote, Field, Form, Loading, Modal, PageHeader, Segmented, Table, Td, Th } from '../../ui';

const PAGE = 50;
type Status = Person['status'];
const STATUSES: ReadonlyArray<{ id: Status | 'all'; label: string }> = [
  { id: 'all', label: 'Everyone' },
  { id: 'active', label: 'Active' },
  { id: 'lead', label: 'Leads' },
  { id: 'inactive', label: 'Inactive' },
];

export default function PeoplePage() {
  const { orgId, can } = useStaff();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [offset, setOffset] = useState(0);
  const [adding, setAdding] = useState(false);
  // The dashboard's "Add person" shortcut opens the form straight away.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('new') === '1' && can('people.manage')) setAdding(true);
  }, [can]);
  const search = useDebounced(q.trim());

  // In the address, so a link or a reload opens the same list.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('status');
    if (wanted === 'active' || wanted === 'lead' || wanted === 'inactive') setStatus(wanted);
  }, []);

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
        <div className="mb-4 flex flex-wrap items-end gap-x-4 gap-y-3">
          <div className="min-w-0 flex-1 basis-64">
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
          </div>
          <Segmented
            label="Status"
            options={STATUSES}
            value={status || 'all'}
            onChange={(next) => {
              const wanted = next === 'all' ? '' : next;
              setStatus(wanted);
              setOffset(0);
              window.history.replaceState(null, '', wanted ? `?status=${wanted}` : window.location.pathname);
            }}
          />
        </div>
        <ErrorNote>{people.error}</ErrorNote>
        {!people.data && !people.error && <Loading />}
        {people.data && rows.length === 0 && offset === 0 && (
          <EmptyState
            title={filtered ? 'Nobody matches' : 'No people yet'}
            action={!filtered && can('people.manage') ? <Button onClick={() => setAdding(true)}>Add person</Button> : undefined}
          >
            {filtered
              ? 'Try a different name or email, or show everyone.'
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
                  <span className="flex min-w-0 items-start gap-3">
                    <span className="-my-1 shrink-0">
                      <Avatar name={fullName(p)} size="sm" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <Link href={`/people/${p.id}`} className="font-medium break-words text-brand-ink underline">
                        {fullName(p)}
                      </Link>
                      <span className="block text-xs break-all text-muted sm:hidden">{p.email ?? (p.phone ? '' : 'No email or phone')}</span>
                      {p.phone && <span className="block text-xs text-muted md:hidden">{p.phone}</span>}
                    </span>
                  </span>
                </Td>
                <Td className="hidden break-all sm:table-cell">{p.email ?? <span className="text-muted">—</span>}</Td>
                <Td className="hidden whitespace-nowrap md:table-cell">{p.phone ?? <span className="text-muted">—</span>}</Td>
                <Td>
                  <Badge tone={statusTones[p.status]}>{statusLabels[p.status]}</Badge>
                </Td>
                <Td className="hidden whitespace-nowrap sm:table-cell">{p.hasAccount ? 'Signed up' : <span className="text-muted">No account</span>}</Td>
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
