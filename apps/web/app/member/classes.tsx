'use client';

import { Fragment, useEffect, useState } from 'react';
import { CoachPhoto } from '@/components/coach-profile';
import { canCheckIn, classBooking, MemberCheckInButton, opensAtLabel, opensToday } from '@/components/member-checkin';
import { api, failure, type ClassCoach, type MyCheckinSettings, type MyClassSession, type MyReservation, type PublicCoach } from '@/lib/api';
import { formatDayTime } from '@/lib/format';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { ActionButton, Badge, Card, ErrorNote, Loading, Modal } from '../ui';

/** The classes they are booked into or wait for, each with its check-in once that opens. */
export function UpcomingClasses({ reservations, coaches, onChanged }: { reservations: Loaded<MyReservation[]>; coaches: PublicCoach[] | undefined; onChanged: () => void }) {
  const { orgId, child } = useMembership();
  const checkin = useLoad<MyCheckinSettings>(() => api.GET('/v1/my/orgs/{orgId}/checkin-settings', { params: { path: { orgId } } }), [orgId]);
  const rules = checkin.data;
  // So that check-in appears when it opens, on a page left open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Card title={child ? `${child.firstName}’s upcoming classes` : 'Upcoming classes'}>
      <ErrorNote>{reservations.error}</ErrorNote>
      {!reservations.data && !reservations.error && <Loading />}
      {reservations.data?.length === 0 && <p className="text-sm text-muted">{child ? `${child.firstName} is not booked into a class yet.` : 'You have not booked a class yet.'} Pick one below.</p>}
      {reservations.data && reservations.data.length > 0 && (
        <ul aria-label="My upcoming classes" className="divide-y divide-border">
          {reservations.data.map((r) => {
            const own = classBooking(r);
            return (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{r.session.name}</span>{' '}
                  {r.status === 'booked' ? <Badge tone="good">Booked</Badge> : <Badge tone="warn">Waitlist #{r.waitlistPosition}</Badge>}{' '}
                  {r.checkedIn && <Badge tone="info">Checked in</Badge>}
                  <span className="block text-muted">
                    {formatDayTime(r.session.startsAt, r.session.timezone)}
                    {rules && opensToday(own, rules, now) && ` · ${opensAtLabel(own, rules)}`}
                  </span>
                  <With coaches={r.session.coaches} profiles={coaches} />
                </span>
                <span className="flex flex-wrap gap-2">
                  {rules && canCheckIn(own, rules, now) && <MemberCheckInButton orgId={orgId} booking={own} settings={rules} onDone={reservations.reload} />}
                  {!r.checkedIn && (
                    <ActionButton
                      variant="danger"
                      confirm={{
                        title: r.status === 'booked' ? 'Cancel this booking?' : 'Leave the waitlist?',
                        body: `${r.session.name}, ${formatDayTime(r.session.startsAt, r.session.timezone)}. ${r.status === 'booked' ? 'Your spot goes to the next person on the waitlist and any class credit is returned.' : 'You lose your place in the queue.'}`,
                        action: r.status === 'booked' ? 'Cancel booking' : 'Leave waitlist',
                      }}
                      onAction={async () => {
                        const result = await api.DELETE('/v1/my/orgs/{orgId}/reservations/{reservationId}', {
                          params: { path: { orgId, reservationId: r.id } },
                        });
                        const message = failure(result, 'Could not cancel');
                        if (message) return message;
                        onChanged();
                      }}
                    >
                      {r.status === 'booked' ? 'Cancel booking' : 'Leave waitlist'}
                    </ActionButton>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** The classes of the next two weeks that they are not in yet. */
export function BookAClass({
  sessions,
  reservations,
  coaches,
  onBooked,
}: {
  sessions: Loaded<MyClassSession[]>;
  reservations: MyReservation[] | undefined;
  coaches: PublicCoach[] | undefined;
  onBooked: () => void;
}) {
  const { orgId, child } = useMembership();
  const reservedIds = new Set((reservations ?? []).map((r) => r.sessionId));
  const bookable = (sessions.data ?? []).filter((s) => !reservedIds.has(s.id) && s.status === 'scheduled');
  return (
    <Card title={child ? `Book a class for ${child.firstName}` : 'Book a class'}>
      <ErrorNote>{sessions.error}</ErrorNote>
      {!sessions.data && !sessions.error && <Loading />}
      {sessions.data && bookable.length === 0 && (
        <p className="text-sm text-muted">
          {sessions.data.length === 0 ? 'No classes are scheduled in the next two weeks.' : `${child ? `${child.firstName} is` : 'You are'} booked into every class in the next two weeks.`}
        </p>
      )}
      {bookable.length > 0 && (
        <ul aria-label="Classes to book" className="divide-y divide-border">
          {bookable.map((s) => {
            const full = s.bookedCount >= s.capacity;
            return (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{s.name}</span>
                  <span className="block text-muted">
                    {formatDayTime(s.startsAt, s.timezone)} · {full ? `Full, ${s.waitlistCount} waiting` : `${s.capacity - s.bookedCount} of ${s.capacity} spots left`}
                    {s.access.coveredBy?.usesCredit && ` · uses one class from ${s.access.coveredBy.planName}`}
                  </span>
                  <With coaches={s.coaches} profiles={coaches} />
                  {s.access.refusal && (
                    <span className="mt-1 block">
                      {s.access.refusal.message}{' '}
                      {s.access.refusal.plans.length > 0 && (
                        <a href="#buy-a-plan" className="text-brand-ink underline">
                          See plans
                        </a>
                      )}
                    </span>
                  )}
                </span>
                {s.access.covered && (
                  <ActionButton
                    variant={full ? 'secondary' : 'primary'}
                    busy="Booking…"
                    onAction={async () => {
                      const result = await api.POST('/v1/my/orgs/{orgId}/reservations', { params: { path: { orgId } }, body: { sessionId: s.id } });
                      const message = failure(result, 'Could not book');
                      if (message) return message;
                      onBooked();
                    }}
                  >
                    {full ? 'Join waitlist' : 'Book'}
                  </ActionButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted">Classes for the next two weeks, at the time where they take place.</p>
    </Card>
  );
}

/** Who coaches a class. A name opens the profile of a coach who has written one. */
function With({ coaches, profiles }: { coaches: ClassCoach[]; profiles: PublicCoach[] | undefined }) {
  const [open, setOpen] = useState<PublicCoach>();
  if (coaches.length === 0) return null;
  return (
    <span className="block text-muted">
      With{' '}
      {coaches.map((c, i) => {
        const profile = profiles?.find((p) => p.userId === c.userId && (p.bio || p.photoUrl));
        return (
          <Fragment key={c.userId}>
            {i > 0 && ' and '}
            {profile ? (
              <button type="button" className="text-brand-ink underline" onClick={() => setOpen(profile)}>
                {c.name}
              </button>
            ) : (
              c.name
            )}
          </Fragment>
        );
      })}
      {open && (
        <Modal title={open.name} onClose={() => setOpen(undefined)}>
          <span className="flex items-start gap-4 text-text">
            <CoachPhoto coach={open} />
            <span className="min-w-0 whitespace-pre-wrap">{open.bio}</span>
          </span>
        </Modal>
      )}
    </span>
  );
}
