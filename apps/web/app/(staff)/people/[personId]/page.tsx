'use client';

import { ChevronLeft, Mail, Phone } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { lazy, Suspense, useEffect, useState } from 'react';
import { guardiansFor, useFamily } from '@/components/family-data';
import { ConversationButton } from '@/components/conversation-button';
import { InviteLink } from '@/components/invites';
import { PersonFields, statusLabels, statusTones } from '@/components/people';
import { PersonOverview } from '@/components/person-overview';
import { api, failure, type Person, type PersonInvite } from '@/lib/api';
import { formatDate, formatDateTime, fullName, text } from '@/lib/format';
import { useLoad, useTab } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { isKeyOf } from '../../choice';
import { ActionButton, Avatar, Badge, Button, ErrorNote, Form, LinkButton, LoadError, Loading, Modal, PageHeader, Tabs } from '../../../ui';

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

// The code of the sections behind the first is several times that of the page, so it follows once the page is there.
const load = {
  activity: () => import('@/components/lead-activity').then((m) => ({ default: m.ActivityTab })),
  appointments: () => import('@/components/appointments').then((m) => ({ default: m.PersonAppointments })),
  clientNotes: () => import('@/components/client-notes').then((m) => ({ default: m.ClientNotes })),
  memberships: () => import('@/components/person-memberships').then((m) => ({ default: m.MembershipsTab })),
  invoices: () => import('@/components/person-invoices').then((m) => ({ default: m.InvoicesTab })),
  waivers: () => import('@/components/person-waivers').then((m) => ({ default: m.WaiversTab })),
  checkins: () => import('@/components/person-checkins').then((m) => ({ default: m.CheckinsTab })),
  workouts: () => import('@/components/person-workouts').then((m) => ({ default: m.WorkoutsTab })),
  messages: () => import('@/components/person-messages').then((m) => ({ default: m.MessagesTab })),
};
const ActivityTab = lazy(load.activity);
const PersonAppointments = lazy(load.appointments);
const ClientNotes = lazy(load.clientNotes);
const MembershipsTab = lazy(load.memberships);
const InvoicesTab = lazy(load.invoices);
const WaiversTab = lazy(load.waivers);
const CheckinsTab = lazy(load.checkins);
const WorkoutsTab = lazy(load.workouts);
const MessagesTab = lazy(load.messages);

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

  const shown = person.data !== undefined;
  useEffect(() => {
    // One that fails is asked for again when its section is opened.
    if (shown) for (const section of Object.values(load)) void section().catch(() => undefined);
  }, [shown]);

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
      <Suspense fallback={<Loading />}>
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
      </Suspense>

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
