'use client';

import { useState } from 'react';
import { api, errorMessage, type MyAppointment, type MyCheckinSettings, type MyReservation } from '@/lib/api';
import { formatTime, text, zoneNote } from '@/lib/format';
import { Button, Field, Form, Modal } from '@/app/ui';

/** A class or an appointment that someone can check in to. */
export interface OwnBooking {
  id: string;
  target: { sessionId: string } | { appointmentId: string };
  name: string;
  startsAt: string;
  endsAt: string;
  /** Where it takes place. */
  timezone: string;
  booked: boolean;
  checkedIn: boolean;
}
export const classBooking = (r: MyReservation): OwnBooking => ({
  id: r.id,
  target: { sessionId: r.sessionId },
  name: r.session.name,
  startsAt: r.session.startsAt,
  endsAt: r.session.endsAt,
  timezone: r.session.timezone,
  booked: r.status === 'booked',
  checkedIn: r.checkedIn,
});
export const appointmentBooking = (a: MyAppointment): OwnBooking => ({
  id: a.id,
  target: { appointmentId: a.appointmentId },
  name: a.type.name,
  startsAt: a.startsAt,
  endsAt: a.endsAt,
  timezone: a.location.timezone,
  booked: a.status === 'booked',
  checkedIn: a.checkedIn,
});

const opensAt = (b: OwnBooking, settings: MyCheckinSettings) => Date.parse(b.startsAt) - settings.opensMinutesBefore * 60_000;

/** Whether the member can check in to this booking from their own device now. */
export const canCheckIn = (b: OwnBooking, settings: MyCheckinSettings, now: number) =>
  settings.appCheckin !== 'off' && b.booked && !b.checkedIn && now >= opensAt(b, settings) && now <= Date.parse(b.endsAt);

/** Whether check-in to this booking opens within the day, so that saying when is of use. */
export const opensToday = (b: OwnBooking, settings: MyCheckinSettings, now: number) =>
  settings.appCheckin !== 'off' && b.booked && !b.checkedIn && opensAt(b, settings) > now && opensAt(b, settings) - now < 86_400_000;

export function opensAtLabel(b: OwnBooking, settings: MyCheckinSettings): string {
  const at = new Date(opensAt(b, settings));
  return `Check-in opens at ${formatTime(at, b.timezone)}${zoneNote(at, b.timezone)}`;
}

/** Checks the member in, asking for the code shown at the gym if the gym wants one and `gymCode` is not there yet. */
export function MemberCheckInButton({
  orgId,
  personId,
  booking,
  settings,
  gymCode,
  big = false,
  onDone,
}: {
  orgId: string;
  /** The child it is for, on a page that shows several people at once. */
  personId?: string | undefined;
  booking: OwnBooking;
  settings: MyCheckinSettings;
  gymCode?: string | undefined;
  /** On the page someone opens at the door only to do this. */
  big?: boolean;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const needsCode = settings.appCheckin !== 'anywhere';

  async function checkIn(code?: string): Promise<string | undefined> {
    const { data, error: problem } = await api.POST('/v1/my/orgs/{orgId}/checkins', {
      params: { path: { orgId }, ...(personId ? { header: { 'x-person-id': personId } } : {}) },
      body: { ...booking.target, ...(code ? { gymCode: code } : {}) },
    });
    if (!data) return errorMessage(problem, 'Could not check in');
    setAsking(false);
    onDone();
    return undefined;
  }

  return (
    <span className="inline-flex max-w-xs flex-col items-start gap-1">
      <Button
        small={!big}
        disabled={busy}
        onClick={async () => {
          if (needsCode && !gymCode) return setAsking(true);
          setBusy(true);
          setError(await checkIn(gymCode).catch(() => 'Could not reach the server. Check your connection and try again.'));
          setBusy(false);
        }}
      >
        {busy ? 'Checking in…' : 'Check in'}
      </Button>
      {error && (
        <span role="alert" className="text-xs whitespace-normal text-danger">
          {error}
        </span>
      )}
      {asking && (
        <Modal title={`Check in to ${booking.name}`} onClose={() => setAsking(false)}>
          <Form submit="Check in" busy="Checking in…" onCancel={() => setAsking(false)} onSubmit={(form) => checkIn(text(form, 'code') ?? '')}>
            <Field
              label="Check-in code"
              name="code"
              required
              autoFocus
              maxLength={40}
              autoComplete="off"
              autoCapitalize="characters"
              hint={
                settings.appCheckin === 'kiosk_code'
                  ? 'The number on the kiosk at the gym. It changes every minute. You can also scan the kiosk’s code with your phone’s camera.'
                  : 'On the poster or the kiosk at the gym. You can also scan it with your phone’s camera.'
              }
            />
          </Form>
        </Modal>
      )}
    </span>
  );
}
