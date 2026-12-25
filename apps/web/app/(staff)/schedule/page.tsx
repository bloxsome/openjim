'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, failure, type Body, type ClassSeries, type ClassSession, type Location } from '@/lib/api';
import { ClassTypesCard, ClassTypeSelect } from '@/components/class-types';
import { chosenCoaches, CoachFields, coachNames, CoachState, needsAttention } from '@/components/coaches';
import { LocationSelect, ProgramSelect } from '@/components/schedule';
import { Marker, phaseOf } from '@/components/today';
import { usePrograms } from '@/components/workouts';
import {
  addDays,
  dayKey,
  formatCalendarDate,
  formatLocalTime,
  formatTime,
  text,
  timeKey,
  todayIn,
  weekStart,
  WEEKDAYS,
  WEEKDAYS_SHORT,
  wholeNumber,
  zoneNote,
  zonedToInstant,
} from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Capacity, Card, Checkbox, EmptyState, ErrorNote, Field, Form, LinkButton, Loading, Modal, Notice, PageHeader, Select, Table, Tabs, Td, Textarea, Th } from '../../ui';

const TABS = [
  { id: 'week', label: 'Week' },
  { id: 'series', label: 'Recurring classes' },
  { id: 'types', label: 'Class types' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export default function SchedulePage() {
  const { orgId, can } = useStaff();
  const manage = can('schedule.manage');
  const [tab, setTab] = useState<TabId>('week');
  // Read once: from then on the state leads and the address follows. The week stays in the address beside it.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab');
    const found = TABS.find((t) => t.id === wanted);
    if (found) setTab(found.id);
  }, []);
  const openTab = (next: TabId) => {
    setTab(next);
    keepInAddress('tab', next === 'week' ? undefined : next);
  };
  const [dialog, setDialog] = useState<'series' | 'session'>();
  const [version, setVersion] = useState(0);
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);

  if (locations.error) return <ErrorNote>{locations.error}</ErrorNote>;
  if (!locations.data) return <Loading />;
  const hasLocations = locations.data.length > 0;

  return (
    <>
      <PageHeader
        title="Schedule"
        actions={
          manage &&
          hasLocations && (
            <>
              <Button variant="secondary" onClick={() => setDialog('session')}>
                New one-off session
              </Button>
              <Button onClick={() => setDialog('series')}>New recurring class</Button>
            </>
          )
        }
      />
      {!hasLocations ? (
        <EmptyState title="Add a location first" action={<LinkButton href="/settings" variant="primary">Open settings</LinkButton>}>
          Every class takes place at a location, and its times are shown in that location’s time zone.
        </EmptyState>
      ) : (
        <>
          <Tabs tabs={TABS} value={tab} onChange={openTab} label="Schedule views" />
          {tab === 'week' && <WeekView refresh={version} locations={locations.data} />}
          {tab === 'series' && <SeriesList refresh={version} locations={locations.data} />}
          {tab === 'types' && <ClassTypesCard manage={manage} />}
        </>
      )}
      {dialog === 'series' && (
        <Modal title="New recurring class" onClose={() => setDialog(undefined)} wide>
          <SeriesForm
            locations={locations.data}
            onCancel={() => setDialog(undefined)}
            onDone={() => {
              setDialog(undefined);
              setVersion((v) => v + 1);
            }}
          />
        </Modal>
      )}
      {dialog === 'session' && (
        <Modal title="New one-off session" onClose={() => setDialog(undefined)}>
          <SessionForm
            locations={locations.data}
            onCancel={() => setDialog(undefined)}
            onDone={() => {
              setDialog(undefined);
              setVersion((v) => v + 1);
            }}
          />
        </Modal>
      )}
    </>
  );
}

// Week view ------------------------------------------------------------------------

/** Keep a choice in the address, next to whatever else is there, so that a reload or a shared link shows the same thing. */
function keepInAddress(name: string, value: string | undefined) {
  const url = new URL(window.location.href);
  if (value === undefined) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  window.history.replaceState(null, '', url.pathname + url.search);
}

const weekInAddress = (): string | undefined => {
  const wanted = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('week');
  return wanted && /^\d{4}-\d{2}-\d{2}$/.test(wanted) && !Number.isNaN(Date.parse(wanted)) ? weekStart(wanted) : undefined;
};

