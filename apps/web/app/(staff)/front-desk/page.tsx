'use client';

import { Camera, CameraOff } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckInButton, problemWords } from '@/components/checkin';
import { CameraReader, useKeyboardReader } from '@/components/readers';
import { LocationSelect, useDeskLocation } from '@/components/schedule';
import { Marker, phaseOf } from '@/components/today';
import { api, failure, type Checkin, type CheckinOption, type ClassSession, type Location, type Person } from '@/lib/api';
import { dayKey, formatTime, fullName, todayIn } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Avatar, Badge, Button, Capacity, Card, EmptyState, ErrorNote, Field, LinkButton, LoadError, Loading, Notice, PageHeader, RowLink } from '../../ui';

type Found = Pick<Person, 'id' | 'firstName' | 'lastName'>;

/** A scanner types every character within a few milliseconds of the last; nobody keeps that up by hand. */
const SCANNER_GAP_MS = 80;
const SCANNER_MIN_LENGTH = 6;

export default function FrontDeskPage() {
  const { orgId, can } = useStaff();
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const [location, chooseLocation] = useDeskLocation(locations.data);
  const [person, setPerson] = useState<Found>();
  const [q, setQ] = useState('');
  const [camera, setCamera] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string>();
  /** Raised when a booking or check-in may have changed the counts of today's classes. */
  const [changes, setChanges] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  /** When each character of the field's text was typed, to tell a scanner from a person. */
  const typedAt = useRef<number[]>([]);
  const searches = can('people.read');

  async function scan(value: string) {
    setScanning(true);
    setError(undefined);
    setPerson(undefined);
    try {
      const result = await api.POST('/v1/orgs/{orgId}/checkins/scan', { params: { path: { orgId } }, body: { value } });
      setError(failure(result, 'Could not read this code'));
      setPerson(result.data);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    }
    setScanning(false);
  }
  useKeyboardReader((value) => void scan(value), !scanning);

  // The desk opens ready to type. Not on a touch screen, where the keyboard would cover half of it.
  const ready = !!location && searches;
  useEffect(() => {
    if (ready && window.matchMedia('(pointer: fine)').matches) field.current?.focus();
  }, [ready]);

  const pick = (found: Found) => {
    setQ('');
    typedAt.current = [];
    setError(undefined);
    setPerson(found);
  };

  /** How many characters at the end of the field came from a scanner: it reads into the field when that has the focus. */
  function scannedLength(): number {
    const times = typedAt.current;
    let run = times.length > 0 ? 1 : 0;
    while (run < times.length && times[times.length - run]! - times[times.length - run - 1]! < SCANNER_GAP_MS) run += 1;
    return run >= SCANNER_MIN_LENGTH ? run : 0;
  }

  if (!locations.data) return locations.error ? <LoadError error={locations.error} onRetry={locations.reload} /> : <Loading />;
  if (!location) {
    return (
      <EmptyState title="Add a location first" action={<LinkButton href="/settings">Open settings</LinkButton>}>
        People check in at a location.
      </EmptyState>
    );
  }

  return (
    <>
      <PageHeader title="Front desk" subtitle="Check people in by code, card or name." />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          {locations.data.length > 1 && (
            <div className="sm:max-w-xs">
              <LocationSelect locations={locations.data} value={location.id} onChange={chooseLocation} />
            </div>
          )}
          <div>
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const code = scannedLength();
                if (!code || scanning) return;
                const value = q.slice(-code);
                setQ(q.slice(0, -code));
                typedAt.current = [];
                void scan(value);
              }}
            >
              {searches && (
                <div className="min-w-0 flex-1">
                  <Field
                    ref={field}
                    label="Find a person"
                    type="search"
                    placeholder="Type a name or email"
                    value={q}
                    maxLength={100}
                    autoComplete="off"
                    enterKeyHint="search"
                    onKeyDown={(event) => {
                      if (event.ctrlKey || event.metaKey || event.altKey || event.key === 'Enter') return;
                      if (event.key.length === 1) typedAt.current.push(event.timeStamp);
                      else typedAt.current = [];
                    }}
                    onChange={(event) => {
                      setQ(event.target.value);
                      setError(undefined);
                    }}
                  />
                </div>
              )}
              <Button variant="secondary" aria-pressed={camera} onClick={() => setCamera((on) => !on)}>
                {camera ? <CameraOff aria-hidden size={18} strokeWidth={1.75} /> : <Camera aria-hidden size={18} strokeWidth={1.75} />}
                <span className={searches ? 'sr-only sm:not-sr-only' : ''}>{camera ? 'Turn camera off' : 'Scan with the camera'}</span>
              </Button>
            </form>
            <p className="mt-1.5 text-xs text-muted">A scanner connected to this computer works at any time on this page.</p>
          </div>
          {camera && (
            <div className="max-w-sm">
              <CameraReader facing="environment" active={!scanning} onRead={(value) => void scan(value)} frame="aspect-video rounded-xl bg-sunken" />
            </div>
          )}
          <SearchResults q={q} onPick={pick} />
          {scanning && <Loading label="Looking up…" />}
          <ErrorNote>{error}</ErrorNote>
          {person && (
            <div className="oj-rise">
              <PersonCheckin
                key={`${person.id}:${location.id}`}
                person={person}
                location={location}
                onChanged={() => setChanges((n) => n + 1)}
                onClose={() => {
                  setPerson(undefined);
                  if (window.matchMedia('(pointer: fine)').matches) field.current?.focus();
                }}
              />
            </div>
          )}
        </div>
        <TodayHere location={location} single={locations.data.length === 1} changes={changes} />
      </div>
    </>
  );
}

