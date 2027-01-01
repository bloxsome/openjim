'use client';

import { bookingKey } from '@openjim/api-client';
import Link from 'next/link';
import { useState } from 'react';
import { appointmentWhen, BookingStatus, paymentWords } from '@/components/appointment-words';
import { repeats } from '@/components/appointment-series';
import { SlotPicker } from '@/components/appointment-slots';
import { AddMyPaymentMethod } from '@/components/billing';
import { methodLabel, useTestLabels } from '@/components/payment-method-label';
import { Few } from '@/components/few';
import { appointmentBooking, canCheckIn, MemberCheckInButton, opensAtLabel, opensToday } from '@/components/member-checkin';
import { api, failure, type AppointmentSlot, type MyAppointment, type MyAppointmentType, type MyCheckinSettings, type PaymentMethod } from '@/lib/api';
import { formatDayTime, formatMoney } from '@/lib/format';
import { useLoad, useNow, useRequestId, type Loaded } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { ActionButton, Badge, Button, Card, ErrorNote, Form, Loading, Modal, Select } from '@/app/ui';

export function useMyAppointmentTypes() {
  const { orgId } = useMembership();
  return useLoad<MyAppointmentType[]>(() => api.GET('/v1/my/orgs/{orgId}/appointment-types', { params: { path: { orgId } } }), [orgId]);
}
export function useMyAppointments(all = false) {
  const { orgId } = useMembership();
  return useLoad<MyAppointment[]>(() => api.GET('/v1/my/orgs/{orgId}/appointments', { params: { path: { orgId }, query: all ? { all: 'true' } : {} } }), [orgId, all]);
}

/** What is coming up, on the page people book on. Nothing for those without an appointment. */
export function MyAppointments({ types, onChanged }: { types: MyAppointmentType[]; onChanged: () => void }) {
  const { child } = useMembership();
  const appointments = useMyAppointments();
  if (!appointments.error && !appointments.data?.length) return null;
  return (
    <Card title={child ? `${child.firstName}’s upcoming appointments` : 'Upcoming appointments'}>
      <UpcomingAppointments appointments={appointments} types={types} onChanged={onChanged} />
    </Card>
  );
}

