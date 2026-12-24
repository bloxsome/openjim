import type { ClassSession, Reservation } from '@/lib/api';
import { spotsLeft } from '@/lib/format';
import { Badge } from './ui';

type MyState = Pick<Reservation, 'status' | 'waitlistPosition' | 'checkedIn'>;

export function myStateLabel(reservation: MyState): string {
  if (reservation.checkedIn) return 'Checked in';
  if (reservation.status === 'waitlisted') return reservation.waitlistPosition ? `Waitlist #${reservation.waitlistPosition}` : 'Waitlist';
  return 'Booked';
}

export function availabilityLabel(session: ClassSession): string {
  const left = spotsLeft(session);
  if (left === 0) return 'Full — join waitlist';
  return left === 1 ? '1 spot left' : `${left} spots left`;
}

/** My state for a class if I have one, otherwise how many spots are left. */
export function ClassState({ session, reservation }: { session: ClassSession; reservation?: MyState | undefined }) {
  if (reservation) {
    return <Badge label={myStateLabel(reservation)} tone={reservation.checkedIn ? 'success' : reservation.status === 'waitlisted' ? 'neutral' : 'brand'} />;
  }
  return <Badge label={availabilityLabel(session)} tone={spotsLeft(session) === 0 ? 'danger' : 'neutral'} />;
}