const personStatus: Partial<Record<Person['status'], { label: string; tone: 'info' | 'neutral' }>> = {
  lead: { label: 'Lead', tone: 'info' },
  inactive: { label: 'Inactive', tone: 'neutral' },
};

function SearchResults({ q, onPick }: { q: string; onPick: (person: Found) => void }) {
  const { orgId } = useStaff();
  const search = useDebounced(q.trim());
  const enabled = search.length >= 2 && q.trim().length >= 2;
  const people = useLoad<Person[]>(enabled ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q: search, limit: 8 } } }) : null, [
    orgId,
    search,
  ]);
  if (!enabled) return null;
  if (people.error) return <ErrorNote>{people.error}</ErrorNote>;
  if (people.data?.length === 0) return <p className="text-sm text-muted">Nobody matches “{search}”.</p>;
  return (
    <ul aria-label="Search results" className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
      {(people.data ?? []).map((p) => {
        const status = personStatus[p.status];
        return (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p)} className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors hover:bg-sunken/60 focus-visible:-outline-offset-2">
              <Avatar name={fullName(p)} />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold break-words">{fullName(p)}</span>
                <span className="block truncate text-muted">{p.email ?? 'No email'}</span>
              </span>
              {status && <Badge tone={status.tone}>{status.label}</Badge>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** What is on today where this desk stands, with how full each class is: whom to expect, and where the roster is. */
function TodayHere({ location, single, changes }: { location: Location; single: boolean; changes: number }) {
  const { orgId } = useStaff();
  // A day and a half either side of now covers "today" in every time zone.
  const range = useMemo(() => {
    const now = Date.now();
    return { from: new Date(now - 36 * 3_600_000).toISOString(), to: new Date(now + 36 * 3_600_000).toISOString() };
  }, []);
  const sessions = useLoad<ClassSession[]>(
    () => api.GET('/v1/orgs/{orgId}/class-sessions', { params: { path: { orgId }, query: { ...range, locationId: location.id } } }),
    [orgId, range, location.id, changes],
  );
  const today = (sessions.data ?? []).filter((s) => s.status !== 'canceled' && dayKey(s.startsAt, s.timezone) === todayIn(s.timezone));
  const now = Date.now();
  const next = today.find((s) => phaseOf(s, now) === 'ahead');
  return (
    <Card title={`Today at ${location.name}`}>
      <LoadError error={sessions.error} onRetry={sessions.reload} />
      {!sessions.data && !sessions.error && <Loading />}
      {sessions.data && today.length === 0 && <p className="text-sm text-muted">No classes here today. Open gym visits can still be checked in.</p>}
      {today.length > 0 && (
        <ul aria-label="Classes today" className="-my-3 divide-y divide-border text-sm">
          {today.map((s) => {
            const phase = phaseOf(s, now);
            return (
              <li key={s.id} className={`flex gap-3 py-3 ${phase === 'over' ? 'text-muted' : ''}`}>
                <span className={`tabular-nums w-18 shrink-0 ${phase === 'over' ? '' : 'font-semibold'}`}>{formatTime(s.startsAt, s.timezone)}</span>
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <RowLink href={`/schedule/sessions/${s.id}`} className={`font-medium underline ${phase === 'over' ? '' : 'text-brand-ink'}`}>
                      {s.name}
                    </RowLink>
                    {phase === 'now' ? <Marker>Now</Marker> : s === next && <Marker quiet>Next</Marker>}
                  </span>
                  <span className="block">
                    <Capacity booked={s.bookedCount} capacity={s.capacity} waitlist={s.waitlistCount} />
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {single && <p className={`text-xs text-muted ${today.length > 0 ? 'mt-6 border-t border-border pt-3' : 'mt-3'}`}>Times are in {location.timezone.replaceAll('_', ' ')}.</p>}
    </Card>
  );
}

function PersonCheckin({ person, location, onClose, onChanged }: { person: Found; location: Location; onClose: () => void; onChanged: () => void }) {
  const { orgId, can } = useStaff();
  const path = { orgId, personId: person.id };
  const options = useLoad<CheckinOption[]>(
    () => api.GET('/v1/orgs/{orgId}/people/{personId}/checkin-options', { params: { path, query: { locationId: location.id } } }),
    [orgId, person.id, location.id],
  );
  const [done, setDone] = useState<{ what: string; checkin: Checkin; repeated: boolean }>();
  const report = (what: string) => (result: { checkin: Checkin; repeated: boolean }) => {
    setDone({ what, ...result });
    options.reload();
    onChanged();
  };

  return (
    <Card
      title={fullName(person)}
      actions={
        <>
          {can('people.read') && (
            <LinkButton small href={`/people/${person.id}`}>
              Open profile
            </LinkButton>
          )}
          <Button small variant="secondary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {done && (
          <Notice tone={done.checkin.problems.length > 0 ? 'warning' : 'success'}>
            <span role="status">
              {person.firstName} {done.repeated ? 'was already' : 'is'} checked in to {done.what}.
              {done.checkin.problems.length > 0 && ` Worth a word: ${done.checkin.problems.map((p) => problemWords[p].toLowerCase()).join(', ')}.`}
            </span>
          </Notice>
        )}
        <LoadError error={options.error} onRetry={options.reload} />
        {!options.data && !options.error && <Loading />}
        {options.data && (
          <ul aria-label="Check in to" className="divide-y divide-border">
            {options.data.map((o) => (
              <li key={o.sessionId ?? o.appointmentId} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <span>
                  {o.sessionId ? (
                    <Link href={`/schedule/sessions/${o.sessionId}`} className="font-medium text-brand-ink underline">
                      {o.name}
                    </Link>
                  ) : (
                    <span className="font-medium">{o.name}</span>
                  )}{' '}
                  {o.booked ? <Badge tone="good">Booked</Badge> : <Badge>Not booked</Badge>}
                  <span className="block text-muted">{formatTime(o.startsAt, location.timezone)}</span>
                </span>
                {o.checkedIn ? (
                  <Badge tone="good">Checked in</Badge>
                ) : (
                  <span className="flex flex-wrap gap-2">
                    {!o.booked && (
                      <ActionButton
                        busy="Booking…"
                        onAction={async () => {
                          const result = await api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/reservations', {
                            params: { path: { orgId, sessionId: o.sessionId! } },
                            body: { personId: person.id, override: false },
                          });
                          const message = failure(result, 'Could not book');
                          if (message) return message;
                          options.reload();
                          onChanged();
                        }}
                      >
                        Book
                      </ActionButton>
                    )}
                    <CheckInButton target={{ personId: person.id, ...(o.appointmentId ? { appointmentId: o.appointmentId } : { sessionId: o.sessionId! }) }} name={person.firstName} onDone={report(o.name)} />
                  </span>
                )}
              </li>
            ))}
            <li className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
              <span>
                <span className="font-medium">Open gym</span>
                <span className="block text-muted">A visit without a class or coach</span>
              </span>
              <CheckInButton target={{ personId: person.id, locationId: location.id }} name={person.firstName} onDone={report('open gym')} />
            </li>
          </ul>
        )}
        {options.data?.length === 0 && <p className="text-xs text-muted">No class or appointment at {location.name} is open for check-in now.</p>}
      </div>
    </Card>
  );
}
