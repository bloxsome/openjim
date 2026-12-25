'use client';

import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { AppointmentDialog, useAppointmentSetup } from '@/components/appointments';
import { MyProfileCard } from '@/components/coach-profile';
import { HoursCard, TimeOffCard, useLocations } from '@/components/coach-time';
import { coachNames } from '@/components/coaches';
import { Marker, phaseOf } from '@/components/today';
import { api, errorMessage, failure, type CalendarFeed, type Coach, type Appointment, type CoverRequest, type Location, type MyCoachingClass } from '@/lib/api';
import { dayKey, formatCalendarDate, formatDate, formatDayTime, formatDayTimeRange, formatTime, fullName, todayIn, zoneNote } from '@/lib/format';
import { useLoad, useTab } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Capacity, Card, CopyLine, EmptyState, ErrorNote, Loading, Notice, PageHeader, Tabs } from '../../ui';

const TABS = [
  { id: 'classes', label: 'My schedule' },
  { id: 'cover', label: 'Cover' },
  { id: 'time', label: 'Hours and time off' },
  { id: 'profile', label: 'Profile and calendar' },
] as const;

export default function CoachingPage() {
  const { orgId, me, membership } = useStaff();
  const [tab, setTab] = useTab(TABS, 'classes');
  const locations = useLocations();
  const cover = useLoad<CoverRequest[]>(() => api.GET('/v1/orgs/{orgId}/cover-requests', { params: { path: { orgId }, query: { mine: 'true' } } }), [orgId]);

  if (!membership.coach) return <EmptyState title="You are not set up as a coach">Someone who manages coaches can add you on the Coaches page.</EmptyState>;
  if (locations.error) return <ErrorNote>{locations.error}</ErrorNote>;
  if (!locations.data) return <Loading />;
  const asked = (cover.data ?? []).filter((c) => c.status === 'open' && c.coach.userId !== me.user.id && c.asked.some((a) => a.userId === me.user.id && !a.answer));

  return (
    <>
      <PageHeader title="My schedule" />
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="Coaching views" />
      {asked.length > 0 && tab === 'classes' && (
        <div className="mb-4">
          <Notice>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {asked.length === 1 ? `${asked[0]!.coach.name} is looking for cover for ${asked[0]!.session.name}.` : `Colleagues are looking for cover for ${asked.length} classes.`}
              <Button small variant="secondary" onClick={() => setTab('cover')}>
                Have a look
              </Button>
            </div>
          </Notice>
        </div>
      )}
      {tab === 'classes' && <MyClasses locations={locations.data} />}
      {tab === 'cover' && <Cover asked={asked} mine={(cover.data ?? []).filter((c) => c.coach.userId === me.user.id)} error={cover.error} loading={!cover.data} reload={cover.reload} />}
      {tab === 'time' && (
        <div className="space-y-6">
          <TimeOffCard />
          <HoursCard userId={me.user.id} editable />
        </div>
      )}
      {tab === 'profile' && (
        <div className="space-y-6">
          <Profile />
          <CalendarCard />
        </div>
      )}
    </>
  );
}

const DAY = 86_400_000;
const PAGE_DAYS = 14;

