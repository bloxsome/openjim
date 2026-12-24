import type { ClassSession, MyAppointment, MyCheckinSettings, MyReservation } from './api';
import { timeIn, zoneNote } from './format';

type Times = Pick<ClassSession, 'startsAt' | 'endsAt'>;

export type CheckinTarget = { sessionId: string } | { appointmentId: string };

/** A booked class or appointment, as far as checking in to it goes. */
export interface Visit extends Times {
  /** The id of the booking. */
  id: string;
  /** Where it takes place. */
  timezone: string;
  name: string;
  status: string;
  checkedIn: boolean;
  target: CheckinTarget;
}

/** Everything someone has booked, soonest first. */
export const visitsOf = (reservations: MyReservation[], appointments: MyAppointment[]): Visit[] =>
  [
    ...reservations.map((r): Visit => ({ id: r.id, name: r.session.name, startsAt: r.session.startsAt, endsAt: r.session.endsAt, timezone: r.session.timezone, status: r.status, checkedIn: r.checkedIn, target: { sessionId: r.sessionId } })),
    ...appointments.map((a): Visit => ({ id: a.id, name: a.type.name, startsAt: a.startsAt, endsAt: a.endsAt, timezone: a.location.timezone, status: a.status, checkedIn: a.checkedIn, target: { appointmentId: a.appointmentId } })),
  ].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));

export const checkinOpensAt = (session: Times, rules: MyCheckinSettings) => new Date(new Date(session.startsAt).getTime() - rules.opensMinutesBefore * 60_000);
/** "5:30 PM", on the clock where the class or appointment is. */
export function checkinOpensLabel(session: Times & { timezone: string }, rules: MyCheckinSettings): string {
  const at = checkinOpensAt(session, rules);
  return `${timeIn(at, session.timezone)}${zoneNote(at, session.timezone)}`;
}

/** Whether the member can check in to this booking from their phone now. */
export function canCheckIn(r: Pick<Visit, 'status' | 'checkedIn'>, session: Times, rules: MyCheckinSettings, now: number): boolean {
  const open = now >= checkinOpensAt(session, rules).getTime() && now < new Date(session.endsAt).getTime();
  return open && rules.appCheckin !== 'off' && r.status === 'booked' && !r.checkedIn;
}

/** The gym wants the code shown on its poster or kiosk along with a check-in. */
export const needsGymCode = (rules: MyCheckinSettings) => rules.appCheckin === 'gym_code' || rules.appCheckin === 'kiosk_code';