export function UpcomingAppointments({ appointments, types, onChanged }: { appointments: Loaded<MyAppointment[]>; types: MyAppointmentType[]; onChanged: () => void }) {
  const { orgId } = useMembership();
  const checkin = useLoad<MyCheckinSettings>(() => api.GET('/v1/my/orgs/{orgId}/checkin-settings', { params: { path: { orgId } } }), [orgId]);
  const rules = checkin.data;
  const now = useNow();
  const [moving, setMoving] = useState<MyAppointment>();
  const changed = () => {
    appointments.reload();
    onChanged();
  };
  return (
    <>
      <ErrorNote>{appointments.error}</ErrorNote>
      {!appointments.data && !appointments.error && <Loading />}
      {appointments.data?.length === 0 && <p className="text-sm text-muted">You have no appointment coming up.</p>}
      {!!appointments.data?.length && (
        <Few items={appointments.data} few={2} noun="appointments">
          {(shown) => (
            <ul aria-label="My upcoming appointments" className="-my-3 divide-y divide-border">
              {shown.map((a) => {
                const own = appointmentBooking(a);
                return (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                    <span className="min-w-0">
                      <span className="font-semibold">{a.type.name}</span> with {a.coach.name} <BookingStatus booking={a} /> {a.checkedIn && <Badge tone="info">Checked in</Badge>}
                      <span className="block tabular-nums">{appointmentWhen(a)}</span>
                      <span className="block text-muted">
                        {a.location.name} · {paymentWords(a.payment, a.location.timezone)}
                        {a.series && ` · ${repeats(a.series)}`}
                        {rules && opensToday(own, rules, now) && ` · ${opensAtLabel(own, rules)}`}
                      </span>
                      {a.canCancel && !a.canReschedule && <span className="block text-muted">It could be moved until {formatDayTime(a.changeUntil, a.location.timezone)}. Call the gym if you need another time.</span>}
                    </span>
                    <span className="flex flex-wrap gap-2">
                      {rules && canCheckIn(own, rules, now) && <MemberCheckInButton orgId={orgId} booking={own} settings={rules} onDone={appointments.reload} />}
                      {a.canReschedule && (
                        <Button small variant="secondary" onClick={() => setMoving(a)}>
                          Change time
                        </Button>
                      )}
                      {a.canCancel && (
                        <ActionButton
                          variant="danger"
                          confirm={{ title: 'Cancel this appointment?', body: `${a.type.name} with ${a.coach.name}, ${appointmentWhen(a)}. ${a.cancelNow}`, action: 'Cancel appointment' }}
                          onAction={async () => {
                            const result = await api.DELETE('/v1/my/orgs/{orgId}/appointments/{bookingId}', { params: { path: { orgId, bookingId: a.id } } });
                            const message = failure(result, 'Could not cancel');
                            if (message) return message;
                            changed();
                          }}
                        >
                          Cancel
                        </ActionButton>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Few>
      )}
      {moving && (
        <Modal wide title={`Change ${moving.type.name}`} onClose={() => setMoving(undefined)}>
          <MoveMine
            appointment={moving}
            type={types.find((t) => t.id === moving.type.id)}
            onCancel={() => setMoving(undefined)}
            onDone={() => {
              setMoving(undefined);
              changed();
            }}
          />
        </Modal>
      )}
    </>
  );
}

function MoveMine({ appointment: a, type, onCancel, onDone }: { appointment: MyAppointment; type: MyAppointmentType | undefined; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useMembership();
  const [slot, setSlot] = useState<AppointmentSlot>();
  const [tick, setTick] = useState(0);
  return (
    <Form
      submit="Change to this time"
      busy="Changing…"
      onCancel={onCancel}
      onSubmit={async () => {
        if (!slot) return 'Choose a new time.';
        const { coachUserId, locationId, startsAt } = slot;
        const result = await api.POST('/v1/my/orgs/{orgId}/appointments/{bookingId}/reschedule', { params: { path: { orgId, bookingId: a.id } }, body: { coachUserId, locationId, startsAt } });
        const message = failure(result, 'Could not change the time');
        if (!message) return onDone();
        setTick(tick + 1);
        return message;
      }}
    >
      <p className="text-sm">
        Now {appointmentWhen(a)} with {a.coach.name}. What paid for it stays with it.
      </p>
      <SlotPicker
        // A type the gym no longer offers can still be moved, with the same coach.
        type={type ?? { coaches: [a.coach], locations: [a.location], bookingHorizonDays: 28, capacity: 1 }}
        coachUserId={type && !type.coaches.some((c) => c.userId === a.coach.userId) ? '' : a.coach.userId}
        read={(query) => api.GET('/v1/my/orgs/{orgId}/appointment-types/{typeId}/slots', { params: { path: { orgId, typeId: a.type.id }, query: { ...query, moving: a.id } } })}
        reads={`${a.id}:${tick}`}
        value={slot}
        onChange={setSlot}
      />
    </Form>
  );
}

const priceOf = (type: MyAppointmentType) =>
  type.totalAmount === null ? 'With a membership or pack' : type.totalAmount === 0 ? 'Free' : formatMoney(type.totalAmount, type.currency);

function TypeChoice({ types, chosen, onChoose }: { types: MyAppointmentType[]; chosen: MyAppointmentType | undefined; onChoose: (type: MyAppointmentType) => void }) {
  return (
    <ul aria-label="What to book" className="mb-5 grid gap-2 sm:grid-cols-2">
      {types.map((t) => (
        <li key={t.id}>
          <button
            type="button"
            aria-pressed={t.id === chosen?.id}
            onClick={() => onChoose(t)}
            className={`flex h-full w-full flex-col items-start rounded-md border p-3 text-left text-sm transition-colors ${t.id === chosen?.id ? 'border-brand-ink bg-brand-soft ring-1 ring-brand-ink' : 'border-border-strong hover:border-muted hover:bg-sunken/60'}`}
          >
            <span className="block font-semibold">{t.name}</span>
            <span className="block text-muted">
              {t.durationMinutes} min · {priceOf(t)}
            </span>
            {t.description && <span className="mt-1 block text-muted">{t.description}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The one type a gym offers, which there is nothing to choose from. */
function TypeSummary({ type }: { type: MyAppointmentType }) {
  return (
    <div className="text-sm">
      <p className="font-medium">{type.name}</p>
      <p className="text-muted">
        {type.durationMinutes} min · {priceOf(type)}
      </p>
      {type.description && <p className="mt-1 text-muted">{type.description}</p>}
    </div>
  );
}

/** What stands between someone and paying online for an appointment that nothing covers: who pays for the family, or a method to pay with. */
function NoWayToPay({ methods, onAdded }: { methods: Loaded<PaymentMethod[]>; onAdded: () => void }) {
  const { orgId, child, payer, mayPay } = useMembership();
  return (
    <>
      {!mayPay && (
        <p className="mt-5 border-t border-border pt-4 text-sm">
          {payer ? `${payer.name} pays for your family.` : 'Nobody is set up to pay for your family.'} The gym can book this for {child?.firstName}, or change who pays.
        </p>
      )}
      {methods.data?.length === 0 && (
        <div className="mt-5 border-t border-border pt-4">
          <p className="mb-3 text-sm">To pay for this online, save a payment method first.</p>
          <AddMyPaymentMethod orgId={orgId} methods={methods} onAdded={onAdded} />
        </div>
      )}
    </>
  );
}

/** A membership or pack that covers the appointment, or one of the stored methods when it has a price. Nothing when there is neither. */
function PayWith({ type, methods, labels }: { type: MyAppointmentType; methods: PaymentMethod[]; labels: ReturnType<typeof useTestLabels> }) {
  const covered = type.coveredBy;
  if (!covered && methods.length === 0) return null;
  return (
    <Select label="Pay with" name="pay" defaultValue={covered ? 'plan' : (methods.find((m) => m.isDefault)?.id ?? methods[0]?.id)}>
      {covered && <option value="plan">{covered.usesCredit ? `One credit from ${covered.planName}` : covered.planName}</option>}
      {!!type.totalAmount &&
        methods.map((m) => (
          <option key={m.id} value={m.id}>
            {methodLabel(m, labels)}
          </option>
        ))}
    </Select>
  );
}

/** Choose what, then when and with whom, then how to pay. */
export function BookAppointment({ types, onBooked }: { types: Loaded<MyAppointmentType[]>; onBooked: () => void }) {
  const { orgId, child, mayPay } = useMembership();
  const path = { orgId };
  const [typeId, setTypeId] = useState<string>();
  const list = types.data ?? [];
  const type = list.find((t) => t.id === typeId) ?? (list.length === 1 ? list[0] : undefined);
  const [slot, setSlot] = useState<AppointmentSlot>();
  const [tick, setTick] = useState(0);
  const [methodTick, setMethodTick] = useState(0);
  const labels = useTestLabels(methodTick);
  const methods = useLoad<PaymentMethod[]>(mayPay ? () => api.GET('/v1/my/orgs/{orgId}/payment-methods', { params: { path } }) : null, [orgId, methodTick]);
  const request = useRequestId();
  const [booked, setBooked] = useState<MyAppointment>();
  const priced = !!type?.totalAmount;
  const covered = type?.coveredBy;

  return (
    <Card title={child ? `Book with a coach for ${child.firstName}` : 'Book with a coach'}>
      <ErrorNote>{types.error}</ErrorNote>
      {!types.data && !types.error && <Loading />}
      {types.data?.length === 0 && <p className="text-sm text-muted">This gym has no appointments to book online. Ask at the front desk.</p>}
      {booked && (
        <p role="status" className="oj-rise mb-4 rounded-md border border-success/35 bg-success-soft px-3 py-2 text-sm font-medium text-success">
          Booked: {booked.type.name} with {booked.coach.name}, {appointmentWhen(booked)}.
        </p>
      )}
      {list.length > 1 && (
        <TypeChoice
          types={list}
          chosen={type}
          onChoose={(t) => {
            setTypeId(t.id);
            setSlot(undefined);
            setBooked(undefined);
          }}
        />
      )}
      {type && (
        <Form
          key={type.id}
          submit={priced && !covered ? `Book and pay ${formatMoney(type.totalAmount!, type.currency)}` : 'Book'}
          busy="Booking…"
          disabled={type.totalAmount !== 0 && !covered && !(priced && methods.data?.length)}
          onSubmit={async (form) => {
            setBooked(undefined);
            if (!slot) return 'Choose a time.';
            const methodId = form.get('pay');
            const { coachUserId, locationId, startsAt } = slot;
            const result = await api.POST('/v1/my/orgs/{orgId}/appointments', {
              params: { path },
              body: {
                requestId: request.idFor(bookingKey({ typeId: type.id, coachUserId, locationId, startsAt })),
                typeId: type.id,
                coachUserId,
                locationId,
                startsAt,
                ...(type.totalAmount === 0 ? {} : { payment: methodId && methodId !== 'plan' ? { type: 'method', paymentMethodId: String(methodId) } : { type: 'plan' } }),
              },
            });
            request.settle(result);
            setTick(tick + 1);
            if (result.data) {
              setBooked(result.data);
              setSlot(undefined);
            }
            onBooked();
            return failure(result, 'Could not book');
          }}
        >
          {list.length === 1 && <TypeSummary type={type} />}
          {type.totalAmount === null && !covered ? (
            <p className="text-sm">
              {type.uncovered}{' '}
              <Link href="/member/membership#buy-a-plan" className="text-brand-ink underline">
                See plans
              </Link>
            </p>
          ) : (
            <>
              <SlotPicker
                type={type}
                read={(query) => api.GET('/v1/my/orgs/{orgId}/appointment-types/{typeId}/slots', { params: { path: { orgId, typeId: type.id }, query } })}
                reads={`${type.id}:${tick}`}
                value={slot}
                onChange={setSlot}
              />
              {type.totalAmount !== 0 && <PayWith key={`${covered?.subscriptionId}:${methods.data?.length}`} type={type} methods={methods.data ?? []} labels={labels} />}
              <p className="text-xs text-muted">{type.terms}</p>
            </>
          )}
        </Form>
      )}
      {priced && !covered && <NoWayToPay methods={methods} onAdded={() => setMethodTick((t) => t + 1)} />}
    </Card>
  );
}
