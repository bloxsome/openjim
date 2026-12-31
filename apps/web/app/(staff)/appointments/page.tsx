'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { AppointmentTypesCard } from '@/components/appointment-types';
import { BookDialog, type BookingStart } from '@/components/appointment-booking';
import { AppointmentDialog, MoveForm, useAppointmentSetup } from '@/components/appointments';
import { appointmentWhen } from '@/components/appointment-words';
import { DayGrid, GRID_LEGEND, gridSwatch, type GridColumn, type GridEntry } from '@/components/day-grid';
import { api, type Appointment, type ClassSession, type Coach, type Location } from '@/lib/api';
import { addDays, dayKey, formatCalendarDate, fullName, todayIn, weekStart, WEEKDAYS_SHORT, zonedToInstant } from '@/lib/format';
import { useLoad, useTab } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, EmptyState, ErrorNote, LinkButton, Loading, Modal, Notice, PageHeader, Segmented, Select, Tabs } from '../../ui';

const TABS = [
  { id: 'calendar', label: 'Calendar' },
  { id: 'types', label: 'Types' },
] as const;

export default function AppointmentsPage() {
  const [tab, setTab] = useTab(TABS, 'calendar');
  const setup = useAppointmentSetup();
  const { can } = useStaff();
  if (setup.loading) return setup.error ? <ErrorNote>{setup.error}</ErrorNote> : <Loading />;
  if (!setup.locations.length) {
    return (
      <EmptyState title="Add a location first" action={<LinkButton href="/settings" variant="primary">Open settings</LinkButton>}>
        Appointments take place at a location, in its time zone.
      </EmptyState>
    );
  }
  return (
    <>
      <PageHeader title="Appointments" subtitle="Personal training and other sessions booked with a coach" />
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="Appointment views" />
      {tab === 'types' && <AppointmentTypesCard types={setup.typesLoad} coaches={setup.everyCoach} locations={setup.locations} />}
      {tab === 'calendar' && can('appointment.manage') && setup.everyCoach.some((c) => !c.active) && <Stranded setup={setup} />}
      {tab === 'calendar' &&
        (setup.coaches.length === 0 ? (
          <EmptyState title="Nobody is set up as a coach yet" action={<LinkButton href="/coaches">Open coaches</LinkButton>}>
            Appointments are booked with a coach, in the hours they work.
          </EmptyState>
        ) : (
          <Calendar setup={setup} onTypes={() => setTab('types')} />
        ))}
    </>
  );
}

const STRANDED_DAYS = 60;

/** Upcoming appointments with someone who no longer coaches: the calendar only shows those who do. */
function Stranded({ setup: { coaches, everyCoach, locations } }: { setup: ReturnType<typeof useAppointmentSetup> }) {
  const { orgId } = useStaff();
  const [open, setOpen] = useState<string>();
  const [query] = useState(() => ({ from: new Date().toISOString(), to: new Date(Date.now() + STRANDED_DAYS * 86_400_000).toISOString() }));
  const upcoming = useLoad<Appointment[]>(() => api.GET('/v1/orgs/{orgId}/appointments', { params: { path: { orgId }, query } }), [orgId, query]);
  const gone = new Set(everyCoach.filter((c) => !c.active).map((c) => c.userId));
  const list = (upcoming.data ?? []).filter((a) => a.status === 'scheduled' && gone.has(a.coach.userId));
  return (
    <>
      <ErrorNote>{upcoming.error}</ErrorNote>
      {list.length > 0 && (
        <div className="mb-4">
          <Notice tone="warning">
            <p className="font-medium">These appointments are with someone who no longer coaches here. Move or cancel them.</p>
            <ul aria-label="Appointments without a coach" className="mt-2 space-y-1">
              {list.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {a.clients.filter((c) => c.status !== 'canceled').map((c) => fullName(c.person)).join(', ')}: {a.type.name} with {a.coach.name}, {appointmentWhen(a)}
                  </span>
                  <Button small variant="secondary" onClick={() => setOpen(a.id)}>
                    Open
                  </Button>
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}
      {open && <AppointmentDialog appointmentId={open} coaches={coaches} locations={locations} onClose={() => setOpen(undefined)} onChanged={upcoming.reload} />}
    </>
  );
}

const VIEWS = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: 'Week' },
] as const;

