'use client';

import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { appointmentWhen, BookingStatus, paymentWords } from '@/components/appointment-words';
import { BookAppointment, UpcomingAppointments, useMyAppointments, useMyAppointmentTypes } from '@/components/member-appointments';
import { Card, ErrorNote } from '../../ui';

export default function MemberAppointmentsPage() {
  const types = useMyAppointmentTypes();
  const upcoming = useMyAppointments();
  const all = useMyAppointments(true);
  const coming = new Set(upcoming.data?.map((a) => a.id));
  const earlier = (all.data ?? []).filter((a) => upcoming.data && !coming.has(a.id));
  // Booking and canceling both change what is left on a pack.
  const refresh = () => {
    all.reload();
    types.reload();
  };
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <p className="text-sm">
        <Link href="/member" className="-ml-1 inline-flex items-center gap-0.5 rounded-md font-medium text-muted hover:text-text coarse:min-h-11">
          <ChevronLeft aria-hidden size={16} strokeWidth={1.75} />
          Schedule
        </Link>
      </p>
      <Card title="Upcoming appointments">
        <UpcomingAppointments appointments={upcoming} types={types.data ?? []} onChanged={refresh} />
      </Card>
      <BookAppointment
        types={types}
        onBooked={() => {
          upcoming.reload();
          refresh();
        }}
      />
      <ErrorNote>{all.error}</ErrorNote>
      {earlier.length > 0 && (
        <Card title="Earlier">
          <ul aria-label="Earlier appointments" className="divide-y divide-border text-sm">
            {earlier.map((a) => (
              <li key={a.id} className="py-3">
                <span className="font-semibold">{a.type.name}</span> with {a.coach.name} <BookingStatus booking={a} />
                <span className="block text-muted">
                  {appointmentWhen(a)} · {paymentWords(a.payment, a.location.timezone)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
