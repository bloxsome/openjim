'use client';

import Link from 'next/link';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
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
import { addDays, dayKey, formatDate, formatDayTime, formatMoney, formatTime, planHint, text, todayIn, zoneNote } from '@/lib/format';
import { useLoad, useRequestId } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { ActionButton, Badge, Button, Capacity, ErrorNote, Field, Form, Loading, Modal, Select, Switch } from '../ui';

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

  // Waivers lead the page while something is unsigned, and stay there until the visit ends so that signing shows its result in place.
  const [hadUnsigned, setHadUnsigned] = useState(false);
  useEffect(() => {
    if (unsigned.length > 0) setHadUnsigned(true);
  }, [unsigned.length]);
  const waivers = (documents.error || !!documents.data?.length) && (
    <Section title="Waivers" className={hadUnsigned ? `rounded-xl border bg-surface ${unsigned.length > 0 ? 'border-warning/45' : 'border-border'}` : ''}>
      <ErrorNote>{documents.error}</ErrorNote>
      {documents.data && documents.data.length > 0 && unsigned.length === 0 && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <Badge tone="good">All signed</Badge> <span className="text-muted">{documents.data.map((d) => d.name).join(', ')}</span>
        </p>
      )}
      {unsigned.length > 0 && (
        <div className="space-y-5">
          <p className="text-sm text-muted">Read and sign {unsigned.some((d) => d.required) ? 'before you book a class' : 'these documents'}.</p>
          {unsigned.map((doc) => (
            <SignWaiver key={`${doc.id}:${doc.version}`} orgId={orgId} doc={doc} onSigned={documents.reload} />
          ))}
        </div>
      )}
    </Section>
  );

  const days = [...new Set(bookable.map((s) => dayKey(s.startsAt, s.timezone)))];

  return (
    <div className="space-y-6">
      {hadUnsigned && waivers}

      <div className="space-y-6 lg:grid lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start lg:gap-x-6 lg:gap-y-6 lg:space-y-0">
        <Section title={child ? `${your} upcoming classes` : 'Upcoming classes'} className={`${PANEL} lg:col-start-1 lg:row-start-1`}>
          <ErrorNote>{reservations.error}</ErrorNote>
          {!reservations.data && !reservations.error && <Loading />}
          {reservations.data?.length === 0 && (
            <p className="text-sm text-muted">
              {child ? `${child.firstName} is not booked into a class yet.` : 'You have not booked a class yet.'} Pick one below.
            </p>
          )}
          {reservations.data && reservations.data.length > 0 && (
            <ul aria-label="My upcoming classes" className="-my-1 divide-y divide-border">
              {reservations.data.map((r) => {
                const own = classBooking(r);
                return (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm">
                    <span className="min-w-0">
                      <span className="text-base font-semibold">{r.session.name}</span>{' '}
                      {r.status === 'booked' ? <Badge tone="good">Booked</Badge> : <Badge tone="warn">Waitlist #{r.waitlistPosition}</Badge>}{' '}
                      {r.checkedIn && <Badge tone="info">Checked in</Badge>}
                      <span className="tabular-nums block">{formatDayTime(r.session.startsAt, r.session.timezone)}</span>
                      {rules && opensToday(own, rules, now) && <span className="block text-muted">{opensAtLabel(own, rules)}</span>}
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
        </Section>

        <aside aria-label={child ? `${child.firstName}’s membership` : 'Membership'} className={`${PANEL} divide-y divide-border lg:sticky lg:top-20 lg:col-start-2 lg:row-span-2 lg:row-start-1`}>
          <TodaysWorkout orgId={orgId} />

          <Section title={`${your} memberships`}>
            <ErrorNote>{subscriptions.error}</ErrorNote>
            {!subscriptions.data && !subscriptions.error && <Loading />}
            {subscriptions.data && current.length === 0 && (
              <p className="text-sm text-muted">
                {child ? `${child.firstName} has` : 'You have'} no active membership or class pack.{' '}
                {mayPay ? (
                  <>
                    <a href="#buy-a-plan" className="text-brand-ink underline">
                      Buy a plan
                    </a>{' '}
                    below to book classes.
                  </>
                ) : (
                  'Ask the gym about one.'
                )}
              </p>
            )}
            {current.length > 0 && (
              <ul className="-my-3 divide-y divide-border">
                {current.map((sub) => (
                  <MembershipRow key={sub.id} orgId={orgId} sub={sub} settings={settings.data} plans={plans.data} methods={(mayPay && methods.data) || []} labels={labels} onChanged={refreshBilling} />
                ))}
              </ul>
            )}
          </Section>

          {!!paidFor.data?.length && (
            <Section title="Memberships you pay for">
              <ul aria-label="Memberships you pay for" className="-my-3 divide-y divide-border">
                {paidFor.data.map((sub) => (
                  <MembershipRow key={sub.id} orgId={orgId} sub={sub} paidForOther settings={settings.data} plans={plans.data} methods={methods.data ?? []} labels={labels} onChanged={refreshBilling} />
                ))}
              </ul>
            </Section>
          )}
        </aside>

        <div className="space-y-6 lg:col-start-1 lg:row-start-2">
          <MyAppointments onChanged={refreshBilling} />

          <section className={`${PANEL} scroll-mt-20 overflow-hidden`}>
            <div className="p-4 pb-3 sm:p-6 sm:pb-4">
              <h2 className="font-display text-lg">{child ? `Book a class for ${child.firstName}` : 'Book a class'}</h2>
              <p className="mt-0.5 text-sm text-muted">The next two weeks, at the time where each class takes place.</p>
              <div className="mt-3 space-y-3 empty:hidden">
                <ErrorNote>{sessions.error}</ErrorNote>
                {!sessions.data && !sessions.error && <Loading />}
                {sessions.data && bookable.length === 0 && (
                  <p className="text-sm text-muted">
                    {sessions.data.length === 0 ? 'No classes are scheduled in the next two weeks.' : `${child ? `${child.firstName} is` : 'You are'} booked into every class in the next two weeks.`}
                  </p>
                )}
                {days.length > 2 && (
                  <nav aria-label="Jump to a day" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:-mx-6 sm:px-6">
                    {days.map((day) => (
                      <a
                        key={day}
                        href={`#day-${day}`}
                        className="flex min-h-9 shrink-0 items-center rounded-full border border-border-strong px-3 text-sm font-semibold whitespace-nowrap transition-colors hover:border-muted hover:bg-sunken/60 coarse:min-h-11"
                      >
                        {dayChip(day, todayIn(bookable[0]!.timezone))}
                      </a>
                    ))}
                  </nav>
                )}
              </div>
            </div>
            {bookable.length > 0 && (
              <ul aria-label="Classes to book">
                {bookable.map((s, index) => {
                  const full = s.bookedCount >= s.capacity;
                  const day = dayKey(s.startsAt, s.timezone);
                  const before = bookable[index - 1];
                  const firstOfDay = !before || dayKey(before.startsAt, before.timezone) !== day;
                  const [time, note] = [formatTime(s.startsAt, s.timezone), zoneNote(s.startsAt, s.timezone)];
                  const whole = formatDayTime(s.startsAt, s.timezone);
                  // The day is in the heading; it stays in the row's text for screen readers, which meet the row on its own.
                  const said = whole.endsWith(time + note) ? whole.slice(0, whole.length - (time + note).length) : undefined;
                  return (
                    <li key={s.id} className={firstOfDay ? '' : 'border-t border-border'}>
                      {firstOfDay && (
                        <h3 id={`day-${day}`} className="scroll-mt-20 border-y border-border bg-sunken/55 px-4 py-1.5 text-sm font-semibold sm:px-6">
                          {dayHeading(day, todayIn(s.timezone))}
                        </h3>
                      )}
                      <div className="grid grid-cols-[4.25rem_minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-3 text-sm sm:grid-cols-[5rem_minmax(0,1fr)_auto] sm:px-6">
                        <span className="tabular-nums pt-px font-semibold">
                          {said === undefined ? (
                            whole
                          ) : (
                            <>
                              <span className="sr-only">{said}</span>
                              {time}
                              {note && <span className="block text-xs font-normal text-muted">{note}</span>}
                            </>
                          )}
                        </span>
                        <span className="min-w-0">
                          <span className="text-base leading-snug font-semibold">{s.name}</span>
                          <With coaches={s.coaches} profiles={coaches.data} />
                          <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <Capacity booked={s.bookedCount} capacity={s.capacity} waitlist={s.waitlistCount} />
                            {!full && <span className="text-muted">{s.capacity - s.bookedCount} left</span>}
                          </span>
                          {s.access.coveredBy?.usesCredit && <span className="mt-1 block text-xs text-muted">Uses one class from {s.access.coveredBy.planName}</span>}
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
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>

      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
        <Section title={child ? `Buy a plan for ${child.firstName}` : 'Buy a plan'} id="buy-a-plan" className={PANEL}>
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
                      <li key={plan.id} className="flex justify-between gap-3 py-2.5">
                        <span className="min-w-0">
                          <span className="font-semibold">{plan.name}</span>
                          <span className="block text-xs text-muted">{planHint(plan)}</span>
                        </span>
                        <span className="tabular-nums font-semibold">{formatMoney(plan.totalAmount, plan.currency)}</span>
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
        </Section>

        <div className={`${PANEL} divide-y divide-border`}>
          <Section title={child ? `${your} invoices` : 'Invoices'}>
            <ErrorNote>{invoices.error}</ErrorNote>
            {!invoices.data && !invoices.error && <Loading />}
            {invoices.data?.length === 0 && <p className="text-sm text-muted">No invoices yet. They appear here when something is bought.</p>}
            {invoices.data && invoices.data.length > 0 && (
              <ul aria-label="My invoices" className="-my-2 divide-y divide-border text-sm">
                {invoices.data.map((invoice) => (
                  <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <span className="min-w-0">
                      <button type="button" onClick={() => setOpenInvoice(invoice)} className="text-left font-semibold text-brand-ink underline coarse:py-1.5">
                        {invoice.description}
                      </button>
                      <span className="block text-xs text-muted">
                        {formatDate(invoice.createdAt, timezone)}
                        {forWhom(invoice, child?.personId ?? gym.personId)}
                      </span>
                    </span>
                    <span className="tabular-nums flex items-center gap-2">
                      {formatMoney(invoice.amount, invoice.currency)} <InvoiceStatus invoice={invoice} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {!child && <MessagePreferencesSection gym={gym} />}
          {!hadUnsigned && waivers}
        </div>
      </div>

      {openInvoice && (
        <Modal title="Invoice" onClose={() => setOpenInvoice(undefined)} wide>
          <MyInvoice invoice={openInvoice} />
        </Modal>
      )}
    </div>
  );
}

const PANEL = 'rounded-xl border border-border bg-surface';

/** One titled part of the page. Several of them share a panel, so that the page is not a stack of look-alike cards. */
function Section({ title, id, className = '', children }: { title: string; id?: string; className?: string; children: ReactNode }) {
  return (
    <section id={id} className={`scroll-mt-20 p-4 sm:p-6 ${className}`}>
      <h2 className="font-display mb-3 text-lg">{title}</h2>
      {children}
    </section>
  );
}

const calendarDay = (day: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
const relativeDay = (day: string, today: string) => (day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : undefined);
/** Today, Tomorrow, or Saturday, Dec 26 */
const dayHeading = (day: string, today: string) => {
  const date = calendarDay(day, { weekday: 'long', month: 'short', day: 'numeric' });
  const near = relativeDay(day, today);
  return near ? `${near}, ${date}` : date;
};
/** Today, or Sat 26 */
const dayChip = (day: string, today: string) => relativeDay(day, today) ?? `${calendarDay(day, { weekday: 'short' })} ${Number(day.slice(8))}`;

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

function MessagePreferencesSection({ gym }: { gym: MemberOf }) {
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
    <Section title="Messages from the gym">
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
    </Section>
  );
}

function SignWaiver({ orgId, doc, onSigned }: { orgId: string; doc: MyDocument; onSigned: () => void }) {
  const { child } = useMembership();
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
        <span className="font-semibold">{paidForOther ? `${sub.personName}: ${sub.planName}` : sub.planName}</span> <SubscriptionStatus subscription={sub} />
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
        <p role="status" className="text-sm font-medium text-success">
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
    <Section title="Today’s workout">
      <ul className="space-y-3">
        {workouts.data.map((w) => (
          <li key={w.id}>
            <Link href="/member/workouts" className="font-semibold text-brand-ink underline">
              {w.title}
            </Link>
            <span className="block text-sm text-muted">{[w.program.name, ...w.parts.map((p) => p.title)].join(', ')}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