const COACH_KEY = 'openjim.appointmentCoach';
const PHONE = 640;

type Setup = ReturnType<typeof useAppointmentSetup>;

/** Which days the calendar shows, whose they are and where. */
function useCalendarView({ coaches, locations }: Pick<Setup, 'coaches' | 'locations'>) {
  const { me, membership } = useStaff();
  const self = membership.coach ? coaches.find((c) => c.userId === me.user.id) : undefined;
  const [view, setView] = useState<'day' | 'week'>('week');
  const [coachId, setCoachId] = useState<string>(self?.userId ?? '');
  useEffect(() => {
    if (window.innerWidth < PHONE) setView('day');
    const last = window.localStorage.getItem(COACH_KEY);
    if (last && coaches.some((c) => c.userId === last)) setCoachId(last);
    // Only what the page opens with.
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);
  const [locationId, setLocationId] = useState(locations[0]!.id);
  const location = locations.find((l) => l.id === locationId) ?? locations[0]!;
  const zone = location.timezone;
  const [date, setDate] = useState(() => todayIn(zone));

  // A week is one coach's; a day can show everybody side by side.
  const everyone = view === 'day' && !coachId && coaches.length > 1;
  const coach: Coach = coaches.find((c) => c.userId === coachId) ?? coaches[0]!;
  const start = view === 'week' ? weekStart(date) : date;
  const days = view === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(start, i)) : [start];
  return {
    view,
    everyone,
    coach,
    location,
    zone,
    start,
    days,
    setDate,
    setLocationId,
    setView: (next: 'day' | 'week') => {
      // From a week that has today in it, a day means today.
      if (next === 'day' && days.includes(todayIn(zone))) setDate(todayIn(zone));
      setView(next);
    },
    setCoachId: (userId: string) => {
      setCoachId(userId);
      window.localStorage.setItem(COACH_KEY, userId);
    },
  };
}

/** An appointment as the grid draws it. `elsewhere` names its location when that is not the one on show. */
function appointmentEntry(a: Appointment, column: string, elsewhere: string | undefined, onOpen: () => void): GridEntry {
  const here = a.clients.filter((c) => c.status !== 'canceled');
  const waiting = here.some((c) => c.status === 'booked');
  const repeating = here.some((c) => c.series);
  const uncovered = here.some((c) => c.payment.kind === 'uncovered');
  return {
    id: a.id,
    column,
    startsAt: a.startsAt,
    endsAt: a.endsAt,
    title: `${repeating ? '↻ ' : ''}${here.map((c) => fullName(c.person)).join(', ')}`,
    detail: [a.type.name, repeating && 'repeats', uncovered && 'not covered', elsewhere].filter(Boolean).join(', '),
    tone: a.issues.length || uncovered ? 'problem' : waiting ? 'appointment' : 'done',
    movable: waiting,
    onOpen,
  };
}

/** A class one of the coaches teaches: it takes their time, and is changed on its own page. */
function classEntry(s: ClassSession, coachUserId: string, column: string, elsewhere: string | undefined, onOpen: () => void): GridEntry {
  return {
    id: `${s.id}:${coachUserId}`,
    column,
    startsAt: s.startsAt,
    endsAt: s.endsAt,
    title: s.name,
    detail: [`Class, ${s.bookedCount} of ${s.capacity}`, elsewhere].filter(Boolean).join(', '),
    tone: 'class',
    movable: false,
    onOpen,
  };
}

