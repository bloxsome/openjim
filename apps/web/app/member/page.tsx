'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  api,
  failure,
  type BillingSettings,
  type Invoice,
  type MemberOf,
  type MessagePreferences,
  type MyClassSession,
  type MyDocument,
  type MyReservation,
  type MyTraining,
  type MyWorkout,
  type PaymentMethod,
  type Plan,
  type PublicCoach,
  type Subscription,
} from '@/lib/api';
import { useTestLabels } from '@/components/billing';
import { MyAppointments } from '@/components/member-appointments';
import { RotatingCode } from '@/components/qr';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { Badge, Button, Card, ErrorNote, Field, Form, Loading, Modal, Switch } from '../ui';
import { BuyAPlan, Invoices, MembershipRow, MyInvoice } from './billing';
import { BookAClass, UpcomingClasses } from './classes';

export default function MemberHome() {
  const gym = useMembership();
  const { orgId, child, mayPay } = gym;
  const your = child ? `${child.firstName}’s` : 'My';
  const path = { orgId };
  const [methodTick, setMethodTick] = useState(0);
  const labels = useTestLabels(methodTick);
  const [openInvoice, setOpenInvoice] = useState<Invoice>();

  const settings = useLoad<BillingSettings>(() => api.GET('/v1/my/orgs/{orgId}/billing-settings', { params: { path } }), [orgId]);
  const subscriptions = useLoad<Subscription[]>(() => api.GET('/v1/my/orgs/{orgId}/subscriptions', { params: { path } }), [orgId]);
  const reservations = useLoad<MyReservation[]>(() => api.GET('/v1/my/orgs/{orgId}/reservations', { params: { path } }), [orgId]);
  const range = useMemo(() => {
    const start = Date.now();
    return { from: new Date(start).toISOString(), to: new Date(start + 14 * 86_400_000).toISOString() };
  }, []);
  const coaches = useLoad<PublicCoach[]>(() => api.GET('/v1/my/orgs/{orgId}/coaches', { params: { path } }), [orgId]);
  const sessions = useLoad<MyClassSession[]>(() => api.GET('/v1/my/orgs/{orgId}/class-sessions', { params: { path, query: range } }), [orgId, range]);
  const plans = useLoad<Plan[]>(() => api.GET('/v1/my/orgs/{orgId}/plans', { params: { path } }), [orgId]);
  const methods = useLoad<PaymentMethod[]>(() => api.GET('/v1/my/orgs/{orgId}/payment-methods', { params: { path } }), [orgId, methodTick]);
  // What they pay for is about them, so it is on their own page.
  const paidFor = useLoad<Subscription[]>(child ? null : () => api.GET('/v1/my/orgs/{orgId}/paid-memberships', { params: { path } }), [orgId, child]);
  const invoices = useLoad<Invoice[]>(() => api.GET('/v1/my/orgs/{orgId}/invoices', { params: { path } }), [orgId]);

  const refreshBookings = () => {
    reservations.reload();
    sessions.reload();
    subscriptions.reload();
  };
  const refreshBilling = () => {
    subscriptions.reload();
    paidFor.reload();
    invoices.reload();
    // What they hold decides which classes they can book.
    sessions.reload();
  };

  const current = (subscriptions.data ?? []).filter((s) => s.status === 'active' || s.status === 'past_due');

  return (
    <div className="space-y-6">
      <TodaysWorkout orgId={orgId} />
      <Waivers />
      <CheckInCode />

      <Card title={`${your} memberships`}>
        <ErrorNote>{subscriptions.error}</ErrorNote>
        {!subscriptions.data && !subscriptions.error && <Loading />}
        {subscriptions.data && current.length === 0 && (
          <p className="text-sm text-muted">
            {child ? `${child.firstName} has` : 'You have'} no active membership or class pack. {mayPay ? 'Buy a plan below to book classes.' : 'Ask the gym about one.'}
          </p>
        )}
        {current.length > 0 && (
          <ul className="divide-y divide-border">
            {current.map((sub) => (
              <MembershipRow key={sub.id} orgId={orgId} sub={sub} settings={settings.data} plans={plans.data} methods={mayPay ? (methods.data ?? []) : []} labels={labels} onChanged={refreshBilling} />
            ))}
          </ul>
        )}
      </Card>

      {!!paidFor.data?.length && (
        <Card title="Memberships you pay for">
          <ul aria-label="Memberships you pay for" className="divide-y divide-border">
            {paidFor.data.map((sub) => (
              <MembershipRow key={sub.id} orgId={orgId} sub={sub} paidForOther settings={settings.data} plans={plans.data} methods={methods.data ?? []} labels={labels} onChanged={refreshBilling} />
            ))}
          </ul>
        </Card>
      )}

      <UpcomingClasses reservations={reservations} coaches={coaches.data} onChanged={refreshBookings} />
      <MyAppointments onChanged={refreshBilling} />
      <BookAClass sessions={sessions} reservations={reservations.data} coaches={coaches.data} onBooked={refreshBookings} />
      <BuyAPlan plans={plans} methods={methods} labels={labels} onChanged={refreshBilling} onMethodAdded={() => setMethodTick((t) => t + 1)} />
      <Invoices invoices={invoices} onOpen={setOpenInvoice} />

      {!child && <MessagePreferencesCard gym={gym} />}
      {openInvoice && (
        <Modal title="Invoice" onClose={() => setOpenInvoice(undefined)} wide>
          <MyInvoice invoice={openInvoice} />
        </Modal>
      )}
    </div>
  );
}

