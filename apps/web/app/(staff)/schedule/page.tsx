'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { api, type ClassSeries, type ClassSession, type Location } from '@/lib/api';
import { ClassTypesCard } from '@/components/class-types';
import { coachNames, CoachState, needsAttention } from '@/components/coaches';
import { usePrograms } from '@/components/workouts';
import { addDays, dayKey, formatCalendarDate, formatLocalTime, formatTime, todayIn, weekStart, WEEKDAYS_SHORT, zoneNote } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorNote, LinkButton, Loading, Modal, Notice, PageHeader, Select, Table, Tabs, Td, Th } from '../../ui';
import { SeriesEditForm, SeriesForm, SessionForm } from './forms';

const TABS = [
  { id: 'week', label: 'Week' },
  { id: 'series', label: 'Recurring classes' },
  { id: 'types', label: 'Class types' },
] as const;

export default function SchedulePage() {
  const { orgId, can } = useStaff();
  const manage = can('schedule.manage');
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('week');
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
          <Tabs tabs={TABS} value={tab} onChange={setTab} label="Schedule views" />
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

function WeekView({ locations, refresh }: { locations: Location[]; refresh: number }) {
  const { orgId, timezone } = useStaff();
  const [start, setStart] = useState(() => weekStart(todayIn(timezone)));
  const [locationId, setLocationId] = useState('');
  const [onlyAttention, setOnlyAttention] = useState(false);
  const places = useMemo(() => new Map(locations.map((l) => [l.id, l])), [locations]);
  const today = todayIn(places.get(locationId)?.timezone ?? timezone);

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
  const thisWeek = weekStart(today);

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" small onClick={() => setStart(addDays(start, -7))}>
            ← Previous week
          </Button>
          <Button variant="secondary" small onClick={() => setStart(addDays(start, 7))}>
            Next week →
          </Button>
          {start !== thisWeek && (
            <Button variant="ghost" small onClick={() => setStart(thisWeek)}>
              This week
            </Button>
          )}
        </div>
        {locations.length > 1 && (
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
      <h2 className="mb-3 text-lg font-semibold">
        Week of {formatCalendarDate(start)}
      </h2>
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
        <div className="space-y-5">
          {days.map((day) => {
            const list = shown(day);
            if (list.length === 0) return null;
            return <DayClasses key={day} day={day} sessions={list} isToday={day === today} places={places} />;
          })}
        </div>
      )}
    </Card>
  );
}

function DayClasses({ day, sessions, isToday, places }: { day: string; sessions: ClassSession[]; isToday: boolean; places: Map<string, Location> }) {
  return (
    <section aria-label={formatCalendarDate(day)}>
      <h3 className="mb-1 text-sm font-semibold">
        {formatCalendarDate(day)} {isToday && <Badge tone="info">Today</Badge>}
      </h3>
      <Table
        caption={`Classes on ${formatCalendarDate(day)}`}
        head={
          <>
            <Th className="w-40">Time</Th>
            <Th>Class</Th>
            <Th className="hidden sm:table-cell">Location</Th>
            <Th>Coach</Th>
            <Th>Booked</Th>
            <Th>Waitlist</Th>
          </>
        }
      >
        {sessions.map((s) => {
          const location = places.get(s.locationId);
          const zone = s.timezone;
          return (
            <tr key={s.id} className={s.status === 'canceled' ? 'text-muted' : ''}>
              <Td className="whitespace-nowrap">
                {formatTime(s.startsAt, zone)} – {formatTime(s.endsAt, zone)}
                <span className="text-xs text-muted">{zoneNote(s.startsAt, zone)}</span>
              </Td>
              <Td>
                <Link href={`/schedule/sessions/${s.id}`} className={`font-medium underline ${s.status === 'canceled' ? 'line-through' : 'text-brand-ink'}`}>
                  {s.name}
                </Link>{' '}
                {s.status === 'canceled' && <Badge tone="bad">Canceled</Badge>}
                {!s.seriesId && s.status !== 'canceled' && <Badge>One-off</Badge>}
                {s.classType && <span className="block text-xs text-muted">{s.classType.name}</span>}
                <span className="block text-xs text-muted sm:hidden">{location?.name}</span>
              </Td>
              <Td className="hidden sm:table-cell">{location?.name ?? '—'}</Td>
              <Td>
                <CoachState session={s} />
              </Td>
              <Td>
                {s.bookedCount} / {s.capacity}
              </Td>
              <Td>{s.waitlistCount}</Td>
            </tr>
          );
        })}
      </Table>
    </section>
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