function WeekView({ locations, refresh }: { locations: Location[]; refresh: number }) {
  const { orgId, timezone } = useStaff();
  const [start, setStart] = useState(() => weekInAddress() ?? weekStart(todayIn(timezone)));
  const [locationId, setLocationId] = useState('');
  const [onlyAttention, setOnlyAttention] = useState(false);
  const places = useMemo(() => new Map(locations.map((l) => [l.id, l])), [locations]);
  const today = todayIn(places.get(locationId)?.timezone ?? timezone);
  const thisWeek = weekStart(today);
  /** Set by "Today": once that week is on the page, bring the day into view. */
  const jump = useRef(false);

  const show = (week: string) => {
    setStart(week);
    keepInAddress('week', week === thisWeek ? undefined : week);
  };

  // Ask for a day either side: the week is in each location's own zone, the query is in instants.
  const query = useMemo(
    () => ({
      from: `${addDays(start, -1)}T00:00:00Z`,
      to: `${addDays(start, 8)}T00:00:00Z`,
      ...(locationId ? { locationId } : {}),
    }),
    [start, locationId],
  );
  const sessions = useLoad<ClassSession[]>(
    () => api.GET('/v1/orgs/{orgId}/class-sessions', { params: { path: { orgId }, query } }),
    [orgId, query, refresh],
  );

  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const byDay = new Map<string, ClassSession[]>(days.map((d) => [d, []]));
  for (const session of sessions.data ?? []) {
    const key = dayKey(session.startsAt, session.timezone);
    byDay.get(key)?.push(session);
  }
  const week = [...byDay.values()].flat();
  const attention = week.filter(needsAttention).length;
  const filtered = onlyAttention && attention > 0;
  const shown = (day: string) => byDay.get(day)!.filter((s) => !filtered || needsAttention(s));
  const severalPlaces = locations.length > 1;
  const now = Date.now();
  const next = start === thisWeek ? byDay.get(today)?.find((s) => s.status !== 'canceled' && phaseOf(s, now) === 'ahead') : undefined;

  const ready = !sessions.loading && !!sessions.data;
  useEffect(() => {
    if (!ready || !jump.current) return;
    jump.current = false;
    document.getElementById(`day-${today}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [ready, start, today]);

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-xl">Week of {formatCalendarDate(start)}</h2>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant="secondary" small onClick={() => show(addDays(start, -7))}>
              <ChevronLeft aria-hidden size={16} strokeWidth={1.75} className="sm:-ml-1" />
              <span className="sr-only sm:not-sr-only">Previous week</span>
            </Button>
            <Button
              variant="secondary"
              small
              onClick={() => {
                jump.current = true;
                if (start === thisWeek) document.getElementById(`day-${today}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
                else show(thisWeek);
              }}
            >
              Today
            </Button>
            <Button variant="secondary" small onClick={() => show(addDays(start, 7))}>
              <span className="sr-only sm:not-sr-only">Next week</span>
              <ChevronRight aria-hidden size={16} strokeWidth={1.75} className="sm:-mr-1" />
            </Button>
          </div>
        </div>
        {severalPlaces && (
          <div className="w-full sm:w-56">
            <Select label="Location" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
              <option value="">All locations</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </div>
        )}
      </div>

      {/* The shape of the week at a glance; each day leads to its classes below. */}
      <nav aria-label="Days of this week" className="mb-5 grid grid-cols-7 overflow-hidden rounded-md border border-border text-center">
        {days.map((day, index) => {
          const count = shown(day).filter((s) => s.status !== 'canceled').length;
          const isToday = day === today;
          const inside = (
            <>
              <span className={`block text-xs ${isToday ? 'font-semibold text-text' : 'text-muted'}`}>{WEEKDAYS_SHORT[(index + 1) % 7]}</span>{' '}
              <span className={`font-display tabular-nums block text-lg leading-tight ${day < today && !isToday ? 'text-muted' : ''}`}>{Number(day.slice(8))}</span>{' '}
              <span className="tabular-nums block text-xs text-muted">
                {!sessions.data ? ' ' : count > 0 ? count : <span aria-hidden>–</span>}
                {sessions.data && <span className="sr-only">{count === 0 ? 'no classes' : count === 1 ? ' class' : ' classes'}</span>}
              </span>
            </>
          );
          const box = `relative block px-1 py-2 ${index > 0 ? 'border-l border-border' : ''} ${isToday ? 'bg-brand-soft' : ''}`;
          return count > 0 ? (
            <a key={day} href={`#day-${day}`} aria-current={isToday ? 'date' : undefined} className={`${box} transition-colors hover:bg-sunken/70 focus-visible:-outline-offset-2`}>
              {inside}
              {isToday && <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-brand" />}
            </a>
          ) : (
            <span key={day} className={box}>
              {inside}
              {isToday && <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-brand" />}
            </span>
          );
        })}
      </nav>

      <ErrorNote>{sessions.error}</ErrorNote>
      {!sessions.data && !sessions.error && <Loading />}
      {sessions.data && week.length === 0 && (
        <EmptyState title="Nothing scheduled this week">
          Create a recurring class or a one-off session with the buttons above, or look at another week.
        </EmptyState>
      )}
      {attention > 0 && (
        <div className="mb-4">
          <Notice tone="warning">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {attention === 1 ? 'One class this week needs' : `${attention} classes this week need`} a coach, or someone else than the coach they have.
              </span>
              <Checkbox checked={onlyAttention} onChange={(event) => setOnlyAttention(event.target.checked)} label="Show only those" />
            </div>
          </Notice>
        </div>
      )}
      {sessions.data && week.length > 0 && (
        <div className="space-y-6">
          {days.map((day) => {
            const list = shown(day);
            const isToday = day === today;
            if (list.length === 0 && !(isToday && !filtered)) return null;
            return (
              <section key={day} id={`day-${day}`} aria-label={formatCalendarDate(day)} className="scroll-mt-20">
                <h3 className={`mb-1 flex items-center gap-2 font-display text-base ${day < today ? 'text-muted' : ''}`}>
                  {formatCalendarDate(day)} {isToday && <Marker>Today</Marker>}
                </h3>
                {list.length === 0 ? (
                  <p className="border-t border-border-strong py-2.5 text-sm text-muted">No classes today.</p>
                ) : (
                  <Table
                    caption={`Classes on ${formatCalendarDate(day)}`}
                    head={
                      <>
                        <Th className="w-48">Time</Th>
                        <Th>Class</Th>
                        {severalPlaces && <Th className="hidden w-40 sm:table-cell">Location</Th>}
                        <Th className="w-56">Coach</Th>
                        <Th className="w-56">Booked</Th>
                      </>
                    }
                  >
                    {list.map((s) => {
                      const location = places.get(s.locationId);
                      const zone = s.timezone;
                      const canceled = s.status === 'canceled';
                      const phase = phaseOf(s, now);
                      return (
                        <tr key={s.id} className={canceled || phase === 'over' ? 'text-muted' : ''}>
                          <Td className="whitespace-nowrap">
                            {formatTime(s.startsAt, zone)} – {formatTime(s.endsAt, zone)}
                            <span className="text-xs text-muted">{zoneNote(s.startsAt, zone)}</span>
                          </Td>
                          <Td>
                            <Link href={`/schedule/sessions/${s.id}`} className={`font-medium underline ${canceled ? 'line-through' : phase === 'over' ? '' : 'text-brand-ink'}`}>
                              {s.name}
                            </Link>{' '}
                            {canceled && <Badge tone="bad">Canceled</Badge>}
                            {!s.seriesId && !canceled && <Badge>One-off</Badge>} {!canceled && phase === 'now' && <Marker>Now</Marker>}
                            {s === next && <Marker quiet>Next</Marker>}
                            {s.classType && <span className="block text-xs text-muted">{s.classType.name}</span>}
                            {severalPlaces && <span className="block text-xs text-muted sm:hidden">{location?.name}</span>}
                          </Td>
                          {severalPlaces && <Td className="hidden sm:table-cell">{location?.name ?? '—'}</Td>}
                          <Td>
                            <CoachState session={s} />
                          </Td>
                          <Td>{canceled ? '' : <Capacity booked={s.bookedCount} capacity={s.capacity} waitlist={s.waitlistCount} />}</Td>
                        </tr>
                      );
                    })}
                  </Table>
                )}
              </section>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// Recurring classes -------------------------------------------------------------------

function SeriesList({ locations, refresh }: { locations: Location[]; refresh: number }) {
  const { orgId, can } = useStaff();
  const programs = usePrograms();
  const [editing, setEditing] = useState<ClassSeries>();
  const series = useLoad<ClassSeries[]>(() => api.GET('/v1/orgs/{orgId}/class-series', { params: { path: { orgId } } }), [orgId, refresh]);
  const names = new Map(locations.map((l) => [l.id, l.name]));

  return (
    <Card>
      <ErrorNote>{series.error}</ErrorNote>
      {!series.data && !series.error && <Loading />}
      {series.data?.length === 0 && (
        <EmptyState title="No recurring classes yet">Use “New recurring class” to put a class on the schedule every week.</EmptyState>
      )}
      {series.data && series.data.length > 0 && (
        <Table
          caption="Recurring classes"
          head={
            <>
              <Th>Class</Th>
              <Th>When</Th>
              <Th>Capacity</Th>
              <Th>Runs</Th>
              <Th>Status</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </>
          }
        >
          {series.data.map((s) => (
            <tr key={s.id}>
              <Td>
                <span className="font-medium">{s.name}</span>
                <span className="block text-xs text-muted">
                  {[names.get(s.locationId) ?? '—', coachNames(s.coaches), s.classType?.name, programs.data?.find((p) => p.id === s.programId)?.name].filter(Boolean).join(' · ')}
                </span>
              </Td>
              <Td>
                {[...s.weekdays].sort().map((d) => WEEKDAYS_SHORT[d]).join(', ')}
                <span className="block text-xs text-muted">
                  {formatLocalTime(s.startTime)} · {s.durationMinutes} min
                </span>
              </Td>
              <Td>{s.capacity}</Td>
              <Td>
                From {formatCalendarDate(s.startsOn)}
                <span className="block text-xs text-muted">{s.endsOn ? `Until ${formatCalendarDate(s.endsOn)}` : 'No end date'}</span>
              </Td>
              <Td>{s.active ? <Badge tone="good">Active</Badge> : <Badge>Paused</Badge>}</Td>
              <Td>
                {can('schedule.manage') && (
                  <Button small variant="secondary" onClick={() => setEditing(s)}>
                    Edit
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {editing && (
        <Modal title={`Edit ${editing.name}`} onClose={() => setEditing(undefined)}>
          <SeriesEditForm
            series={editing}
            onCancel={() => setEditing(undefined)}
            onDone={() => {
              setEditing(undefined);
              series.reload();
            }}
          />
        </Modal>
      )}
    </Card>
  );
}

function SeriesEditForm({ series, onCancel, onDone }: { series: ClassSeries; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [active, setActive] = useState(series.active);
  const [endsOn, setEndsOn] = useState(series.endsOn ?? '');
  const pausing = series.active && !active;
  const shortening = endsOn !== '' && (series.endsOn === null || endsOn < series.endsOn);
  return (
    <Form
      submit="Save changes"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const capacity = wholeNumber(form, 'capacity');
        if (capacity === null || Number.isNaN(capacity) || capacity < 1) return 'Capacity must be a whole number of at least 1.';
        if (endsOn && endsOn < series.startsOn) return 'The end date cannot be before the start date.';
        if ((pausing || shortening) && form.get('confirmCancel') !== 'on') return 'Tick the box to confirm that upcoming sessions will be canceled.';
        const type = form.has('classTypeId') ? { classTypeId: text(form, 'classTypeId') ?? null } : {};
        const program = form.has('programId') ? { programId: text(form, 'programId') ?? null } : {};
        const result = await api.PATCH('/v1/orgs/{orgId}/class-series/{seriesId}', {
          params: { path: { orgId, seriesId: series.id } },
          body: { name: text(form, 'name') ?? '', capacity, endsOn: endsOn || null, active, ...chosenCoaches(form), ...type, ...program },
        });
        const message = failure(result, 'Could not save the class');
        if (message) return message;
        onDone();
      }}
    >
      <Field label="Name" name="name" required maxLength={120} defaultValue={series.name} />
      <Field
        label="Capacity"
        name="capacity"
        type="number"
        min={1}
        max={1000}
        required
        defaultValue={series.capacity}
        hint="Name, capacity, coaches and type also change on sessions that have not started. Those with a substitute keep them."
      />
      <CoachFields
        current={series.coaches}
        question={() => ({
          key: series.id,
          ask: () => api.GET('/v1/orgs/{orgId}/class-series/{seriesId}/coach-candidates', { params: { path: { orgId, seriesId: series.id } } }),
        })}
      />
      <ClassTypeSelect current={series.classType} />
      <ProgramSelect defaultValue={series.programId} />
      <Field
        label="End date (optional)"
        type="date"
        min={series.startsOn}
        value={endsOn}
        onChange={(event) => setEndsOn(event.target.value)}
        hint="Leave empty to keep the class running."
      />
      <Checkbox
        checked={active}
        onChange={(event) => setActive(event.target.checked)}
        label="Active"
        hint="Untick to deactivate: the class stops appearing on the schedule."
      />
      {(pausing || shortening) && (
        <div className="space-y-2 rounded-md border border-warning/35 bg-warning-soft p-3 text-warning">
          <p className="text-sm">
            {pausing
              ? 'Deactivating cancels every upcoming session of this class.'
              : 'Ending the class cancels its sessions after the end date.'}{' '}
            Their bookings are canceled and credits returned. Canceled sessions do not come back if you extend or reactivate the class later.
          </p>
          <Checkbox name="confirmCancel" label="Cancel those sessions" />
        </div>
      )}
      <p className="text-xs text-muted">Days, start time and location cannot be changed here; end this class and create a new one instead.</p>
    </Form>
  );
}

/** Who could coach a class that does not exist yet. */
const askCoaches = (orgId: string, body: Body<'/v1/orgs/{orgId}/coach-candidates', 'post'>) => ({
  key: JSON.stringify(body),
  ask: () => api.POST('/v1/orgs/{orgId}/coach-candidates', { params: { path: { orgId } }, body }),
});

function SeriesForm({ locations, onCancel, onDone }: { locations: Location[]; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [locationId, setLocationId] = useState(locations[0]!.id);
  const zone = locations.find((l) => l.id === locationId)?.timezone;
  return (
    <Form
      submit="Create class"
      busy="Creating…"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const weekdays = form.getAll('weekdays').map(Number);
        if (weekdays.length === 0) return 'Choose at least one day of the week.';
        const duration = wholeNumber(form, 'durationMinutes');
        if (duration === null || Number.isNaN(duration) || duration < 5 || duration > 600) return 'Duration must be between 5 and 600 minutes.';
        const capacity = wholeNumber(form, 'capacity');
        if (capacity === null || Number.isNaN(capacity) || capacity < 1) return 'Capacity must be a whole number of at least 1.';
        const startsOn = text(form, 'startsOn');
        const startTime = text(form, 'startTime');
        if (!startsOn || !startTime) return 'Choose a start date and a start time.';
        const endsOn = text(form, 'endsOn');
        if (endsOn && endsOn < startsOn) return 'The end date cannot be before the start date.';
        const description = text(form, 'description');
        const { coachUserId, assistantUserIds } = chosenCoaches(form);
        const classTypeId = text(form, 'classTypeId');
        const programId = text(form, 'programId');
        const result = await api.POST('/v1/orgs/{orgId}/class-series', {
          params: { path: { orgId } },
          body: {
            locationId,
            name: text(form, 'name') ?? '',
            weekdays,
            startTime: startTime.slice(0, 5),
            durationMinutes: duration,
            capacity,
            startsOn,
            ...(endsOn ? { endsOn } : {}),
            ...(description ? { description } : {}),
            ...(coachUserId ? { coachUserId } : {}),
            assistantUserIds,
            ...(classTypeId ? { classTypeId } : {}),
            ...(programId ? { programId } : {}),
          },
        });
        const message = failure(result, 'Could not create the class');
        if (message) return message;
        onDone();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Class name" name="name" required maxLength={120} placeholder="e.g. Morning strength" />
        <LocationSelect locations={locations} value={locationId} onChange={setLocationId} />
      </div>
      <fieldset>
        <legend className="text-sm font-semibold">Days of the week</legend>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <label key={d} className="flex items-center gap-1.5 text-sm coarse:min-h-11">
              <input type="checkbox" name="weekdays" value={d} className="h-4.5 w-4.5 accent-(--oj-brand)" />
              {WEEKDAYS[d]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Start time" name="startTime" type="time" required defaultValue="18:00" />
        <Field label="Duration (minutes)" name="durationMinutes" type="number" min={5} max={600} required defaultValue={60} />
        <Field label="Capacity" name="capacity" type="number" min={1} max={1000} required defaultValue={12} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="First day" name="startsOn" type="date" required defaultValue={todayIn(zone)} />
        <Field label="Last day (optional)" name="endsOn" type="date" hint="Leave empty to run until you end it" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <ClassTypeSelect />
        <ProgramSelect />
      </div>
      <CoachFields
        question={(form) => {
          const weekdays = form.getAll('weekdays').map(Number);
          const [startTime, startsOn, durationMinutes] = [text(form, 'startTime'), text(form, 'startsOn'), Number(form.get('durationMinutes'))];
          if (!weekdays.length || !startTime || !startsOn || !(durationMinutes >= 5 && durationMinutes <= 600)) return null;
          return askCoaches(orgId, {
            locationId,
            classTypeId: text(form, 'classTypeId') ?? null,
            durationMinutes,
            series: { weekdays, startTime: startTime.slice(0, 5), startsOn, endsOn: text(form, 'endsOn') ?? null },
          });
        }}
      />
      <Textarea label="Description (optional)" name="description" rows={2} maxLength={2000} />
      <p className="text-xs text-muted">Sessions for the next four weeks are added to the schedule straight away, and the window is kept filled daily.</p>
    </Form>
  );
}

function SessionForm({ locations, onCancel, onDone }: { locations: Location[]; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [locationId, setLocationId] = useState(locations[0]!.id);
  const zone = locations.find((l) => l.id === locationId)!.timezone;
  const inAnHour = new Date(Date.now() + 3_600_000);
  return (
    <Form
      submit="Create session"
      busy="Creating…"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const date = text(form, 'date');
        const time = text(form, 'time');
        if (!date || !time) return 'Choose a date and a start time.';
        const duration = wholeNumber(form, 'durationMinutes');
        if (duration === null || Number.isNaN(duration) || duration < 5 || duration > 600) return 'Duration must be between 5 and 600 minutes.';
        const capacity = wholeNumber(form, 'capacity');
        if (capacity === null || Number.isNaN(capacity) || capacity < 1) return 'Capacity must be a whole number of at least 1.';
        const { coachUserId, assistantUserIds } = chosenCoaches(form);
        const classTypeId = text(form, 'classTypeId');
        const result = await api.POST('/v1/orgs/{orgId}/class-sessions', {
          params: { path: { orgId } },
          body: {
            locationId,
            name: text(form, 'name') ?? '',
            startsAt: zonedToInstant(date, time.slice(0, 5), zone).toISOString(),
            durationMinutes: duration,
            capacity,
            ...(coachUserId ? { coachUserId } : {}),
            assistantUserIds,
            ...(classTypeId ? { classTypeId } : {}),
          },
        });
        const message = failure(result, 'Could not create the session');
        if (message) return message;
        onDone();
      }}
    >
      <Field label="Session name" name="name" required maxLength={120} placeholder="e.g. Saturday workshop" />
      <LocationSelect locations={locations} value={locationId} onChange={setLocationId} />
      <div key={zone} className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" name="date" type="date" required defaultValue={dayKey(inAnHour, zone)} />
        <Field label="Start time" name="time" type="time" required defaultValue={timeKey(inAnHour, zone)} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Duration (minutes)" name="durationMinutes" type="number" min={5} max={600} required defaultValue={60} />
        <Field label="Capacity" name="capacity" type="number" min={1} max={1000} required defaultValue={12} />
      </div>
      <ClassTypeSelect />
      <CoachFields
        question={(form) => {
          const [date, time, durationMinutes] = [text(form, 'date'), text(form, 'time'), Number(form.get('durationMinutes'))];
          if (!date || !time || !(durationMinutes >= 5 && durationMinutes <= 600)) return null;
          return askCoaches(orgId, {
            locationId,
            classTypeId: text(form, 'classTypeId') ?? null,
            durationMinutes,
            startsAt: zonedToInstant(date, time.slice(0, 5), zone).toISOString(),
          });
        }}
      />
    </Form>
  );
}
