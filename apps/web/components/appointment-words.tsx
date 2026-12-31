import type { AppointmentClient } from '@/lib/api';
import { formatDayTime, formatDayTimeRange } from '@/lib/format';
import { Badge, type Tone } from '@/app/ui';

// Apart from the staff's dialogs in appointments.tsx, so that members and guests do not load those.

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