function Calendar({ setup, onTypes }: { setup: Setup; onTypes: () => void }) {
  const { orgId } = useStaff();
  const router = useRouter();
  const { coaches, locations, types } = setup;
  const cal = useCalendarView(setup);
  const { view, everyone, coach, location, zone, start, days } = cal;
  const [open, setOpen] = useState<string>();
  // Pay lines, time off and a coach's own list link to one appointment.
  useEffect(() => setOpen(new URLSearchParams(window.location.search).get('open') ?? undefined), []);

  const query = useMemo(
    () => ({ from: zonedToInstant(start, '00:00', zone).toISOString(), to: zonedToInstant(addDays(start, view === 'week' ? 7 : 1), '00:00', zone).toISOString() }),
    [start, view, zone],
  );
  const shownCoach = everyone ? undefined : coach.userId;
  const appointments = useLoad<Appointment[]>(
    () => api.GET('/v1/orgs/{orgId}/appointments', { params: { path: { orgId }, query: { ...query, ...(shownCoach ? { coachUserId: shownCoach } : {}) } } }),
    [orgId, query, shownCoach],
  );
  const classes = useLoad<ClassSession[]>(() => api.GET('/v1/orgs/{orgId}/class-sessions', { params: { path: { orgId }, query } }), [orgId, query]);

  const [booking, setBooking] = useState<BookingStart>();
  const [moving, setMoving] = useState<{ appointment: Appointment; to: { coachUserId: string; startsAt: Date } }>();
  const reload = appointments.reload;

  const columns: GridColumn[] = everyone
    ? coaches.map((c) => ({ key: c.userId, label: c.name, today: start === todayIn(zone) }))
    : days.map((day) => {
        const weekday = WEEKDAYS_SHORT[new Date(`${day}T12:00:00Z`).getUTCDay()]!;
        return { key: day, label: view === 'day' ? coach.name : `${weekday} ${Number(day.slice(8))}`, note: day === todayIn(zone) ? 'Today' : undefined, today: day === todayIn(zone) };
      });
  const columnOf = (userId: string, startsAt: string) => (everyone ? userId : dayKey(startsAt, zone));
  const elsewhere = (l: string) => (l === location.id ? undefined : locations.find((x) => x.id === l)?.name);

  const entries: GridEntry[] = [
    ...(appointments.data ?? []).filter((a) => a.status === 'scheduled').map((a) => appointmentEntry(a, columnOf(a.coach.userId, a.startsAt), elsewhere(a.location.id), () => setOpen(a.id))),
    ...(classes.data ?? [])
      .filter((s) => s.status === 'scheduled')
      .flatMap((s) =>
        s.coaches
          .filter((c) => (everyone ? coaches.some((x) => x.userId === c.userId) : c.userId === coach.userId))
          .map((c) => classEntry(s, c.userId, columnOf(c.userId, s.startsAt), elsewhere(s.locationId), () => router.push(`/schedule/sessions/${s.id}`))),
      ),
  ];

  const place = (column: string, time: string) => ({
    coachUserId: everyone ? column : coach.userId,
    date: everyone ? start : column,
    time,
  });
  const none = !types.some((t) => t.active);

  return (
    <Card>
      <Toolbar
        cal={cal}
        coaches={coaches}
        locations={locations}
        onBook={none ? undefined : () => setBooking({ coachUserId: coach.userId, locationId: location.id, date: view === 'day' || !days.includes(todayIn(zone)) ? start : todayIn(zone) })}
      />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted">
        <p>
          Times are in {zone}.<span className="hidden sm:inline"> Click or draw on free time to book, and drag an appointment to move it.</span>
        </p>
        <p className="flex flex-wrap gap-x-3 gap-y-1">
          {GRID_LEGEND.map(([tone, label]) => (
            <span key={tone} className="inline-flex items-center gap-1.5">
              <span aria-hidden className={`h-3 w-3 rounded-[3px] ${gridSwatch(tone)}`} />
              {label}
            </span>
          ))}
        </p>
      </div>
      {none && (
        <div className="mb-3">
          <Notice>
            <span className="flex flex-wrap items-center justify-between gap-2">
              There is nothing to book yet: an appointment type says how long a session is and what it costs.
              <Button small variant="secondary" onClick={onTypes}>
                See types
              </Button>
            </span>
          </Notice>
        </div>
      )}
      <ErrorNote>{appointments.error ?? classes.error}</ErrorNote>
      {(!appointments.data || !classes.data) && !appointments.error && !classes.error ? (
        <Loading />
      ) : (
        <DayGrid
          columns={columns}
          entries={entries}
          timezone={zone}
          onCreate={none ? undefined : (column, time, minutes) => setBooking({ ...place(column, time), locationId: location.id, minutes })}
          onMove={(entry, column, time) => {
            const appointment = appointments.data?.find((a) => a.id === entry.id);
            const to = place(column, time);
            if (appointment) setMoving({ appointment, to: { coachUserId: to.coachUserId, startsAt: zonedToInstant(to.date, time, zone) } });
          }}
        />
      )}
      {booking && (
        <BookDialog
          start={booking}
          types={types}
          coaches={coaches}
          locations={locations}
          onClose={() => setBooking(undefined)}
          onDone={() => {
            setBooking(undefined);
            reload();
          }}
        />
      )}
      {moving && (
        <Modal title={`Move ${moving.appointment.type.name}`} onClose={() => setMoving(undefined)}>
          <MoveForm
            {...moving}
            coaches={coaches}
            locations={locations}
            onCancel={() => setMoving(undefined)}
            onDone={() => {
              setMoving(undefined);
              reload();
            }}
          />
        </Modal>
      )}
      {open && <AppointmentDialog appointmentId={open} coaches={coaches} locations={locations} onClose={() => setOpen(undefined)} onChanged={reload} />}
    </Card>
  );
}

