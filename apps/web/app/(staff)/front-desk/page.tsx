'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CheckInButton, problemWords } from '@/components/checkin';
import { CameraReader, useKeyboardReader } from '@/components/readers';
import { LocationSelect, useDeskLocation } from '@/components/schedule';
import { api, failure, type Checkin, type CheckinOption, type Location, type Person } from '@/lib/api';
import { formatTime, fullName } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, EmptyState, ErrorNote, Field, LinkButton, LoadError, Loading, Notice, PageHeader } from '../../ui';

type Found = Pick<Person, 'id' | 'firstName' | 'lastName'>;

export default function FrontDeskPage() {
  const { orgId, can } = useStaff();
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const [location, chooseLocation] = useDeskLocation(locations.data);
  const [person, setPerson] = useState<Found>();
  const [q, setQ] = useState('');
  const [camera, setCamera] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string>();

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
      <div className="space-y-6">
        <Card>
          <div className="grid gap-4 sm:grid-cols-2">
            <LocationSelect
              locations={locations.data}
              value={location.id}
              onChange={chooseLocation}
            />
            {can('people.read') && (
              <Field label="Find a person" type="search" placeholder="Type a name or email" value={q} maxLength={100} autoComplete="off" onChange={(event) => setQ(event.target.value)} />
            )}
          </div>
          <SearchResults
            q={q}
            onPick={(p) => {
              setQ('');
              setError(undefined);
              setPerson(p);
            }}
          />
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted">
            <Button small variant="secondary" onClick={() => setCamera((on) => !on)}>
              {camera ? 'Turn camera off' : 'Scan with the camera'}
            </Button>
            <span>A scanner connected to this computer works at any time on this page.</span>
          </div>
          {camera && (
            <div className="mt-4 max-w-sm">
              <CameraReader facing="environment" active={!scanning} onRead={(value) => void scan(value)} frame="aspect-video rounded-lg bg-slate-900" />
            </div>
          )}
        </Card>
        {scanning && <Loading label="Looking up…" />}
        <ErrorNote>{error}</ErrorNote>
        {person && <PersonCheckin key={`${person.id}:${location.id}`} person={person} location={location} onClose={() => setPerson(undefined)} />}
      </div>
    </>
  );
}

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
  if (people.data?.length === 0) return <p className="mt-3 text-sm text-muted">Nobody matches “{search}”.</p>;
  return (
    <ul aria-label="Search results" className="mt-3 divide-y divide-border rounded-md border border-border">
      {(people.data ?? []).map((p) => (
        <li key={p.id}>
          <button type="button" onClick={() => onPick(p)} className="flex w-full flex-wrap justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-background">
            <span className="font-medium">{fullName(p)}</span>
            <span className="text-muted">{p.email ?? 'No email'}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function PersonCheckin({ person, location, onClose }: { person: Found; location: Location; onClose: () => void }) {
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
                    <Link href={`/schedule/sessions/${o.sessionId}`} className="font-medium text-brand underline">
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
