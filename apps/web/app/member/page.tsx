'use client';

import Link from 'next/link';
import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  api,
  errorCode,
  failure,
  type BillingSettings,
  type ClassCoach,
  type Invoice,
  type InvoiceDetail,
  type MemberOf,
  type MessagePreferences,
  type MyCheckinSettings,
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
import { AddMyPaymentMethod, CancelMembershipButton, InvoiceBreakdown, InvoiceStatus, methodLabel, SubscriptionStatus, subscriptionCredits, useTestLabels } from '@/components/billing';
import { MemberHoldActions, MemberPlanActions, membershipOutlook, StartDay, useFirstCharge } from '@/components/memberships';
import { CoachPhoto } from '@/components/coach-profile';
import { MyAppointments } from '@/components/member-appointments';
import { canCheckIn, classBooking, MemberCheckInButton, opensAtLabel, opensToday } from '@/components/member-checkin';
import { RotatingCode } from '@/components/qr';
import { formatDate, formatDayTime, formatMoney, planHint, text } from '@/lib/format';
import { useLoad, useRequestId } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { ActionButton, Badge, Button, Card, ErrorNote, Field, Form, Loading, Modal, Select, Switch } from '../ui';

export default function MemberHome() {
  const gym = useMembership();
  const { orgId, timezone, child, payer, mayPay } = gym;
  const your = child ? `${child.firstName}’s` : 'My';
  const path = { orgId };
  const [methodTick, setMethodTick] = useState(0);
  const labels = useTestLabels(methodTick);
  const [openInvoice, setOpenInvoice] = useState<Invoice>();

  const documents = useLoad<MyDocument[]>(() => api.GET('/v1/my/orgs/{orgId}/documents', { params: { path } }), [orgId]);
  const settings = useLoad<BillingSettings>(() => api.GET('/v1/my/orgs/{orgId}/billing-settings', { params: { path } }), [orgId]);
  const subscriptions = useLoad<Subscription[]>(() => api.GET('/v1/my/orgs/{orgId}/subscriptions', { params: { path } }), [orgId]);
  const reservations = useLoad<MyReservation[]>(() => api.GET('/v1/my/orgs/{orgId}/reservations', { params: { path } }), [orgId]);
  const checkin = useLoad<MyCheckinSettings>(() => api.GET('/v1/my/orgs/{orgId}/checkin-settings', { params: { path } }), [orgId]);
  const rules = checkin.data;
  // So that check-in appears when it opens, on a page left open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const [showCode, setShowCode] = useState(false);
  const range = useMemo(() => {
    const now = Date.now();
    return { from: new Date(now).toISOString(), to: new Date(now + 14 * 86_400_000).toISOString() };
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

  const unsigned = (documents.data ?? []).filter((d) => !d.signed);
  const reservedIds = new Set((reservations.data ?? []).map((r) => r.sessionId));
  const bookable = (sessions.data ?? []).filter((s) => !reservedIds.has(s.id) && s.status === 'scheduled');
  const current = (subscriptions.data ?? []).filter((s) => s.status === 'active' || s.status === 'past_due');

  return (
    <div className="space-y-6">
      <TodaysWorkout orgId={orgId} />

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

      <Card
        title={child ? `${your} check-in code` : 'Check-in code'}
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
              <MembershipRow key={sub.id} orgId={orgId} sub={sub} settings={settings.data} plans={plans.data} methods={(mayPay && methods.data) || []} labels={labels} onChanged={refreshBilling} />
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

      <Card title={child ? `${your} upcoming classes` : 'Upcoming classes'}>
        <ErrorNote>{reservations.error}</ErrorNote>
        {!reservations.data && !reservations.error && <Loading />}
        {reservations.data?.length === 0 && <p className="text-sm text-muted">{child ? `${child.firstName} is not booked into a class yet.` : 'You have not booked a class yet.'} Pick one below.</p>}
        {reservations.data && reservations.data.length > 0 && (
          <ul aria-label="My upcoming classes" className="divide-y divide-border">
            {reservations.data.map((r) => {
              const own = classBooking(r);
              return (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{r.session.name}</span>{' '}
                    {r.status === 'booked' ? <Badge tone="good">Booked</Badge> : <Badge tone="warn">Waitlist #{r.waitlistPosition}</Badge>}{' '}
                    {r.checkedIn && <Badge tone="info">Checked in</Badge>}
                    <span className="block text-muted">
                      {formatDayTime(r.session.startsAt, r.session.timezone)}
                      {rules && opensToday(own, rules, now) && ` · ${opensAtLabel(own, rules)}`}
                    </span>
                    <With coaches={r.session.coaches} profiles={coaches.data} />
                  </span>
                  <span className="flex flex-wrap gap-2">
                    {rules && canCheckIn(own, rules, now) && <MemberCheckInButton orgId={orgId} booking={own} settings={rules} onDone={reservations.reload} />}
                    {!r.checkedIn && (
                      <ActionButton
                        variant="danger"
                        confirm={{
                          title: r.status === 'booked' ? 'Cancel this booking?' : 'Leave the waitlist?',
                          body: `${r.session.name}, ${formatDayTime(r.session.startsAt, r.session.timezone)}. ${r.status === 'booked' ? 'Your spot goes to the next person on the waitlist and any class credit is returned.' : 'You lose your place in the queue.'}`,
                          action: r.status === 'booked' ? 'Cancel booking' : 'Leave waitlist',
                        }}
                        onAction={async () => {
                          const result = await api.DELETE('/v1/my/orgs/{orgId}/reservations/{reservationId}', {
                            params: { path: { orgId, reservationId: r.id } },
                          });
                          const message = failure(result, 'Could not cancel');
                          if (message) return message;
                          refreshBookings();
                        }}
                      >
                        {r.status === 'booked' ? 'Cancel booking' : 'Leave waitlist'}
                      </ActionButton>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <MyAppointments onChanged={refreshBilling} />

      <Card title={child ? `Book a class for ${child.firstName}` : 'Book a class'}>
        <ErrorNote>{sessions.error}</ErrorNote>
        {!sessions.data && !sessions.error && <Loading />}
        {sessions.data && bookable.length === 0 && (
          <p className="text-sm text-muted">
            {sessions.data.length === 0 ? 'No classes are scheduled in the next two weeks.' : `${child ? `${child.firstName} is` : 'You are'} booked into every class in the next two weeks.`}
          </p>
        )}
        {bookable.length > 0 && (
          <ul aria-label="Classes to book" className="divide-y divide-border">
            {bookable.map((s) => {
              const full = s.bookedCount >= s.capacity;
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{s.name}</span>
                    <span className="block text-muted">
                      {formatDayTime(s.startsAt, s.timezone)} · {full ? `Full, ${s.waitlistCount} waiting` : `${s.capacity - s.bookedCount} of ${s.capacity} spots left`}
                      {s.access.coveredBy?.usesCredit && ` · uses one class from ${s.access.coveredBy.planName}`}
                    </span>
                    <With coaches={s.coaches} profiles={coaches.data} />
                    {s.access.refusal && (
                      <span className="mt-1 block">
                        {s.access.refusal.message}{' '}
                        {s.access.refusal.plans.length > 0 && (
                          <a href="#buy-a-plan" className="text-brand-ink underline">
                            See plans
                          </a>
                        )}
                      </span>
                    )}
                  </span>
                  {s.access.covered && (
                    <ActionButton
                      variant={full ? 'secondary' : 'primary'}
                      busy="Booking…"
                      onAction={async () => {
                        const result = await api.POST('/v1/my/orgs/{orgId}/reservations', { params: { path }, body: { sessionId: s.id } });
                        const message = failure(result, 'Could not book');
                        if (message) return message;
                        refreshBookings();
                      }}
                    >
                      {full ? 'Join waitlist' : 'Book'}
                    </ActionButton>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted">Classes for the next two weeks, at the time where they take place.</p>
      </Card>

      <Card title={child ? `Buy a plan for ${child.firstName}` : 'Buy a plan'} id="buy-a-plan">
        <ErrorNote>{plans.error ?? methods.error}</ErrorNote>
        {!mayPay && (
          <p className="text-sm text-muted">
            {payer ? `${payer.name} pays for your family.` : 'Nobody is set up to pay for your family.'} The gym can sell {child?.firstName} a plan at the front desk, or change who pays.
          </p>
        )}
        {mayPay && (!plans.data || !methods.data) && !plans.error && !methods.error && <Loading />}
        {mayPay && plans.data && methods.data && (
          <div className="space-y-5">
            {plans.data.length === 0 ? (
              <p className="text-sm text-muted">This gym has no plans for sale online. Ask at the front desk.</p>
            ) : methods.data.length > 0 ? (
              <BuyForm orgId={orgId} plans={plans.data} methods={methods.data} labels={labels} onBought={refreshBilling} onAttempted={refreshBilling} />
            ) : (
              <>
                <ul className="divide-y divide-border text-sm">
                  {plans.data.map((plan) => (
                    <li key={plan.id} className="flex flex-wrap justify-between gap-2 py-2">
                      <span>
                        <span className="font-medium">{plan.name}</span>
                        <span className="block text-xs text-muted">{planHint(plan)}</span>
                      </span>
                      <span>{formatMoney(plan.totalAmount, plan.currency)}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-sm text-muted">To buy online, save a payment method first. You can also pay at the front desk.</p>
              </>
            )}
            <div className="border-t border-border pt-4">
              <h3 className="mb-2 text-sm font-semibold">{child ? 'Your own payment methods' : 'Payment methods'}</h3>
              {methods.data.length > 0 && (
                <ul className="mb-3 divide-y divide-border text-sm">
                  {methods.data.map((method) => (
                    <li key={method.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span>
                        {methodLabel(method, labels)} {method.isDefault && <Badge>Default</Badge>}
                      </span>
                      <ActionButton
                        variant="danger"
                        confirm={{ title: 'Remove payment method?', body: `Remove “${methodLabel(method, labels)}”?`, action: 'Remove' }}
                        onAction={async () => {
                          const result = await api.DELETE('/v1/my/orgs/{orgId}/payment-methods/{methodId}', {
                            params: { path: { orgId, methodId: method.id } },
                          });
                          const message = failure(result, 'Could not remove the payment method');
                          if (message) return message;
                          methods.reload();
                        }}
                      >
                        Remove
                      </ActionButton>
                    </li>
                  ))}
                </ul>
              )}
              <AddMyPaymentMethod orgId={orgId} methods={methods} onAdded={() => setMethodTick((t) => t + 1)} />
            </div>
          </div>
        )}
      </Card>

      <Card title={child ? `${your} invoices` : 'Invoices'}>
        <ErrorNote>{invoices.error}</ErrorNote>
        {!invoices.data && !invoices.error && <Loading />}
        {invoices.data?.length === 0 && <p className="text-sm text-muted">No invoices yet. They appear here when something is bought.</p>}
        {invoices.data && invoices.data.length > 0 && (
          <ul aria-label="My invoices" className="divide-y divide-border text-sm">
            {invoices.data.map((invoice) => (
              <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <button type="button" onClick={() => setOpenInvoice(invoice)} className="text-left font-medium text-brand-ink underline">
                    {invoice.description}
                  </button>
                  <span className="block text-xs text-muted">
                    {formatDate(invoice.createdAt, timezone)}
                    {forWhom(invoice, child?.personId ?? gym.personId)}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  {formatMoney(invoice.amount, invoice.currency)} <InvoiceStatus invoice={invoice} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {!child && <MessagePreferencesCard gym={gym} />}
      {openInvoice && (
        <Modal title="Invoice" onClose={() => setOpenInvoice(undefined)} wide>
          <MyInvoice invoice={openInvoice} />
        </Modal>
      )}
    </div>
  );
}

/** Says whom an invoice is for, or who pays it, where that is not the person whose list it is in. */
function forWhom(invoice: Invoice, personId: string): string {
  if (invoice.personId !== personId) return ` · for ${invoice.personName}`;
  return invoice.payer ? ` · paid by ${invoice.payer.name}` : '';
}

/** Who coaches a class. A name opens the profile of a coach who has written one. */
function With({ coaches, profiles = [] }: { coaches: ClassCoach[]; profiles?: PublicCoach[] | undefined }) {
  const [open, setOpen] = useState<PublicCoach>();
  if (coaches.length === 0) return null;
  return (
    <span className="block text-muted">
      With{' '}
      {coaches.map((c, i) => {
        const profile = profiles.find((p) => p.userId === c.userId && (p.bio || p.photoUrl));
        return (
          <Fragment key={c.userId}>
            {i > 0 && ' and '}
            {profile ? (
              <button type="button" className="text-brand-ink underline" onClick={() => setOpen(profile)}>
                {c.name}
              </button>
            ) : (
              c.name
            )}
          </Fragment>
        );
      })}
      {open && (
        <Modal title={open.name} onClose={() => setOpen(undefined)}>
          <span className="flex items-start gap-4 text-text">
            <CoachPhoto coach={open} />
            <span className="min-w-0 whitespace-pre-wrap">{open.bio}</span>
          </span>
        </Modal>
      )}
    </span>
  );
}

function MyInvoice({ invoice }: { invoice: Invoice }) {
  const { orgId, timezone } = useMembership();
  const detail = useLoad<InvoiceDetail>(
    () => api.GET('/v1/my/orgs/{orgId}/invoices/{invoiceId}', { params: { path: { orgId, invoiceId: invoice.id } } }),
    [orgId, invoice.id],
  );
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        {formatDate(invoice.createdAt, timezone)} <InvoiceStatus invoice={invoice} />
        {invoice.payer && ` For ${invoice.personName}, paid by ${invoice.payer.name}.`}
      </p>
      <ErrorNote>{detail.error}</ErrorNote>
      {!detail.data && !detail.error && <Loading />}
      {detail.data && <InvoiceBreakdown invoice={detail.data} />}
    </div>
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

function MembershipRow({
  orgId,
  sub,
  settings,
  plans = [],
  paidForOther = false,
  methods,
  labels,
  onChanged,
}: {
  orgId: string;
  sub: Subscription;
  /** What members may do about holds and plans. */
  settings: BillingSettings | undefined;
  plans: Plan[] | undefined;
  /** Listed because the member pays for it. */
  paidForOther?: boolean;
  methods: PaymentMethod[];
  labels: Record<string, string>;
  onChanged: () => void;
}) {
  const [changing, setChanging] = useState(false);
  const { personId, payer, mayPay } = useMembership();
  // A change of plan is up to whoever pays.
  const decides = paidForOther || (sub.paidBy ? sub.paidBy.personId === personId : mayPay || !payer);
  const subPath = { orgId, subscriptionId: sub.id };
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
      <span className="min-w-0">
        <span className="font-medium">{paidForOther ? `${sub.personName}: ${sub.planName}` : sub.planName}</span> <SubscriptionStatus subscription={sub} />
        {sub.paidBy && !paidForOther && <span className="block text-muted">Paid by {sub.paidBy.name}</span>}
        <span className="block text-muted">
          Credits: {subscriptionCredits(sub)}
          {membershipOutlook(sub).map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </span>
        {sub.status === 'past_due' && <span className="block text-danger">A payment failed. Choose another payment method to try again.</span>}
      </span>
      {sub.kind === 'recurring' && (
        <span className="flex flex-wrap gap-2">
          {!paidForOther && <MemberHoldActions orgId={orgId} sub={sub} settings={settings} onChanged={onChanged} />}
          {decides && <MemberPlanActions orgId={orgId} sub={sub} settings={settings} plans={plans} methods={methods.map((m) => ({ id: m.id, label: methodLabel(m, labels) }))} onChanged={onChanged} />}
          {methods.length > 0 && (
            <Button small variant="secondary" onClick={() => setChanging(true)}>
              Change payment method
            </Button>
          )}
          {sub.cancelAtPeriodEnd ? (
            <ActionButton
              onAction={async () => {
                const result = await api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/resume', { params: { path: subPath } });
                const message = failure(result, 'Could not resume');
                if (message) return message;
                onChanged();
              }}
            >
              Keep membership
            </ActionButton>
          ) : (
            <CancelMembershipButton
              variant="danger"
              confirm={{
                title: 'Cancel membership?',
                body: `${sub.planName} stays active until ${sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, sub.timezone) : 'the end of the period you paid for'} and is not charged again.`,
                action: 'Cancel membership',
              }}
              onCancel={async (reason) => {
                const result = await api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/cancel', { params: { path: subPath }, body: { atPeriodEnd: true, reason } });
                const message = failure(result, 'Could not cancel');
                if (message) return message;
                onChanged();
              }}
            >
              Cancel membership
            </CancelMembershipButton>
          )}
        </span>
      )}
      {changing && (
        <Modal title="Change payment method" onClose={() => setChanging(false)}>
          <Form
            submit="Use this method"
            onCancel={() => setChanging(false)}
            onSubmit={async (form) => {
              const result = await api.PUT('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/payment-method', {
                params: { path: subPath },
                body: { paymentMethodId: String(form.get('paymentMethodId')) },
              });
              const message = failure(result, 'Could not change the payment method');
              if (message) return message;
              setChanging(false);
              onChanged();
            }}
          >
            <p className="text-sm text-muted">Future charges for {sub.planName} go to this method. An overdue payment is retried on it straight away.</p>
            <Select label="Payment method" name="paymentMethodId">
              {methods.map((method) => (
                <option key={method.id} value={method.id}>
                  {methodLabel(method, labels)}
                </option>
              ))}
            </Select>
          </Form>
        </Modal>
      )}
    </li>
  );
}

function BuyForm({
  orgId,
  plans,
  methods,
  labels,
  onBought,
  onAttempted,
}: {
  orgId: string;
  plans: Plan[];
  methods: PaymentMethod[];
  labels: Record<string, string>;
  onBought: () => void;
  onAttempted: () => void;
}) {
  const [planId, setPlanId] = useState(plans[0]!.id);
  const [bought, setBought] = useState<string>();
  const request = useRequestId();
  const plan = plans.find((p) => p.id === planId) ?? plans[0]!;
  const [startsOn, setStartsOn] = useState('');
  const charge = useFirstCharge(orgId, plan, startsOn, true);
  return (
    <Form
      submit={charge.data ? `Buy for ${formatMoney(charge.data.amount, plan.currency)}` : 'Buy'}
      disabled={charge.loading || !charge.data}
      busy="Paying…"
      onSubmit={async (form) => {
        setBought(undefined);
        const result = await api.POST('/v1/my/orgs/{orgId}/subscriptions', {
          params: { path: { orgId } },
          body: {
            requestId: request.idFor(),
            planId: plan.id,
            payment: { type: 'method', paymentMethodId: String(form.get('paymentMethodId')) },
            ...(plan.kind === 'recurring' && startsOn ? { startsOn } : {}),
          },
        });
        request.settle(result);
        const message = failure(result, 'Could not complete the purchase');
        if (message) {
          onAttempted();
          // This form cannot be closed and opened again.
          if (errorCode(result.error) === 'already_sent') return `${message}. Reload this page to buy something else.`;
          return message;
        }
        setBought(plan.name);
        onBought();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="Plan" value={planId} onChange={(event) => setPlanId(event.target.value)} hint={planHint(plan)}>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {formatMoney(p.totalAmount, p.currency)}
            </option>
          ))}
        </Select>
        <Select label="Pay with" name="paymentMethodId" defaultValue={methods.find((m) => m.isDefault)?.id ?? methods[0]?.id}>
          {methods.map((method) => (
            <option key={method.id} value={method.id}>
              {methodLabel(method, labels)}
            </option>
          ))}
        </Select>
      </div>
      <StartDay plan={plan} charge={charge} value={startsOn} onChange={setStartsOn} />
      {bought && (
        <p role="status" className="text-sm text-success">
          You bought {bought}.
        </p>
      )}
    </Form>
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