/** Moving through the days, and choosing the view, the coach and the location. `onBook` is absent while there is nothing to book. */
function Toolbar({ cal, coaches, locations, onBook }: { cal: ReturnType<typeof useCalendarView>; coaches: Coach[]; locations: Location[]; onBook: (() => void) | undefined }) {
  const { view, everyone, coach, location, zone, start } = cal;
  const step = view === 'week' ? 7 : 1;
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h2 className="font-display text-xl">{view === 'week' ? `Week of ${formatCalendarDate(start)}` : formatCalendarDate(start)}</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="secondary" small aria-label={`Previous ${view}`} onClick={() => cal.setDate(addDays(start, -step))}>
            <ChevronLeft aria-hidden size={18} strokeWidth={1.75} />
          </Button>
          <Button variant="secondary" small onClick={() => cal.setDate(todayIn(zone))}>
            Today
          </Button>
          <Button variant="secondary" small aria-label={`Next ${view}`} onClick={() => cal.setDate(addDays(start, step))}>
            <ChevronRight aria-hidden size={18} strokeWidth={1.75} />
          </Button>
          <Segmented label="View" options={VIEWS} value={view} onChange={cal.setView} />
        </div>
      </div>
      <div className="flex w-full flex-wrap items-end gap-3 sm:w-auto">
        {coaches.length > 1 && (
          <div className="min-w-40 flex-1">
            <Select
              label="Coach"
              value={everyone ? '' : coach.userId}
              onChange={(event) => cal.setCoachId(event.target.value)}
            >
              {view === 'day' && <option value="">Every coach</option>}
              {coaches.map((c) => (
                <option key={c.userId} value={c.userId}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        {locations.length > 1 && (
          <div className="min-w-40 flex-1">
            <Select label="Location" value={location.id} onChange={(event) => cal.setLocationId(event.target.value)}>
              {locations.map((l: Location) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        <Button disabled={!onBook} onClick={onBook}>
          Book
        </Button>
      </div>
    </div>
  );
}
