'use client';

import { useParams, useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { SlotPicker } from '@/components/appointment-slots';
import { api, errorCode, failure, type AppointmentSlot, type PublicAppointmentType } from '@/lib/api';
import { BookingRequest } from '@/lib/booking-request';
import { formatMoney, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { Card, ErrorNote, Field, Form, Loading } from '../../ui';
import { SourceFooter } from '../../../components/source-link';

const priceOf = (t: PublicAppointmentType) => (t.totalAmount ? `${formatMoney(t.totalAmount, t.currency)}, paid at the gym` : 'Free');

/** Where the gym's booking link leads. Nobody needs an account here. */
export default function PublicBookingPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const offer = useLoad(() => api.GET('/v1/public/orgs/{slug}/appointment-types', { params: { path: { slug } } }), [slug]);
  const [typeId, setTypeId] = useState<string>();
  const [slot, setSlot] = useState<AppointmentSlot>();
  const [tick, setTick] = useState(0);
  const request = useRef(new BookingRequest());
  const types = offer.data?.types ?? [];
  const type = types.find((t) => t.id === typeId) ?? (types.length === 1 ? types[0] : undefined);

  if (!offer.data) {
    return (
      <main className="mx-auto max-w-xl space-y-4 px-4 py-12">
        {offer.error ? (
          <>
            <h1 className="text-2xl font-semibold">Booking link not found</h1>
            <ErrorNote>{offer.error}</ErrorNote>
            <p className="text-sm text-muted">Check the link with your gym.</p>
          </>
        ) : (
          <Loading />
        )}
      </main>
    );
  }
  return (
    <main className="mx-auto max-w-xl px-4 py-8 sm:py-12">
      <h1 className="mb-6 text-2xl font-semibold break-words">Book at {offer.data.gymName}</h1>
      <Card>
        {types.length === 0 && <p className="text-sm">Nothing can be booked online right now. Please contact the gym.</p>}
        {types.length > 1 && (
          <ul aria-label="What to book" className="mb-6 space-y-2">
            {types.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  aria-pressed={t.id === type?.id}
                  onClick={() => {
                    setTypeId(t.id);
                    setSlot(undefined);
                  }}
                  className={`w-full rounded-lg border p-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-brand-ink ${t.id === type?.id ? 'border-brand-ink ring-1 ring-brand-ink' : 'border-border hover:border-brand-ink'}`}
                >
                  <TypeSummary type={t} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {type && (
          <Form
            key={type.id}
            submit="Book"
            busy="Booking…"
            onSubmit={async (form) => {
              if (!slot) return 'Choose a time first.';
              const phone = text(form, 'phone');
              const { coachUserId, locationId, startsAt } = slot;
              const result = await api.POST('/v1/public/orgs/{slug}/appointments', {
                params: { path: { slug } },
                body: {
                  requestId: request.current.idFor({ typeId: type.id, ...slot }),
                  typeId: type.id,
                  coachUserId,
                  locationId,
                  startsAt,
                  firstName: text(form, 'firstName') ?? '',
                  lastName: text(form, 'lastName') ?? '',
                  email: text(form, 'email') ?? '',
                  ...(phone ? { phone } : {}),
                },
              });
              request.current.answered(result.response.status);
              if (result.data) return router.push(`/booking/${result.data.token}`);
              // Someone was faster: show what is left.
              if (errorCode(result.error) === 'slot_taken') setTick(tick + 1);
              return failure(result, 'Could not book');
            }}
          >
            {types.length === 1 && (
              <div className="text-sm">
                <TypeSummary type={type} />
              </div>
            )}
            <SlotPicker
              type={type}
              read={(query) => api.GET('/v1/public/orgs/{slug}/appointment-types/{typeId}/slots', { params: { path: { slug, typeId: type.id }, query } })}
              reads={`${type.id}:${tick}`}
              value={slot}
              onChange={setSlot}
            />
            {slot && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="First name" name="firstName" required maxLength={80} autoComplete="given-name" />
                  <Field label="Last name" name="lastName" required maxLength={80} autoComplete="family-name" />
                </div>
                <Field label="Email" name="email" type="email" required maxLength={254} autoComplete="email" hint="The confirmation goes here, with a link to cancel" />
                <Field label="Phone (optional)" name="phone" type="tel" maxLength={40} autoComplete="tel" />
              </>
            )}
          </Form>
        )}
      </Card>
      <SourceFooter />
    </main>
  );
}

function TypeSummary({ type: t }: { type: PublicAppointmentType }) {
  return (
    <>
      <span className="block font-medium">{t.name}</span>
      <span className="block text-muted">
        {t.durationMinutes} min · {priceOf(t)}
      </span>
      {t.description && <span className="mt-1 block">{t.description}</span>}
    </>
  );
}
