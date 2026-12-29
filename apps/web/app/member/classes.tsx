'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Fragment, useState, type ReactNode } from 'react';
import { CoachPhoto } from '@/components/coach-profile';
import { Few } from '@/components/few';
import { canCheckIn, classBooking, MemberCheckInButton, opensAtLabel, opensToday } from '@/components/member-checkin';
import { api, failure, type ClassCoach, type MyCheckinSettings, type MyClassSession, type MyReservation, type PublicCoach } from '@/lib/api';
import { addDays, dayKey, formatDayTime, formatTime, todayIn, zoneNote } from '@/lib/format';
import { useLoad, useNow, type Loaded } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { ActionButton, Badge, Capacity, Card, ErrorNote, Loading, Modal } from '../ui';

const DAYS = 14;

/** The booked classes, with checking in and canceling. */
export function UpcomingClasses({ reservations, coaches, onChanged }: { reservations: Loaded<MyReservation[]>; coaches: PublicCoach[] | undefined; onChanged: () => void }) {
  const { orgId, child } = useMembership();
  const checkin = useLoad<MyCheckinSettings>(() => api.GET('/v1/my/orgs/{orgId}/checkin-settings', { params: { path: { orgId } } }), [orgId]);
  const rules = checkin.data;
  const now = useNow();
  return (
    <Card title={child ? `${child.firstName}’s upcoming classes` : 'Upcoming classes'}>
      <ErrorNote>{reservations.error}</ErrorNote>
      {!reservations.data && !reservations.error && <Loading />}
      {reservations.data?.length === 0 && (
        <p className="text-sm text-muted">{child ? `${child.firstName} is not booked into a class yet.` : 'You have not booked a class yet.'} Pick a day and a class to book.</p>
      )}
      {!!reservations.data?.length && (
        <Few items={reservations.data} few={2} noun="classes">
          {(shown) => (
            <ul aria-label="My upcoming classes" className="-my-3 divide-y divide-border">
              {shown.map((r) => {
                const own = classBooking(r);
                const when = formatDayTime(r.session.startsAt, r.session.timezone);
                const booked = r.status === 'booked';
                return (
                  <li key={r.id} className="flex items-start justify-between gap-3 py-3 text-sm">
                    <span className="min-w-0">
                      <span className="text-base font-semibold">{r.session.name}</span>{' '}
                      {booked ? <Badge tone="good">Booked</Badge> : <Badge tone="warn">Waitlist #{r.waitlistPosition}</Badge>} {r.checkedIn && <Badge tone="info">Checked in</Badge>}
                      <span className="block tabular-nums">{when}</span>
                      {rules && opensToday(own, rules, now) && <span className="block text-muted">{opensAtLabel(own, rules)}</span>}
                      <With coaches={r.session.coaches} profiles={coaches} />
                    </span>
                    <span className="flex max-w-1/2 shrink-0 flex-col items-end gap-2">
                      {rules && canCheckIn(own, rules, now) && <MemberCheckInButton orgId={orgId} booking={own} settings={rules} onDone={reservations.reload} />}
                      {!r.checkedIn && (
                        <ActionButton
                          variant="danger"
                          confirm={{
                            title: booked ? 'Cancel this booking?' : 'Leave the waitlist?',
                            body: `${r.session.name}, ${when}. ${booked ? 'Your spot goes to the next person on the waitlist and any class credit is returned.' : 'You lose your place in the queue.'}`,
                            action: booked ? 'Cancel booking' : 'Leave waitlist',
                          }}
                          onAction={async () => {
                            const result = await api.DELETE('/v1/my/orgs/{orgId}/reservations/{reservationId}', { params: { path: { orgId, reservationId: r.id } } });
                            const message = failure(result, 'Could not cancel');
                            if (message) return message;
                            onChanged();
                          }}
                        >
                          {booked ? 'Cancel booking' : 'Leave waitlist'}
                        </ActionButton>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Few>
      )}
    </Card>
  );
}

/** The next two weeks, one day at a time. The day is in the address, so that coming back to the page shows it again. */
export function BookByDay({
  reservations,
  coaches,
  tick,
  actions,
  onChanged,
}: {
  reservations: MyReservation[] | undefined;
  coaches: PublicCoach[] | undefined;
  /** Raised when what they hold or have booked has changed, which decides what they can book. */
  tick: number;
  actions?: ReactNode;
  onChanged: () => void;
}) {
  const { orgId, timezone, child } = useMembership();
  const asked = useSearchParams().get('day');
  useNow();
  const today = todayIn(timezone);
  const sessions = useLoad<MyClassSession[]>(() => {
    const now = Date.now();
    // A day more than is shown: at another location the last day can end later.
    const query = { from: new Date(now).toISOString(), to: new Date(now + (DAYS + 1) * 86_400_000).toISOString() };
    return api.GET('/v1/my/orgs/{orgId}/class-sessions', { params: { path: { orgId }, query } });
  }, [orgId, today, tick]);

  const byDay = new Map<string, MyClassSession[]>();
  for (const s of sessions.data ?? []) {
    if (s.status !== 'scheduled') continue;
    const key = dayKey(s.startsAt, s.timezone);
    byDay.set(key, [...(byDay.get(key) ?? []), s]);
  }
  // At a location further west it can still be yesterday.
  const first = [today, ...byDay.keys()].sort()[0]!;
  const days = Array.from({ length: DAYS }, (_, i) => addDays(first, i));
  // Without a choice, the first day there is something to go to: in the evening that is tomorrow.
  const day = days.find((d) => d === asked) ?? days.find((d) => byDay.has(d)) ?? today;
  const classes = byDay.get(day) ?? [];
  const mine = new Map(reservations?.map((r) => [r.sessionId, r]));

  return (
    <Card title={child ? `Book a class for ${child.firstName}` : 'Book a class'} actions={actions}>
      <ErrorNote>{sessions.error}</ErrorNote>
      {!sessions.data && !sessions.error && <Loading />}
      {sessions.data && byDay.size === 0 && <p className="text-sm text-muted">No classes are scheduled in the next two weeks.</p>}
      {byDay.size > 0 && (
        <>
          <div role="group" aria-label="Day" className="-mx-2 grid grid-cols-7 gap-1 sm:mx-0">
            {days.map((d) => {
              const count = byDay.get(d)?.length ?? 0;
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={d === day}
                  onClick={() => window.history.replaceState(null, '', `?day=${d}`)}
                  className={`flex min-h-14 flex-col items-center justify-center rounded-md text-xs font-semibold transition-colors ${
                    d === day ? 'bg-brand text-brand-text' : `hover:bg-sunken ${count > 0 ? 'text-text' : 'text-muted'}`
                  }`}
                >
                  <span className={d === day || count === 0 ? '' : 'text-muted'}>{d === today ? 'Today' : calendarDay(d, { weekday: 'short' })}</span>{' '}
                  <span className="text-lg leading-tight tabular-nums">{Number(d.slice(8))}</span>{' '}
                  <span className="sr-only">
                    {calendarDay(d, { month: 'long' })}: {count === 0 ? 'no classes' : count === 1 ? '1 class' : `${count} classes`}
                  </span>
                  <span className={`h-1.5 w-1.5 rounded-full ${count === 0 ? '' : d === day ? 'bg-brand-text' : 'bg-brand-ink'}`} />
                </button>
              );
            })}
          </div>
          <h3 className="mt-4 border-b border-border pb-2 font-semibold">{dayHeading(day, today)}</h3>
          {classes.length === 0 ? (
            <p className="pt-3 text-sm text-muted">{day === today ? 'No more classes today.' : 'No classes on this day.'} Days with a dot have classes.</p>
          ) : (
            <ul aria-label="Classes to book" className="-mb-3 divide-y divide-border">
              {classes.map((s) => (
                <ClassRow key={s.id} session={s} mine={mine.get(s.id)} coaches={coaches} onChanged={onChanged} />
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function ClassRow({ session: s, mine, coaches, onChanged }: { session: MyClassSession; mine: MyReservation | undefined; coaches: PublicCoach[] | undefined; onChanged: () => void }) {
  const { orgId } = useMembership();
  const full = s.bookedCount >= s.capacity;
  const [time, note] = [formatTime(s.startsAt, s.timezone), zoneNote(s.startsAt, s.timezone)];
  const whole = formatDayTime(s.startsAt, s.timezone);
  // The day is in the heading; it stays in the row's text for screen readers, which meet the row on its own.
  const said = whole.endsWith(time + note) ? whole.slice(0, whole.length - (time + note).length) : undefined;
  return (
    <li className="grid grid-cols-[4.25rem_minmax(0,1fr)_auto] items-start gap-x-3 py-3 text-sm sm:grid-cols-[5rem_minmax(0,1fr)_auto]">
      <span className="pt-px font-semibold tabular-nums">
        {said === undefined ? (
          whole
        ) : (
          <>
            <span className="sr-only">{said}</span>
            {time}
            {note && <span className="block text-xs font-normal text-muted">{note}</span>}
          </>
        )}
      </span>
      <span className="min-w-0">
        <span className="text-base leading-snug font-semibold">{s.name}</span>
        <With coaches={s.coaches} profiles={coaches} />
        <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <Capacity booked={s.bookedCount} capacity={s.capacity} waitlist={s.waitlistCount} />
          {!full && <span className="text-muted">{s.capacity - s.bookedCount} left</span>}
        </span>
        {!mine && s.access.coveredBy?.usesCredit && <span className="mt-1 block text-xs text-muted">Uses one class from {s.access.coveredBy.planName}</span>}
        {!mine && s.access.refusal && (
          <span className="mt-1 block">
            {s.access.refusal.message}{' '}
            {s.access.refusal.plans.length > 0 && (
              <Link href="/member/membership#buy-a-plan" className="text-brand-ink underline">
                See plans
              </Link>
            )}
          </span>
        )}
      </span>
      {mine ? (
        mine.status === 'booked' ? <Badge tone="good">Booked</Badge> : <Badge tone="warn">Waitlist #{mine.waitlistPosition}</Badge>
      ) : (
        s.access.covered && (
          <ActionButton
            variant={full ? 'secondary' : 'primary'}
            busy="Booking…"
            onAction={async () => {
              const result = await api.POST('/v1/my/orgs/{orgId}/reservations', { params: { path: { orgId } }, body: { sessionId: s.id } });
              const message = failure(result, 'Could not book');
              if (message) return message;
              onChanged();
            }}
          >
            {full ? 'Join waitlist' : 'Book'}
          </ActionButton>
        )
      )}
    </li>
  );
}

const calendarDay = (day: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
/** Today, Tomorrow, or Saturday, Dec 26 */
const dayHeading = (day: string, today: string) => {
  const date = calendarDay(day, { weekday: 'long', month: 'short', day: 'numeric' });
  const near = day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : undefined;
  return near ? `${near}, ${date}` : date;
};

/** Who coaches a class. A name opens the profile of a coach who has written one. */
function With({ coaches, profiles = [] }: { coaches: ClassCoach[]; profiles?: PublicCoach[] | undefined }) {
  const [open, setOpen] = useState<PublicCoach>();
  if (coaches.length === 0) return null;
  return (
    <span className="block text-muted">
      With{' '}
      {coaches.map((c, i) => {
        const profile = profiles.find((p) => p.userId === c.userId && (p.bio || p.photoUrl));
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
