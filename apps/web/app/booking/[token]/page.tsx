'use client';

import { useParams } from 'next/navigation';
import { appointmentWhen, BookingStatus } from '@/components/appointments';
import { api, failure, type GuestAppointment } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { ActionButton, Card, Details, ErrorNote, LinkButton, Loading } from '../../ui';
import { SourceFooter } from '../../../components/source-link';

/** A booking made without an account. Whoever has the link can see and cancel it. */
export default function GuestBookingPage() {
  const { token } = useParams<{ token: string }>();
  const path = { token };
  const load = useLoad<GuestAppointment>(() => api.GET('/v1/public/appointments/{token}', { params: { path } }), [token]);
  const a = load.data;
  if (!a) {
    return (
      <main className="mx-auto max-w-xl space-y-4 px-4 py-12">
        {load.error ? (
          <>
            <h1 className="text-2xl font-semibold">Booking not found</h1>
            <ErrorNote>{load.error}</ErrorNote>
          </>
        ) : (
          <Loading />
        )}
      </main>
    );
  }
  const heading = { booked: 'You are booked', completed: 'Thanks for coming', canceled: 'This booking is canceled', no_show: 'We missed you' }[a.status];
  return (
    <main className="mx-auto max-w-xl px-4 py-8 sm:py-12">
      <p className="text-sm font-medium tracking-wide text-muted uppercase">{a.gymName}</p>
      <h1 className="mb-6 text-2xl font-semibold">{heading}</h1>
      <Card title={a.type} actions={<BookingStatus booking={{ status: a.status, late: false }} />}>
        <div className="space-y-4">
          <Details
            items={[
              ['When', appointmentWhen(a)],
              ['With', a.coach],
              ['Where', a.location.name],
              ...(a.dueAmount > 0 ? [['To pay at the gym', formatMoney(a.dueAmount, a.currency)] as [string, string]] : []),
            ]}
          />
          {a.status === 'booked' && <p className="text-sm text-muted">A confirmation is on its way by email, with a link back to this page.</p>}
          <div className="flex flex-wrap gap-2">
            {a.canCancel && (
              <ActionButton
                variant="danger"
                confirm={{ title: 'Cancel this booking?', body: `${a.type}, ${appointmentWhen(a)}.`, action: 'Cancel booking' }}
                onAction={async () => {
                  const result = await api.POST('/v1/public/appointments/{token}/cancel', { params: { path } });
                  if (!result.data) return failure(result, 'Could not cancel');
                  load.set(result.data);
                }}
              >
                Cancel booking
              </ActionButton>
            )}
            {a.status === 'canceled' && (
              <LinkButton small href={`/book/${a.gymSlug}`}>
                Book another time
              </LinkButton>
            )}
          </div>
        </div>
      </Card>
      <SourceFooter />
    </main>
  );
}
