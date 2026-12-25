import type { ClassSession, Reservation } from '@/lib/api';
import { spotsLeft } from '@/lib/format';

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
