'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { PersonAppointments } from '@/components/appointments';
import { InvoiceStatus } from '@/components/billing';
import { ClientNotes } from '@/components/client-notes';
import { FamilyCard, guardiansFor, useFamily } from '@/components/family';
import { InviteLink } from '@/components/invites';
import { InvoiceActions } from '@/components/invoice-actions';
import { ActivityTab } from '@/components/lead-activity';
import { PersonFields, statusLabels, statusTones } from '@/components/people';
import { CheckinsTab } from '@/components/person-checkins';
import { MembershipsTab } from '@/components/person-memberships';
import { MessagesTab } from '@/components/person-messages';
import { WaiversTab } from '@/components/person-waivers';
import { RecordsView, type RecordsSource } from '@/components/records';
import { api, failure, type Invoice, type Person, type PersonInvite } from '@/lib/api';
import { formatDate, formatDateTime, formatMoney, fullName, text } from '@/lib/format';
import { useLoad, useTab } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { isKeyOf } from '../../choice';
import { ActionButton, Badge, Button, Card, Details, EmptyState, ErrorNote, Form, LinkButton, LoadError, Loading, Modal, PageHeader, Table, Tabs, Td, Th } from '../../../ui';

const TABS = [
  { id: 'profile', label: 'Profile' },
  { id: 'activity', label: 'Activity' },
  { id: 'appointments', label: 'Appointments' },
  { id: 'memberships', label: 'Memberships' },
  { id: 'invoices', label: 'Invoices' },
  { id: 'waivers', label: 'Waivers' },
  { id: 'checkins', label: 'Check-ins' },
  { id: 'workouts', label: 'Workouts' },
  { id: 'messages', label: 'Messages' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export default function PersonPage() {
  const { personId } = useParams<{ personId: string }>();
  const { orgId, can, membership, timezone } = useStaff();
  const path = { orgId, personId };
  // In the address, so that a reload, or coming back from a payment provider's page, lands on it again.
  const [tab, setTab] = useTab<TabId>(TABS, 'profile');
  const [invite, setInvite] = useState<PersonInvite>();

  const person = useLoad<Person>(() => api.GET('/v1/orgs/{orgId}/people/{personId}', { params: { path } }), [orgId, personId]);
  const family = useFamily(personId);
  const isChild = guardiansFor(family.data, personId).length > 0;
  const billing = can('billing.read');
  const messaging = can('message.read') || can('message.send');
  const allowed: Partial<Record<TabId, boolean>> = { memberships: billing, invoices: billing, messages: messaging, workouts: can('result.manage') };
  const tabs = TABS.filter((t) => allowed[t.id] ?? true);

  if (!person.data && person.error) {
    return (
      <>
        <PageHeader title="Person" actions={<LinkButton href="/people">Back to people</LinkButton>} />
        <ErrorNote>{person.error}</ErrorNote>
      </>
    );
  }
  if (!person.data) return <Loading />;
  const p = person.data;

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/people" className="text-brand-ink underline">
          ← People
        </Link>
      </p>
      <PageHeader
        title={fullName(p)}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            <Badge tone={statusTones[p.status]}>{statusLabels[p.status]}</Badge>
            <span>{p.hasAccount ? 'Has a sign-in account' : isChild ? 'A child: guardians act for them' : 'No sign-in account yet'}</span>
            <span>· Added {formatDate(p.createdAt, timezone)}</span>
          </span>
        }
        actions={
          can('people.manage') &&
          !p.hasAccount &&
          family.data !== undefined &&
          !isChild && (
            <ActionButton
              small={false}
              busy="Creating invite…"
              onAction={async () => {
                const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/invite', { params: { path } });
                const message = failure(result, 'Could not create the invite');
                if (message) return message;
                setInvite(result.data);
              }}
            >
              Invite to sign up
            </ActionButton>
          )
        }
      />

      {person.error && (
        <div className="mb-4">
          <LoadError error={person.error} onRetry={person.reload} />
        </div>
      )}
      <Tabs tabs={tabs} value={tab} onChange={setTab} label="Sections" />

      {tab === 'profile' && (
        <div className="space-y-6">
          <ProfileTab person={p} onSaved={person.reload} />
          <FamilyCard person={p} family={family} onChanged={person.reload} />
        </div>
      )}
      {tab === 'activity' && <ActivityTab personId={p.id} onChanged={person.reload} />}
      {tab === 'appointments' && (
        <div className="space-y-6">
          <PersonAppointments person={p} />
          {membership.coach && <ClientNotes personId={p.id} />}
        </div>
      )}
      {tab === 'memberships' && billing && <MembershipsTab person={p} family={family.data} onChanged={person.reload} />}
      {tab === 'invoices' && billing && <InvoicesTab personId={p.id} />}
      {tab === 'waivers' && <WaiversTab person={p} family={family} />}
      {tab === 'checkins' && <CheckinsTab person={p} />}
      {tab === 'workouts' && allowed.workouts && <WorkoutsTab personId={p.id} />}
      {tab === 'messages' && messaging && <MessagesTab person={p} />}

      {invite && (
        <Modal title="Sign-up invite" onClose={() => setInvite(undefined)}>
          <InviteDetails invite={invite} person={p} onClose={() => setInvite(undefined)} />
        </Modal>
      )}
    </>
  );
}

