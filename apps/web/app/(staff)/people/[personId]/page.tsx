'use client';

import { ChevronLeft, Mail, Phone } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { PersonAppointments } from '@/components/appointments';
import { InvoiceStatus } from '@/components/billing';
import { ClientNotes } from '@/components/client-notes';
import { guardiansFor, useFamily } from '@/components/family-data';
import { ConversationButton } from '@/components/conversation-button';
import { InviteLink } from '@/components/invites';
import { InvoiceActions } from '@/components/invoice-actions';
import { ActivityTab } from '@/components/lead-activity';
import { PersonFields, statusLabels, statusTones } from '@/components/people';
import { CheckinsTab } from '@/components/person-checkins';
import { MembershipsTab } from '@/components/person-memberships';
import { MessagesTab } from '@/components/person-messages';
import { PersonOverview } from '@/components/person-overview';
import { WaiversTab } from '@/components/person-waivers';
import { RecordsView, type RecordsSource } from '@/components/records';
import { api, failure, type Invoice, type Person, type PersonInvite } from '@/lib/api';
import { formatDate, formatDateTime, formatMoney, fullName, text } from '@/lib/format';
import { useLoad, useTab } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { isKeyOf } from '../../choice';
import { ActionButton, Avatar, Badge, Button, Card, EmptyState, ErrorNote, Form, LinkButton, LoadError, Loading, Modal, PageHeader, RowLink, Table, Tabs, Td, Th } from '../../../ui';

const TABS = [
  { id: 'overview', label: 'Overview' },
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
  const [tab, setTab] = useTab<TabId>(TABS, 'overview');
  const [invite, setInvite] = useState<PersonInvite>();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  // "Sell a plan" and "Message" on the overview open their tab with the form already up.
  const [opening, setOpening] = useState<'sell' | 'message'>();
  const open = (next: TabId, then?: 'sell' | 'message') => {
    setOpening(then);
    setTab(next);
  };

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
  const manage = can('people.manage');

  return (
    <>
      <p className="mb-3 text-sm">
        <Link href="/people" className="-ml-1 inline-flex items-center gap-0.5 rounded-md font-medium text-muted hover:text-text coarse:min-h-11">
          <ChevronLeft aria-hidden size={16} strokeWidth={1.75} />
          People
        </Link>
      </p>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-start gap-4">
          <Avatar name={fullName(p)} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="font-display text-[1.75rem] leading-tight wrap-anywhere sm:text-[2rem]">{fullName(p)}</h1>
              <Badge tone={statusTones[p.status]}>{statusLabels[p.status]}</Badge>
            </div>
            {(p.email || p.phone) && (
              <p className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-sm">
                {p.email && (
                  <a href={`mailto:${p.email}`} className="inline-flex min-w-0 items-center gap-1.5 hover:underline coarse:min-h-11">
                    <Mail aria-hidden size={16} strokeWidth={1.75} className="shrink-0 text-muted" />
                    <span className="break-all">{p.email}</span>
                  </a>
                )}
                {p.phone && (
                  <a href={`tel:${p.phone.replace(/[^+\d]/g, '')}`} className="inline-flex items-center gap-1.5 hover:underline coarse:min-h-11">
                    <Phone aria-hidden size={16} strokeWidth={1.75} className="shrink-0 text-muted" />
                    {p.phone}
                  </a>
                )}
              </p>
            )}
            <p className="mt-1 text-sm text-muted">
              {p.hasAccount ? 'Has a sign-in account' : isChild ? 'A child: guardians act for them' : 'No sign-in account yet'}, added {formatDate(p.createdAt, timezone)}
            </p>
          </div>
        </div>
        {(manage || can('inbox.read')) && (
          <div className="flex flex-wrap items-start gap-2">
            {can('inbox.read') && <ConversationButton personId={p.id} />}
            {manage && !p.hasAccount && family.data !== undefined && !isChild && (
              <ActionButton
                small={false}
                variant="secondary"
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
            )}
            {manage && (
              <Button
                variant="secondary"
                onClick={() => {
                  setSaved(false);
                  setEditing(true);
                }}
              >
                Edit details
              </Button>
            )}
          </div>
        )}
      </header>
      {saved && (
        <p role="status" className="oj-fade mb-4 text-sm font-medium text-success">
          Profile saved.
        </p>
      )}

      {person.error && (
        <div className="mb-4">
          <LoadError error={person.error} onRetry={person.reload} />
        </div>
      )}
      <Tabs tabs={tabs} value={tab} onChange={(next) => open(next)} label="Sections" />

      {tab === 'overview' && (
        <PersonOverview
          person={p}
          family={family}
          onChanged={person.reload}
          onOpen={(section) => open(section)}
          onSell={() => open('memberships', 'sell')}
          onMessage={() => open('messages', 'message')}
        />
      )}
      {tab === 'activity' && <ActivityTab personId={p.id} onChanged={person.reload} />}
      {tab === 'appointments' && (
        <div className="space-y-6">
          <PersonAppointments person={p} />
          {membership.coach && <ClientNotes personId={p.id} />}
        </div>
      )}
      {tab === 'memberships' && billing && <MembershipsTab person={p} family={family.data} onChanged={person.reload} startSelling={opening === 'sell'} />}
      {tab === 'invoices' && billing && <InvoicesTab personId={p.id} />}
      {tab === 'waivers' && <WaiversTab person={p} family={family} />}
      {tab === 'checkins' && <CheckinsTab person={p} />}
      {tab === 'workouts' && allowed.workouts && <WorkoutsTab personId={p.id} />}
      {tab === 'messages' && messaging && <MessagesTab person={p} startComposing={opening === 'message'} />}

      {invite && (
        <Modal title="Sign-up invite" onClose={() => setInvite(undefined)}>
          <InviteDetails invite={invite} person={p} onClose={() => setInvite(undefined)} />
        </Modal>
      )}
      {editing && (
        <Modal title="Edit details" onClose={() => setEditing(false)}>
          <EditDetails
            person={p}
            onCancel={() => setEditing(false)}
            onSaved={() => {
              setEditing(false);
              setSaved(true);
              person.reload();
            }}
          />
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
        <p data-testid="invite-code" className="mt-1 rounded-md border border-border bg-sunken px-3 py-2 font-mono text-sm break-all select-all">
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

// Details ---------------------------------------------------------------------

function EditDetails({ person, onSaved, onCancel }: { person: Person; onSaved: () => void; onCancel: () => void }) {
  const { orgId } = useStaff();
  return (
    <Form
      submit="Save profile"
      onCancel={onCancel}
      onSubmit={async (form) => {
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
        onSaved();
      }}
    >
      <PersonFields person={person} />
    </Form>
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
                <RowLink href={`/billing/${invoice.id}`} className="text-brand-ink underline">
                  {invoice.description}
                </RowLink>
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
