'use client';

import { useParams } from 'next/navigation';
import { appointmentWhen, BookingStatus } from '@/components/appointment-words';
import { api, failure, type GuestAppointment } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { ActionButton, Card, Details, ErrorNote, LinkButton, Loading } from '../../ui';
import { CircleCheck } from 'lucide-react';
import { AuthFrame } from '@/components/auth-frame';

/** A booking made without an account. Whoever has the link can see and cancel it. */
export default function GuestBookingPage() {
  const { token } = useParams<{ token: string }>();
  const path = { token };
  const load = useLoad<GuestAppointment>(() => api.GET('/v1/public/appointments/{token}', { params: { path } }), [token]);
  const a = load.data;
  if (!a) {
    return (
      <AuthFrame title={load.error ? 'Booking not found' : 'Your booking'}>
        {load.error ? <ErrorNote>{load.error}</ErrorNote> : <Loading askAhead={`/v1/public/appointments/${token}`} />}
      </AuthFrame>
    );
  }
  const heading = { booked: 'You are booked', completed: 'Thanks for coming', canceled: 'This booking is canceled', no_show: 'We missed you' }[a.status];
  return (
    <AuthFrame
      gym={a.gymName}
      title={
        a.status === 'booked' ? (
          <span className="flex items-center gap-2.5 text-success">
            <CircleCheck aria-hidden size={30} strokeWidth={2} className="shrink-0" />
            {heading}
          </span>
        ) : (
          heading
        )
      }
      lead={a.status === 'booked' ? 'A confirmation is on its way by email, with a link back to this page.' : undefined}
    >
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
    </AuthFrame>
  );
}