function MyClasses({ locations }: { locations: Location[] }) {
  const { orgId, me, timezone } = useStaff();
  const [page, setPage] = useState(0);
  const places = useMemo(() => new Map(locations.map((l) => [l.id, l])), [locations]);
  // Upcoming starts a few hours back, so that a class in progress can still be opened.
  const query = useMemo(() => {
    const start = Date.now() - 4 * 3_600_000 + page * PAGE_DAYS * DAY;
    return { from: new Date(start).toISOString(), to: new Date(start + PAGE_DAYS * DAY).toISOString() };
  }, [page]);
  const classes = useLoad<MyCoachingClass[]>(() => api.GET('/v1/orgs/{orgId}/coaching/classes', { params: { path: { orgId }, query } }), [orgId, query]);
  const appointments = useLoad<Appointment[]>(
    () => api.GET('/v1/orgs/{orgId}/appointments', { params: { path: { orgId }, query: { ...query, coachUserId: me.user.id } } }),
    [orgId, query, me.user.id],
  );
  const [open, setOpen] = useState<string>();
  const items = [
    ...(classes.data ?? []).map((c) => ({ kind: 'class' as const, id: c.id, startsAt: c.startsAt, zone: c.timezone, c })),
    ...(appointments.data ?? []).filter((a) => a.status === 'scheduled').map((a) => ({ kind: 'appointment' as const, id: a.id, startsAt: a.startsAt, zone: a.location.timezone, a })),
  ].sort((x, y) => Date.parse(x.startsAt) - Date.parse(y.startsAt));
  const days = new Map<string, typeof items>();
  for (const item of items) {
    const day = dayKey(item.startsAt, item.zone);
    days.set(day, [...(days.get(day) ?? []), item]);
  }
  const loaded = classes.data && appointments.data;
  const error = classes.error ?? appointments.error;
  const now = Date.now();
  // What the coach walks into first: the class or appointment under way, or else the one that starts soonest.
  const upNext = page === 0 ? items.find((item) => (item.kind === 'appointment' || item.c.status !== 'canceled') && phaseOf(item.kind === 'class' ? item.c : item.a, now) !== 'over') : undefined;
  const today = todayIn(timezone);
  const nothingToday = page === 0 && loaded && items.length > 0 && ![...days].some(([day, list]) => day === todayIn(list[0]!.zone));
  return (
    <Card
      title={page === 0 ? 'The next two weeks' : `${formatDate(query.from, timezone)} to ${formatDate(query.to, timezone)}`}
      actions={
        <>
          <Button small variant="secondary" onClick={() => setPage(page - 1)}>
            Earlier
          </Button>
          {page !== 0 && (
            <Button small variant="secondary" onClick={() => setPage(0)}>
              Today
            </Button>
          )}
          <Button small variant="secondary" onClick={() => setPage(page + 1)}>
            Later
          </Button>
        </>
      }
    >
      <ErrorNote>{error}</ErrorNote>
      {!loaded && !error && <Loading />}
      {loaded && items.length === 0 && <EmptyState title="Nothing in this time">Classes you lead or assist in, and your appointments, appear here.</EmptyState>}
      <div className="space-y-6">
        {nothingToday && (
          <section aria-label={formatCalendarDate(today)}>
            <h3 className="mb-1 flex items-center gap-2 font-display text-base">
              {formatCalendarDate(today)} <Marker>Today</Marker>
            </h3>
            <p className="border-t border-border py-3 text-sm text-muted">Nothing today.{upNext && ` You are next on ${formatDayTime(upNext.startsAt, upNext.zone)}.`}</p>
          </section>
        )}
        {[...days].map(([day, list]) => {
          const isToday = day === todayIn(list[0]!.zone);
          return (
            <section key={day} aria-label={formatCalendarDate(day)}>
              <h3 className="mb-1 flex items-center gap-2 font-display text-base">
                {formatCalendarDate(day)} {isToday && <Marker>Today</Marker>}
              </h3>
              <ul className="divide-y divide-border border-t border-border">
                {list.map((item) => {
                  const first = item === upNext;
                  const mark = first && (phaseOf(item.kind === 'class' ? item.c : item.a, now) === 'now' ? <Marker>Now</Marker> : <Marker quiet>Next</Marker>);
                  if (item.kind === 'appointment') return <MyAppointment key={item.id} appointment={item.a} mark={mark} onOpen={() => setOpen(item.id)} />;
                  const { c } = item;
                  const place = places.get(c.locationId);
                  const canceled = c.status === 'canceled';
                  const over = canceled || phaseOf(c, now) === 'over';
                  return (
                    <li key={c.id}>
                      <Link href={`/coaching/classes/${c.id}`} className={`${rowClass} ${over ? 'text-muted' : ''}`}>
                        <When at={c} zone={c.timezone} quiet={over} />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className={`font-semibold ${canceled ? 'line-through' : over ? 'underline' : 'text-brand-ink underline'}`}>{c.name}</span>
                            {mark}
                            {canceled && <Badge tone="bad">Canceled</Badge>}
                            {c.role === 'assistant' && <Badge>Assisting</Badge>}
                            {c.cover && <Badge tone="info">Looking for cover</Badge>}
                          </span>
                          <span className="block text-muted">
                            {place?.name}
                            {c.coaches.length > 1 && `, ${coachNames(c.coaches)}`}
                          </span>
                          {!canceled && (
                            <span className="block pt-0.5">
                              <Capacity booked={c.bookedCount} capacity={c.capacity} waitlist={c.waitlistCount} />
                            </span>
                          )}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      {open && <OpenAppointment appointmentId={open} onClose={() => setOpen(undefined)} onChanged={appointments.reload} />}
    </Card>
  );
}

const rowClass = 'flex w-full items-start gap-3 py-3 text-left text-sm transition-colors hover:bg-sunken/50 focus-visible:-outline-offset-2';

/** When something starts, set apart so that a day reads down its left edge like a timetable. */
function When({ at, zone, quiet }: { at: { startsAt: string; endsAt: string }; zone: string; quiet?: boolean }) {
  return (
    <span className="tabular-nums w-20 shrink-0">
      <span className={`block ${quiet ? '' : 'font-semibold'}`}>{formatTime(at.startsAt, zone)}</span>
      <span className="block text-xs text-muted">
        to {formatTime(at.endsAt, zone)}
        {zoneNote(at.startsAt, zone)}
      </span>
    </span>
  );
}

function MyAppointment({ appointment: a, mark, onOpen }: { appointment: Appointment; mark: ReactNode; onOpen: () => void }) {
  const clients = a.clients.filter((c) => c.status !== 'canceled');
  return (
    <li>
      <button type="button" onClick={onOpen} className={rowClass}>
        <When at={a} zone={a.location.timezone} />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-brand-ink underline">{clients.map((c) => fullName(c.person)).join(', ')}</span>
            {mark}
            <Badge tone="info">Appointment</Badge>
            {a.issues.length > 0 && <Badge tone="bad">Needs moving</Badge>}
            {clients.every((c) => c.checkedIn) && <Badge tone="good">Checked in</Badge>}
          </span>
          <span className="block text-muted">
            {a.type.name}, {a.location.name}
          </span>
        </span>
      </button>
    </li>
  );
}

function OpenAppointment(props: { appointmentId: string; onClose: () => void; onChanged: () => void }) {
  const setup = useAppointmentSetup();
  if (setup.error) return <ErrorNote>{setup.error}</ErrorNote>;
  return setup.ready ? <AppointmentDialog {...props} coaches={setup.coaches} locations={setup.locations} /> : null;
}

function Cover({ asked, mine, error, loading, reload }: { asked: CoverRequest[]; mine: CoverRequest[]; error: string | undefined; loading: boolean; reload: () => void }) {
  const { orgId } = useStaff();
  const [news, setNews] = useState<{ tone: 'success' | 'warning'; text: string }>();
  const recent = mine.filter((c) => c.status === 'open' || new Date(c.session.startsAt).getTime() > Date.now());
  const answer = (id: string, what: 'accept' | 'decline') =>
    what === 'accept'
      ? api.POST('/v1/orgs/{orgId}/cover-requests/{coverId}/accept', { params: { path: { orgId, coverId: id } } })
      : api.POST('/v1/orgs/{orgId}/cover-requests/{coverId}/decline', { params: { path: { orgId, coverId: id } } });
  const when = (c: CoverRequest) => `${formatDayTimeRange(c.session, c.session.timezone)}, ${c.session.location}`;
  return (
    <div className="space-y-6">
      <ErrorNote>{error}</ErrorNote>
      {news && <Notice tone={news.tone}>{news.text}</Notice>}
      <Card title="Can you cover?">
        {loading && !error && <Loading />}
        {!loading && asked.length === 0 && <p className="text-sm text-muted">Nobody needs you to cover a class right now.</p>}
        <ul aria-label="Classes that need cover" className="divide-y divide-border">
          {asked.map((c) => (
            <li key={c.id} className="space-y-2 py-3 text-sm first:pt-0">
              <div>
                <p className="font-medium">
                  {c.session.name} {c.role === 'assistant' && <Badge>Assisting</Badge>}
                </p>
                <p>{when(c)}</p>
                <p className="text-muted">
                  For {c.coach.name}
                  {c.note && `: ${c.note}`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <ActionButton
                  variant="primary"
                  busy="Accepting…"
                  onAction={async () => {
                    const result = await answer(c.id, 'accept');
                    const message = failure(result, 'Could not accept');
                    // Too late is an answer, not something to try again: say so and take the class off the list.
                    const late = (result.error as { error?: { code?: string } } | undefined)?.error?.code === 'cover_taken';
                    if (message && !late) return message;
                    setNews(
                      late
                        ? { tone: 'warning', text: `Someone else has already taken ${c.session.name}, ${when(c)}.` }
                        : { tone: 'success', text: `${c.session.name} is yours: ${when(c)}. ${c.coach.name} has been told.` },
                    );
                    reload();
                  }}
                >
                  Take this class
                </ActionButton>
                <ActionButton
                  onAction={async () => {
                    const message = failure(await answer(c.id, 'decline'), 'Could not decline');
                    if (message) return message;
                    reload();
                  }}
                >
                  I cannot
                </ActionButton>
              </div>
            </li>
          ))}
        </ul>
      </Card>
      {recent.length > 0 && (
        <Card title="Your requests">
          <ul aria-label="Your requests" className="divide-y divide-border">
            {recent.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                <div>
                  <p className="font-medium">{c.session.name}</p>
                  <p>{when(c)}</p>
                  <CoverProgress cover={c} />
                </div>
                {c.status === 'open' && <StopCover coverId={c.id} onDone={reload} />}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function CoverProgress({ cover: c }: { cover: CoverRequest }) {
  if (c.status === 'filled') return <p className="text-success">{c.acceptedBy?.name} is taking it.</p>;
  if (c.status !== 'open') return <p className="text-muted">You keep this class, or it no longer needs cover.</p>;
  const waiting = c.asked.filter((a) => !a.answer).length;
  return (
    <p className="text-muted">
      {c.asked.length === 0 ? 'No colleague is qualified and free.' : `${waiting} of ${c.asked.length} asked have not answered yet.`}{' '}
      {c.escalated ? 'Managers have been told.' : `Managers are told if nobody accepts by ${formatDayTime(c.respondBy, c.session.timezone)}.`}
    </p>
  );
}

function StopCover({ coverId, onDone }: { coverId: string; onDone: () => void }) {
  const { orgId } = useStaff();
  return (
    <ActionButton
      onAction={async () => {
        const result = await api.POST('/v1/orgs/{orgId}/cover-requests/{coverId}/cancel', { params: { path: { orgId, coverId } } });
        const message = failure(result, 'Could not stop the search');
        if (message) return message;
        onDone();
      }}
    >
      I can make it after all
    </ActionButton>
  );
}

function Profile() {
  const { orgId } = useStaff();
  const profile = useLoad<Coach>(() => api.GET('/v1/orgs/{orgId}/coaching/profile', { params: { path: { orgId } } }), [orgId]);
  if (profile.error) return <ErrorNote>{profile.error}</ErrorNote>;
  return profile.data ? <MyProfileCard coach={profile.data} onSaved={profile.set} /> : <Loading />;
}

function CalendarCard() {
  const { orgId, timezone } = useStaff();
  const path = { orgId };
  const feed = useLoad<CalendarFeed>(() => api.GET('/v1/orgs/{orgId}/coaching/calendar-feed', { params: { path } }), [orgId]);
  const [url, setUrl] = useState<string>();
  const create = async () => {
    const result = await api.POST('/v1/orgs/{orgId}/coaching/calendar-feed', { params: { path } });
    if (!result.data) return errorMessage(result.error, 'Could not make the address');
    setUrl(result.data.url);
    feed.set({ createdAt: result.data.createdAt });
  };
  const createdAt = feed.data?.createdAt;
  return (
    <Card title="Your schedule in your own calendar">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Google Calendar, Apple Calendar and Outlook can follow a secret address and show your classes and appointments, with their times and places. It never names members.
        </p>
        <ErrorNote>{feed.error}</ErrorNote>
        {url && (
          <Notice tone="success">
            <p className="mb-2">Add this address to your calendar as a subscription. Copy it now: it is not shown again.</p>
            <CopyLine value={url} testId="feed-url" copyLabel="Copy address" />
          </Notice>
        )}
        {feed.data && !createdAt && (
          <ActionButton small={false} variant="primary" onAction={create}>
            Make a calendar address
          </ActionButton>
        )}
        {createdAt && (
          <>
            <p className="text-sm">Your address was made on {formatDate(createdAt, timezone)}. Anyone who has it can see your classes, so replace it if it gets into the wrong hands.</p>
            <div className="flex flex-wrap gap-2">
              <ActionButton
                confirm={{ title: 'Replace the address?', body: 'Calendars that follow the old address stop updating until you give them the new one.', action: 'Replace address' }}
                onAction={create}
              >
                Replace address
              </ActionButton>
              <ActionButton
                variant="danger"
                confirm={{ title: 'Turn the address off?', body: 'Calendars that follow it stop updating.', action: 'Turn off' }}
                onAction={async () => {
                  const message = failure(await api.DELETE('/v1/orgs/{orgId}/coaching/calendar-feed', { params: { path } }), 'Could not turn it off');
                  if (message) return message;
                  setUrl(undefined);
                  feed.set({ createdAt: null });
                }}
              >
                Turn off
              </ActionButton>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