function Waivers() {
  const { orgId } = useMembership();
  const documents = useLoad<MyDocument[]>(() => api.GET('/v1/my/orgs/{orgId}/documents', { params: { path: { orgId } } }), [orgId]);
  const unsigned = (documents.data ?? []).filter((d) => !d.signed);
  return (
    <Card title="Waivers">
      <ErrorNote>{documents.error}</ErrorNote>
      {!documents.data && !documents.error && <Loading />}
      {documents.data?.length === 0 && <p className="text-sm text-muted">This gym has nothing to sign.</p>}
      {documents.data && documents.data.length > 0 && unsigned.length === 0 && (
        <p className="text-sm">
          <Badge tone="good">All signed</Badge> <span className="text-muted">{documents.data.map((d) => d.name).join(', ')}</span>
        </p>
      )}
      {unsigned.length > 0 && (
        <div className="space-y-4">
          <p className="text-sm text-muted">Read and sign {unsigned.some((d) => d.required) ? 'before you book a class' : 'these documents'}.</p>
          {unsigned.map((doc) => (
            <SignWaiver key={`${doc.id}:${doc.version}`} orgId={orgId} doc={doc} onSigned={documents.reload} />
          ))}
        </div>
      )}
    </Card>
  );
}

function CheckInCode() {
  const { orgId, child } = useMembership();
  const [showCode, setShowCode] = useState(false);
  return (
    <Card
      title={child ? `${child.firstName}’s check-in code` : 'Check-in code'}
      actions={
        <Button small variant="secondary" onClick={() => setShowCode((shown) => !shown)}>
          {showCode ? 'Hide code' : 'Show code'}
        </Button>
      }
    >
      {showCode ? (
        <RotatingCode orgId={orgId} />
      ) : (
        <p className="text-sm text-muted">Hold it up to the kiosk, or show it at the front desk, to check {child ? `${child.firstName} in` : 'in'}.</p>
      )}
    </Card>
  );
}

function MessagePreferencesCard({ gym }: { gym: MemberOf }) {
  const path = { orgId: gym.orgId };
  const preferences = useLoad<MessagePreferences>(() => api.GET('/v1/my/orgs/{orgId}/message-preferences', { params: { path } }), [gym.orgId]);
  const save = (body: Partial<MessagePreferences>) => async () => {
    const result = await api.PATCH('/v1/my/orgs/{orgId}/message-preferences', { params: { path }, body });
    const message = failure(result, 'Could not save this');
    if (message) return message;
    preferences.set(result.data!);
  };
  const { data } = preferences;
  return (
    <Card title="Messages from the gym">
      <ErrorNote>{preferences.error}</ErrorNote>
      {!data && !preferences.error && <Loading />}
      {data && (
        <div className="space-y-4">
          <Switch
            label="Texts about my bookings and payments"
            hint="Such as a canceled class or a payment that did not go through."
            checked={data.serviceSms}
            onChange={save({ serviceSms: !data.serviceSms })}
          />
          <Switch label="News and offers by email" checked={data.marketingEmail} onChange={save({ marketingEmail: !data.marketingEmail })} />
          <Switch label="News and offers by text" checked={data.marketingSms} onChange={save({ marketingSms: !data.marketingSms })} />
          <p className="text-xs text-muted">
            Emails about your own bookings and payments always come. If you once replied STOP to a text from {gym.orgName}, text START to the same number to
            get texts again.
          </p>
        </div>
      )}
    </Card>
  );
}

function SignWaiver({ orgId, doc, onSigned }: { orgId: string; doc: MyDocument; onSigned: () => void }) {
  const { child } = useMembership();
  return (
    <section aria-label={doc.name} className="rounded-lg border border-border p-3">
      <h3 className="font-medium">
        {doc.name} {doc.required ? <Badge tone="warn">Required</Badge> : <Badge>Optional</Badge>}
      </h3>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- long text scrolls in here, also for those who use the keyboard */}
      <div tabIndex={0} className="mt-2 max-h-56 overflow-y-auto rounded-md border border-border bg-background p-3 text-sm whitespace-pre-wrap">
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

/** Nothing at gyms that do not publish workouts, or on days without one. */
function TodaysWorkout({ orgId }: { orgId: string }) {
  const path = { orgId };
  const training = useLoad<MyTraining>(() => api.GET('/v1/my/orgs/{orgId}/training', { params: { path } }), [orgId]);
  const today = training.data?.today;
  const workouts = useLoad<MyWorkout[]>(
    today ? () => api.GET('/v1/my/orgs/{orgId}/workouts', { params: { path, query: { from: today, to: today } } }) : null,
    [orgId, today],
  );
  if (!workouts.data?.length) return null;
  return (
    <Card title="Today’s workout">
      <ul className="space-y-3">
        {workouts.data.map((w) => (
          <li key={w.id}>
            <Link href="/member/workouts" className="font-medium text-brand-ink underline">
              {w.title}
            </Link>
            <span className="block text-sm text-muted">{[w.program.name, ...w.parts.map((p) => p.title)].join(' · ')}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