function InviteDetails({ invite, person, onClose }: { invite: PersonInvite; person: Person; onClose: () => void }) {
  const { timezone } = useStaff();
  return (
    <div className="space-y-4 text-sm">
      <InviteLink emailed={invite.emailed} url={invite.url} email={person.email ?? ''} name={person.firstName} />
      <div>
        <p className="font-medium">Invite code</p>
        <p data-testid="invite-code" className="mt-1 rounded-md border border-border bg-background px-3 py-2 font-mono text-sm break-all select-all">
          {invite.code}
        </p>
        <p className="mt-1 text-xs text-muted">Already in the link. Needed only by someone who opens the gym’s public join page instead.</p>
      </div>
      <p className="text-muted">
        {person.firstName} signs up with {person.email} to take over this profile. The link expires {formatDateTime(invite.expiresAt, timezone)}; creating a new invite
        replaces it.
      </p>
      <Button onClick={onClose}>Done</Button>
    </div>
  );
}

// Profile ---------------------------------------------------------------------

function ProfileTab({ person, onSaved }: { person: Person; onSaved: () => void }) {
  const { orgId, can } = useStaff();
  const [saved, setSaved] = useState(false);
  if (!can('people.manage')) {
    return (
      <Card title="Profile">
        <Details
          items={[
            ['Name', fullName(person)],
            ['Email', person.email || '—'],
            ['Phone', person.phone || '—'],
            ['Status', statusLabels[person.status]],
            ['Notes', person.notes || '—'],
          ]}
        />
      </Card>
    );
  }
  return (
    <Card title="Profile">
      <Form
        key={`${person.id}:${person.firstName}:${person.lastName}:${person.email}:${person.phone}:${person.status}:${person.notes}`}
        submit="Save profile"
        onSubmit={async (form) => {
          setSaved(false);
          const email = text(form, 'email');
          const status = form.get('status');
          if (!email && person.email) return 'The API cannot remove an email address yet. Change it to another address instead.';
          const result = await api.PATCH('/v1/orgs/{orgId}/people/{personId}', {
            params: { path: { orgId, personId: person.id } },
            body: {
              firstName: text(form, 'firstName') ?? '',
              lastName: text(form, 'lastName') ?? '',
              ...(isKeyOf(statusLabels, status) ? { status } : {}),
              ...(email ? { email } : {}),
              phone: text(form, 'phone') ?? '',
              notes: text(form, 'notes') ?? '',
            },
          });
          const message = failure(result, 'Could not save the profile');
          if (message) return message;
          setSaved(true);
          onSaved();
        }}
      >
        <PersonFields person={person} />
        {saved && (
          <p role="status" className="text-sm text-success">
            Profile saved.
          </p>
        )}
      </Form>
    </Card>
  );
}

// Invoices ----------------------------------------------------------------------

function InvoicesTab({ personId }: { personId: string }) {
  const { orgId, can, timezone } = useStaff();
  const invoices = useLoad<Invoice[]>(
    () => api.GET('/v1/orgs/{orgId}/people/{personId}/invoices', { params: { path: { orgId, personId } } }),
    [orgId, personId],
  );
  return (
    <Card title="Invoices">
      <ErrorNote>{invoices.error}</ErrorNote>
      {!invoices.data && !invoices.error && <Loading />}
      {invoices.data?.length === 0 && <EmptyState title="No invoices yet">An invoice is created whenever a plan is sold or a membership renews.</EmptyState>}
      {invoices.data && invoices.data.length > 0 && (
        <Table
          caption="Invoices"
          head={
            <>
              <Th>Date</Th>
              <Th>For</Th>
              <Th>Amount</Th>
              <Th>Status</Th>
              <Th>Actions</Th>
            </>
          }
        >
          {invoices.data.map((invoice) => (
            <tr key={invoice.id}>
              <Td className="whitespace-nowrap">{formatDate(invoice.createdAt, timezone)}</Td>
              <Td>
                <Link href={`/billing/${invoice.id}`} className="text-brand-ink underline">
                  {invoice.description}
                </Link>
                {invoice.personId !== personId && <span className="block text-xs text-muted">For {invoice.personName}</span>}
                {invoice.payer && invoice.payer.personId !== personId && <span className="block text-xs text-muted">Paid by {invoice.payer.name}</span>}
              </Td>
              <Td>{formatMoney(invoice.amount, invoice.currency)}</Td>
              <Td>
                <InvoiceStatus invoice={invoice} />
              </Td>
              <Td>
                <InvoiceActions orgId={orgId} invoice={invoice} canManage={can('billing.manage')} onChanged={invoices.reload} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function WorkoutsTab({ personId }: { personId: string }) {
  const { orgId } = useStaff();
  const path = { orgId, personId };
  const source: RecordsSource = {
    records: () => api.GET('/v1/orgs/{orgId}/people/{personId}/records', { params: { path } }),
    movement: (movementId) => api.GET('/v1/orgs/{orgId}/people/{personId}/records/movements/{movementId}', { params: { path: { ...path, movementId } } }),
    benchmark: (benchmarkId) => api.GET('/v1/orgs/{orgId}/people/{personId}/records/benchmarks/{benchmarkId}', { params: { path: { ...path, benchmarkId } } }),
    results: (limit, offset) => api.GET('/v1/orgs/{orgId}/people/{personId}/results', { params: { path, query: { limit, offset } } }),
  };
  return <RecordsView of={personId} source={source} />;
}
