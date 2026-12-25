'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, failure, type Appointment, type AppointmentClient, type AppointmentType, type Body, type Coach, type Location, type Person, type PersonAppointment } from '@/lib/api';
import { BookDialog } from '@/components/appointment-booking';
import { PlaceFields, useOverride } from '@/components/appointment-place';
import { repeats, repeatsWithRest, ScopeField, SeriesDates, type Found, type Scope } from '@/components/appointment-series';
import { CheckInButton } from '@/components/checkin';
import { dayKey, formatDayTime, formatDayTimeRange, fullName, timeKey, zonedToInstant } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, EmptyState, ErrorNote, Form, Loading, Modal, Notice, type Tone } from '@/app/ui';

const STATUS: Record<AppointmentClient['status'], [string, Tone]> = {
  booked: ['Booked', 'good'],
  completed: ['Came', 'info'],
  canceled: ['Canceled', 'neutral'],
  no_show: ['Did not come', 'bad'],
};

export function BookingStatus({ booking: b }: { booking: Pick<AppointmentClient, 'status' | 'late'> }) {
  const [label, tone] = STATUS[b.status];
  return <Badge tone={tone}>{b.status === 'canceled' && b.late ? 'Canceled late' : label}</Badge>;
}

/** What pays for a place, in words. */
export function paymentWords({ kind, planName, chargeAt }: AppointmentClient['payment'], zone: string): string {
  switch (kind) {
    case 'credit':
      return `One credit from ${planName}`;
    case 'membership':
      return `Covered by ${planName}`;
    case 'paid':
      return 'Paid';
    case 'unpaid':
      return 'Not paid yet';
    case 'pending':
      return 'Payment being confirmed';
    case 'refunded':
      return 'Money returned';
    case 'free':
      return 'Free';
    case 'planned':
      return chargeAt ? `To be charged on ${formatDayTime(chargeAt, zone)}` : `Covered by ${planName} once it has renewed`;
    case 'uncovered':
      return 'No membership or pack covers it yet';
  }
}

export const appointmentWhen = (a: { startsAt: string; endsAt: string; location: { timezone: string } }) =>
  formatDayTimeRange(a, a.location.timezone);

// One appointment --------------------------------------------------------------------

/** Another time for a whole appointment, or for one person in it. */
export function MoveForm({
  appointment: a,
  client,
  to,
  coaches,
  locations,
  onCancel,
  onDone,
}: {
  appointment: Appointment;
  client?: AppointmentClient;
  /** Where it was dropped on the calendar. */
  to?: { coachUserId: string; startsAt: Date };
  coaches: Coach[];
  locations: Location[];
  onCancel: () => void;
  onDone: () => void;
}) {
  const { orgId } = useStaff();
  const startsAt = to?.startsAt ?? a.startsAt;
  const [place, setPlace] = useState({
    // Whoever it is with may have stopped coaching.
    coachUserId: to?.coachUserId ?? (coaches.find((c) => c.userId === a.coach.userId) ?? coaches[0])?.userId ?? '',
    locationId: a.location.id,
    date: dayKey(startsAt, a.location.timezone),
    time: timeKey(startsAt, a.location.timezone),
  });
  const location = locations.find((l) => l.id === place.locationId) ?? locations[0]!;
  const override = useOverride();
  const booked = a.clients.filter((c) => c.status === 'booked');
  const only = client ?? (booked.length === 1 ? booked[0]! : undefined);
  const others = only?.series && only.series.remaining > 1 && new Date(a.startsAt).getTime() > Date.now() ? only : undefined;
  const [scope, setScope] = useState<Scope>('one');
  const [dates, setDates] = useState<Found[]>();
  const who = client ? client.person.firstName : booked.map((c) => c.person.firstName).join(' and ');
  const where = { coachUserId: place.coachUserId, locationId: place.locationId };
  const look = (bookingId: string, when: Body<'/v1/orgs/{orgId}/appointment-bookings/{bookingId}/series/move/preview', 'post'>['when']) =>
    api.POST('/v1/orgs/{orgId}/appointment-bookings/{bookingId}/series/move/preview', { params: { path: { orgId, bookingId } }, body: { ...where, when } });
  if (dates && others) {
    return (
      <SeriesDates
        moving
        found={dates}
        zone={location.timezone}
        look={(chosen) => look(others.id, { dates: chosen.map(({ date, time, bookingId }) => ({ date, time, bookingId: bookingId! })) })}
        send={async (chosen) => {
          const result = await api.POST('/v1/orgs/{orgId}/appointment-bookings/{bookingId}/series/move', {
            params: { path: { orgId, bookingId: others.id } },
            body: { ...where, dates: chosen.map((d) => ({ ...d, bookingId: d.bookingId! })) },
          });
          if (!result.data) return result;
          onDone();
        }}
        onBack={() => setDates(undefined)}
      />
    );
  }
  return (
    <Form
      submit={scope === 'one' ? 'Move' : 'Look at the dates'}
      busy={scope === 'one' ? 'Moving…' : 'Looking…'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        if (others && scope !== 'one') {
          const result = await look(others.id, { date: place.date, time: place.time, scope });
          if (result.data) return setDates(result.data);
          return failure(result, 'Could not look at the dates');
        }
        const body = {
          ...where,
          startsAt: zonedToInstant(place.date, place.time, location.timezone).toISOString(),
          override: override.chosen(form),
        };
        const result = client
          ? await api.POST('/v1/orgs/{orgId}/appointment-bookings/{bookingId}/reschedule', { params: { path: { orgId, bookingId: client.id } }, body })
          : await api.POST('/v1/orgs/{orgId}/appointments/{appointmentId}/move', { params: { path: { orgId, appointmentId: a.id } }, body });
        if (result.response.ok) return onDone();
        override.note(result.error);
        return failure(result, 'Could not move the appointment');
      }}
    >
      <p className="text-sm">
        {a.type.name} is now on {appointmentWhen(a)} with {a.coach.name}. {who} will be told about the new time.
      </p>
      {others && <ScopeField value={scope} onChange={setScope} />}
      <PlaceFields coaches={coaches} locations={locations} value={place} onChange={setPlace} />
      {override.field('Move it anyway')}
    </Form>
  );
}

