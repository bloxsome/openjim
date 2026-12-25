'use client';

import { useRef, useState } from 'react';
import { api, failure, type AppointmentSlot, type AppointmentType, type Body, type Coach, type Location, type Person } from '@/lib/api';
import { BookingRequest } from '@/lib/booking-request';
import { addDays, formatMoney, formatTime, fullName, timeKey, zonedToInstant } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, ErrorNote, Field, Form, Loading, Modal, Select } from '@/app/ui';
import { PlaceFields, useOverride } from './appointment-place';
import { ONCE, RepeatFields, SeriesDates, whenOf, type Found } from './appointment-series';
import { oneOf } from './choice';
import { useFamily, useMethodChoices, type MethodChoice } from './family';

export interface BookingStart {
  coachUserId?: string;
  locationId?: string;
  date: string;
  time?: string;
  /** How long a stretch was drawn on the calendar. */
  minutes?: number;
}

function PersonField({ value, onChange }: { value: Person | undefined; onChange: (person: Person | undefined) => void }) {
  const { orgId } = useStaff();
  const [q, setQ] = useState('');
  const search = useDebounced(q.trim());
  const enabled = !value && search.length >= 2 && q.trim().length >= 2;
  const people = useLoad<Person[]>(enabled ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q: search, limit: 6 } } }) : null, [orgId, search]);
  if (value) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm">
        <span>
          For <span className="font-medium">{fullName(value)}</span>
        </span>
        <Button small variant="ghost" onClick={() => onChange(undefined)}>
          Someone else
        </Button>
      </div>
    );
  }
  return (
    <div>
      <Field label="Client" type="search" placeholder="Type a name or email" value={q} maxLength={100} autoComplete="off" onChange={(event) => setQ(event.target.value)} />
      {enabled && <ErrorNote>{people.error}</ErrorNote>}
      {enabled && people.data?.length === 0 && <p className="mt-2 text-sm text-muted">Nobody matches “{search}”. Add them under People first.</p>}
      {enabled && !!people.data?.length && (
        <ul aria-label="Search results" className="mt-2 divide-y divide-border rounded-md border border-border">
          {people.data.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onChange(p)} className="flex w-full flex-wrap justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-background">
                <span className="font-medium">{fullName(p)}</span>
                <span className="text-muted">{p.email ?? 'No email'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The times on offer that day, to set the time field with. Staff may also type another one. */
function FreeTimes({ typeId, coachUserId, location, date, onPick }: { typeId: string; coachUserId: string; location: Location; date: string; onPick: (time: string) => void }) {
  const { orgId } = useStaff();
  const slots = useLoad<AppointmentSlot[]>(
    () =>
      api.GET('/v1/orgs/{orgId}/appointment-types/{typeId}/slots', {
        params: {
          path: { orgId, typeId },
          query: {
            from: zonedToInstant(date, '00:00', location.timezone).toISOString(),
            to: zonedToInstant(addDays(date, 1), '00:00', location.timezone).toISOString(),
            coachUserId,
            locationId: location.id,
          },
        },
      }),
    [orgId, typeId, coachUserId, location.id, date],
  );
  if (slots.error) return <ErrorNote>{slots.error}</ErrorNote>;
  if (!slots.data) return <Loading label="Looking for free times…" />;
  if (!slots.data.length) return <p className="text-sm text-muted">No time is on offer to members that day. You can still type one.</p>;
  return (
    <div>
      <p className="mb-1 text-sm text-muted">Free that day:</p>
      <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
        {slots.data.map((s) => (
          <Button key={s.startsAt} small variant="secondary" onClick={() => onPick(timeKey(s.startsAt, location.timezone))}>
            {formatTime(s.startsAt, location.timezone)}
          </Button>
        ))}
      </div>
    </div>
  );
}

type Payment = Body<'/v1/orgs/{orgId}/appointments', 'post'>['payment'];
const PAYMENT_KINDS = ['plan', 'manual', 'later', 'free'] as const;

/** What the payment field holds, as the API takes it. A stored method is offered as `method:` and its id. */
const paymentOf = (choice: string): Payment =>
  choice.startsWith('method:') ? { type: 'method', paymentMethodId: choice.slice(7) } : { type: oneOf(PAYMENT_KINDS, choice) ?? 'plan' };

function PaymentField({
  type,
  value,
  methods,
  mayCharge,
  repeating,
  onChange,
}: {
  type: AppointmentType;
  value: string;
  methods: MethodChoice[];
  mayCharge: boolean;
  repeating: boolean;
  onChange: (value: string) => void;
}) {
  const price = type.totalAmount ?? 0;
  const priced = price > 0;
  return (
    <Select
      label="Payment"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      hint={
        priced
          ? `The price is ${formatMoney(price, type.currency)}${repeating ? ' for each date. A payment method is charged for one at a time, a day or more before it takes place' : ''}`
          : undefined
      }
    >
      {type.totalAmount !== 0 && <option value="plan">Membership or pack that covers it</option>}
      {priced &&
        methods.map((m) => (
          <option key={m.id} value={`method:${m.id}`}>
            Charge {m.label}
          </option>
        ))}
      {priced && mayCharge && <option value="manual">Already paid at the gym</option>}
      {priced && <option value="later">{repeating ? 'Pay later, an open invoice for each' : 'Pay later, leaves an open invoice'}</option>}
      <option value="free">Free of charge</option>
    </Select>
  );
}

export function BookDialog({
  start,
  person: given,
  types,
  coaches,
  locations,
  onClose,
  onDone,
}: {
  start: BookingStart;
  person?: Person;
  types: AppointmentType[];
  /** Those whose calendar the signed-in person may book on. */
  coaches: Coach[];
  locations: Location[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { orgId, can } = useStaff();
  const offered = types.filter((t) => t.active);
  const [person, setPerson] = useState(given);
  const [typeId, setTypeId] = useState((offered.find((t) => t.durationMinutes === start.minutes) ?? offered[0])?.id ?? '');
  const type = offered.find((t) => t.id === typeId);
  const [place, setPlace] = useState({
    coachUserId: start.coachUserId ?? coaches[0]?.userId ?? '',
    locationId: start.locationId ?? locations[0]!.id,
    date: start.date,
    time: start.time ?? '',
  });
  const location = locations.find((l) => l.id === place.locationId)!;
  const [payment, setPayment] = useState('');
  const kind = payment || (type?.totalAmount === 0 ? 'free' : 'plan');
  const charge = can('billing.manage');
  const payable = charge ? person?.id : undefined;
  const { choices: methods } = useMethodChoices(payable, useFamily(payable).data);
  const request = useRef(new BookingRequest());
  const override = useOverride();
  const [repetition, setRepetition] = useState(ONCE);
  const [dates, setDates] = useState<Found[]>();

  if (!type) {
    return (
      <Modal title="Book an appointment" onClose={onClose}>
        <p className="text-sm">There is nothing to book yet. Create an appointment type first, under Appointments, Types.</p>
      </Modal>
    );
  }
  const repeating = repetition.everyWeeks > 0;
  const paidWith = paymentOf(kind);
  const series = person && { personId: person.id, typeId: type.id, coachUserId: place.coachUserId, locationId: place.locationId, payment: paidWith };
  const look = (when: Body<'/v1/orgs/{orgId}/appointment-series/preview', 'post'>['when']) =>
    api.POST('/v1/orgs/{orgId}/appointment-series/preview', { params: { path: { orgId } }, body: { ...series!, when } });

  if (dates && series) {
    return (
      <Modal title={`${type.name} for ${fullName(person)}`} onClose={onClose}>
        <SeriesDates
          found={dates}
          zone={location.timezone}
          look={(chosen) => look({ dates: chosen.map(({ date, time }) => ({ date, time })) })}
          send={async (chosen, withoutWaiver) => {
            const requestId = request.current.idFor({ ...series, startsAt: chosen.map((d) => `${d.date} ${d.time}`).join() });
            const result = await api.POST('/v1/orgs/{orgId}/appointment-series', {
              params: { path: { orgId } },
              body: { ...series, requestId, everyWeeks: repetition.everyWeeks, dates: chosen, override: withoutWaiver },
            });
            request.current.answered(result.response.status);
            if (!result.data) return result;
            onDone();
          }}
          onBack={() => setDates(undefined)}
        />
      </Modal>
    );
  }
  return (
    <Modal title="Book an appointment" onClose={onClose}>
      <Form
        submit={repeating ? 'Look at the dates' : 'Book'}
        busy={repeating ? 'Looking…' : 'Booking…'}
        onCancel={onClose}
        onSubmit={async (form) => {
          if (!person) return 'Choose who this is for.';
          if (repeating) {
            const result = await look(whenOf(repetition, place));
            if (result.data) return setDates(result.data);
            return failure(result, 'Could not look at the dates');
          }
          const booking = {
            personId: person.id,
            typeId: type.id,
            coachUserId: place.coachUserId,
            locationId: place.locationId,
            startsAt: zonedToInstant(place.date, place.time, location.timezone).toISOString(),
          };
          const result = await api.POST('/v1/orgs/{orgId}/appointments', {
            params: { path: { orgId } },
            body: {
              ...booking,
              requestId: request.current.idFor(booking),
              payment: paidWith,
              override: override.chosen(form),
            },
          });
          request.current.answered(result.response.status);
          if (result.data) return onDone();
          override.note(result.error);
          return failure(result, 'Could not book the appointment');
        }}
      >
        {given ? (
          <p className="text-sm">
            For <span className="font-medium">{fullName(given)}</span>
          </p>
        ) : (
          <PersonField value={person} onChange={setPerson} />
        )}
        <Select label="Appointment" value={type.id} onChange={(event) => (setTypeId(event.target.value), setPayment(''))}>
          {offered.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}, {t.durationMinutes} min
            </option>
          ))}
        </Select>
        <PlaceFields coaches={coaches} locations={locations} value={place} onChange={setPlace} />
        {place.date && <FreeTimes typeId={type.id} coachUserId={place.coachUserId} location={location} date={place.date} onPick={(time) => setPlace({ ...place, time })} />}
        <RepeatFields value={repetition} date={place.date} onChange={setRepetition} />
        <PaymentField type={type} value={kind} methods={methods} mayCharge={charge} repeating={repeating} onChange={setPayment} />
        {override.field('Book it anyway')}
      </Form>
    </Modal>
  );
}
