import { Muted } from '@/components/ui';
import { dayTimeIn } from '@/lib/format';

/** The bookings that a change to a membership touches, one to a line. */
export function BookingLines({ bookings }: { bookings: Array<{ id: string; name: string; startsAt: string; timezone: string; waitlisted: boolean }> }) {
  return bookings.map((b) => (
    <Muted key={b.id}>
      {b.name}, {dayTimeIn(b.startsAt, b.timezone)}
      {b.waitlisted ? ' (waitlist)' : ''}
    </Muted>
  ));
}