const MINUTE = 60_000;

/** Everything about one appointment, with what can be done about it. */
export function AppointmentDialog({ appointmentId, coaches, locations, onClose, onChanged }: { appointmentId: string; coaches: Coach[]; locations: Location[]; onClose: () => void; onChanged: () => void }) {
  const { orgId, can } = useStaff();
  const path = { orgId, appointmentId };
  const load = useLoad<Appointment>(() => api.GET('/v1/orgs/{orgId}/appointments/{appointmentId}', { params: { path } }), [orgId, appointmentId]);
  const [moving, setMoving] = useState<{ client?: AppointmentClient }>();
  const a = load.data;
  const show = (next: Appointment) => {
    load.set(next);
    onChanged();
  };
  if (!a) {
    return (
      <Modal title="Appointment" onClose={onClose}>
        {load.error ? <ErrorNote>{load.error}</ErrorNote> : <Loading />}
      </Modal>
    );
  }
  const booked = a.clients.filter((c) => c.status === 'booked');
  const started = new Date(a.startsAt).getTime() <= Date.now();
  if (moving) {
    return (
      <Modal title={moving.client && a.capacity > 1 ? `Move ${fullName(moving.client.person)}` : `Move ${a.type.name}`} onClose={() => setMoving(undefined)}>
        <MoveForm
          appointment={a}
          client={moving.client}
          coaches={coaches}
          locations={locations}
          onCancel={() => setMoving(undefined)}
          onDone={() => {
            setMoving(undefined);
            onChanged();
            // Someone who moved out of a shared appointment is no longer in this one, or took it along.
            if (moving.client) onClose();
            else load.reload();
          }}
        />
      </Modal>
    );
  }
  return (
    <Modal title={a.type.name} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <div>
          <p className="font-medium">{appointmentWhen(a)}</p>
          <p className="text-muted">
            With {a.coach.name}, {a.location.name}
            {a.capacity > 1 && ` · ${a.clients.filter((c) => c.status !== 'canceled').length} of ${a.capacity} places taken`}
          </p>
        </div>
        {a.status === 'canceled' && <Notice>This appointment was canceled.</Notice>}
        {a.issues.length > 0 && <Notice tone="warning">{a.issues.join('. ')}. Move or cancel it.</Notice>}
        <ul aria-label="Clients" className="divide-y divide-border">
          {a.clients.map((c) => (
            <li key={c.id} className="space-y-2 py-3 first:pt-0">
              <ClientLine client={c} zone={a.location.timezone} />
              <ClientActions
                appointment={a}
                client={c}
                started={started}
                canCheckIn={can('attendance.manage')}
                onMove={a.capacity > 1 && booked.length > 1 ? () => setMoving({ client: c }) : undefined}
                onChanged={show}
                onReload={() => {
                  load.reload();
                  onChanged();
                }}
              />
            </li>
          ))}
        </ul>
        {booked.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-border pt-4">
            <Button small variant="secondary" onClick={() => setMoving({})}>
              {booked.length > 1 ? 'Move everyone' : 'Move'}
            </Button>
            {booked.length > 1 && (
              <ActionButton
                variant="danger"
                confirm={{
                  title: 'Cancel this appointment?',
                  body: `${booked.map((c) => fullName(c.person)).join(', ')} will be told. Their credits and payments go back.`,
                  action: 'Cancel appointment',
                }}
                onAction={async () => {
                  const result = await api.POST('/v1/orgs/{orgId}/appointments/{appointmentId}/cancel', { params: { path } });
                  if (!result.data) return failure(result, 'Could not cancel the appointment');
                  show(result.data);
                }}
              >
                Cancel appointment
              </ActionButton>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

function ClientLine({ client: c, zone }: { client: AppointmentClient; zone: string }) {
  const { can } = useStaff();
  return (
    <div>
      <p>
        {can('people.read') ? (
          <Link href={`/people/${c.person.id}?tab=appointments`} className="font-medium text-brand-ink underline">
            {fullName(c.person)}
          </Link>
        ) : (
          <span className="font-medium">{fullName(c.person)}</span>
        )}{' '}
        {c.person.status === 'lead' && <Badge tone="info">Lead</Badge>} <BookingStatus booking={c} />
      </p>
      <p className="text-muted">
        <PaymentLine payment={c.payment} zone={zone} />
      </p>
      {c.series && <p className="text-muted">{repeatsWithRest(c.series)}</p>}
    </div>
  );
}

function PaymentLine({ payment, zone }: { payment: AppointmentClient['payment']; zone: string }) {
  const { can } = useStaff();
  const link = (invoiceId: string, words: string) =>
    can('billing.read') ? (
      <Link href={`/billing/${invoiceId}`} className="underline">
        {words}
      </Link>
    ) : (
      words
    );
  return (
    <>
      {payment.invoiceId ? link(payment.invoiceId, paymentWords(payment, zone)) : paymentWords(payment, zone)}
      {payment.feeInvoiceId && <> · {link(payment.feeInvoiceId, 'A fee was charged')}</>}
      {payment.problem && <span className="mt-1 block text-warning">{payment.problem}</span>}
    </>
  );
}

function ClientActions({
  appointment: a,
  client: c,
  started,
  canCheckIn,
  onMove,
  onChanged,
  onReload,
}: {
  appointment: Appointment;
  client: AppointmentClient;
  started: boolean;
  canCheckIn: boolean;
  onMove?: () => void;
  onChanged: (appointment: Appointment) => void;
  /** After a change that is not in the answer. */
  onReload: () => void;
}) {
  const { orgId } = useStaff();
  const [canceling, setCanceling] = useState(false);
  const [scope, setScope] = useState<Scope>('one');
  const several = c.series && c.series.remaining > 1 && !started;
  const path = { orgId, bookingId: c.id };
  const outcome = async (body: Body<'/v1/orgs/{orgId}/appointment-bookings/{bookingId}/outcome', 'post'>) => {
    const result = await api.POST('/v1/orgs/{orgId}/appointment-bookings/{bookingId}/outcome', { params: { path }, body });
    if (!result.data) return failure(result, 'Could not save this');
    onChanged(result.data);
  };
  const soon = new Date(a.startsAt).getTime() - Date.now() < 60 * MINUTE;
  if (c.status === 'no_show') return <ActionButton onAction={() => outcome({ outcome: 'completed', waive: false })}>They came after all</ActionButton>;
  if (c.status !== 'booked') return null;
  return (
    <div className="flex flex-wrap items-start gap-2">
      {!started && soon && canCheckIn && <CheckInButton target={{ personId: c.person.id, appointmentId: a.id }} name={c.person.firstName} onDone={onReload} />}
      {started && (
        <>
          <ActionButton variant="primary" onAction={() => outcome({ outcome: 'completed', waive: false })}>
            Came
          </ActionButton>
          <NoShowButton name={c.person.firstName} onSave={(waive) => outcome({ outcome: 'no_show', waive })} />
        </>
      )}
      {onMove && (
        <Button small variant="secondary" onClick={onMove}>
          Move only {c.person.firstName}
        </Button>
      )}
      <Button small variant="danger" onClick={() => setCanceling(true)}>
        Cancel booking
      </Button>
      {canceling && (
        <Modal title={`Cancel for ${fullName(c.person)}?`} onClose={() => setCanceling(false)}>
          <Form
            submit={scope === 'one' ? 'Cancel booking' : 'Cancel bookings'}
            busy="Canceling…"
            variant="danger"
            onSubmit={async (form) => {
              const applyPolicy = form.get('applyPolicy') === 'on';
              if (scope !== 'one') {
                const all = await api.POST('/v1/orgs/{orgId}/appointment-bookings/{bookingId}/series/cancel', { params: { path }, body: { applyPolicy, scope } });
                if (!all.data) return failure(all, 'Could not cancel the bookings');
                setCanceling(false);
                return onReload();
              }
              const result = await api.POST('/v1/orgs/{orgId}/appointment-bookings/{bookingId}/cancel', { params: { path }, body: { applyPolicy } });
              if (!result.data) return failure(result, 'Could not cancel the booking');
              setCanceling(false);
              onChanged(result.data);
            }}
          >
            <p className="text-sm">
              {a.type.name}, {appointmentWhen(a)}. {c.person.firstName} will be told{scope === 'one' ? '' : ' once'}, and gets {scope === 'one' ? 'the credit or payment' : 'the credits and payments'} back.
            </p>
            {several && <ScopeField value={scope} onChange={setScope} />}
            <Checkbox name="applyPolicy" label="They are canceling too late" hint="If the time to cancel at no cost is over, the rules of this appointment type apply: the credit or payment may be lost, and a fee charged." />
          </Form>
        </Modal>
      )}
    </div>
  );
}

function NoShowButton({ name, onSave }: { name: string; onSave: (waive: boolean) => Promise<string | undefined | void> }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button small variant="secondary" onClick={() => setAsking(true)}>
        Did not come
      </Button>
      {asking && (
        <Modal title={`${name} did not come?`} onClose={() => setAsking(false)}>
          <Form
            submit="Save"
            onCancel={() => setAsking(false)}
            onSubmit={async (form) => {
              const message = await onSave(form.get('waive') === 'on');
              if (message) return message;
              setAsking(false);
            }}
          >
            <p className="text-sm">The rules of this appointment type decide whether the credit or payment is lost and whether a fee is charged.</p>
            <Checkbox name="waive" label="Let it go this time" hint="Gives the credit or payment back and charges no fee." />
          </Form>
        </Modal>
      )}
    </>
  );
}

// On a profile -----------------------------------------------------------------------

const DAY = 86_400_000;

export function PersonAppointments({ person }: { person: Person }) {
  const { orgId, me, membership, can } = useStaff();
  const manage = can('appointment.manage');
  const list = useLoad<PersonAppointment[]>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/appointments', { params: { path: { orgId, personId: person.id } } }), [orgId, person.id]);
  const setup = useAppointmentSetup();
  const [booking, setBooking] = useState(false);
  const [open, setOpen] = useState<string>();
  const mayBook = manage || membership.coach;
  const rows = list.data ?? [];
  return (
    <Card title="Appointments" actions={mayBook && setup.ready && <Button small onClick={() => setBooking(true)}>Book an appointment</Button>}>
      <ErrorNote>{list.error ?? setup.error}</ErrorNote>
      {!list.data && !list.error && <Loading />}
      {list.data?.length === 0 && <EmptyState title="No appointments yet">Personal training and other sessions with a coach appear here.</EmptyState>}
      <ul aria-label="Appointments" className="divide-y divide-border">
        {rows.map((a) => (
          <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
            <div>
              <p>
                <span className="font-medium">{a.type.name}</span> with {a.coach.name} <BookingStatus booking={a} />
              </p>
              <p>{appointmentWhen(a)}</p>
              {a.series && <p className="text-muted">{repeats(a.series)}</p>}
              <p className="text-muted">
                <PaymentLine payment={a.payment} zone={a.location.timezone} />
              </p>
            </div>
            {setup.ready && (manage || a.coach.userId === me.user.id) && (
              <Button small variant="secondary" onClick={() => setOpen(a.appointmentId)}>
                Open
              </Button>
            )}
          </li>
        ))}
      </ul>
      {booking && setup.ready && (
        <BookDialog
          start={{ date: dayKey(new Date(Date.now() + DAY), setup.locations[0]?.timezone) }}
          person={person}
          types={setup.types}
          coaches={setup.coaches}
          locations={setup.locations}
          onClose={() => setBooking(false)}
          onDone={() => {
            setBooking(false);
            list.reload();
          }}
        />
      )}
      {open && setup.ready && <AppointmentDialog appointmentId={open} coaches={setup.coaches} locations={setup.locations} onClose={() => setOpen(undefined)} onChanged={list.reload} />}
    </Card>
  );
}

/** What booking and moving need to offer: types, locations, and the coaches whose calendar I may change. */
export function useAppointmentSetup() {
  const { orgId, me, can } = useStaff();
  const path = { orgId };
  const types = useLoad<AppointmentType[]>(() => api.GET('/v1/orgs/{orgId}/appointment-types', { params: { path } }), [orgId]);
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path } }), [orgId]);
  const coaches = useLoad<Coach[]>(() => api.GET('/v1/orgs/{orgId}/coaches', { params: { path } }), [orgId]);
  const manage = can('appointment.manage');
  return {
    error: types.error ?? locations.error ?? coaches.error,
    ready: !!types.data && !!coaches.data && !!locations.data?.length,
    loading: !types.data || !coaches.data || !locations.data,
    typesLoad: types,
    types: types.data ?? [],
    locations: locations.data ?? [],
    everyCoach: coaches.data ?? [],
    coaches: (coaches.data ?? []).filter((c) => c.active && (manage || c.userId === me.user.id)),
  };
}
