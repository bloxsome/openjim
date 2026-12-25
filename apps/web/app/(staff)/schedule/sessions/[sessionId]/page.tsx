'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, failure, type ClassSession, type Location, type Person, type RosterEntry, type Workout } from '@/lib/api';
import { CheckInButton } from '@/components/checkin';
import { AskForCoverDialog, AssignCoachesDialog, CoachState } from '@/components/coaches';
import { PartView } from '@/components/training';
import { ResultGrid, useTrainingSettings, WorkoutStatus } from '@/components/workouts';
import { formatCalendarDate, dayKey, formatTime, fullName, todayIn, zoneNote } from '@/lib/format';
import { useDebounced, useLoad, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, Details, EmptyState, ErrorNote, Field, LinkButton, LoadError, Loading, Notice, PageHeader, Table, Td, Th } from '../../../../ui';

/** Choosing the coaches, or asking colleagues to cover for one of them. */
type Dialog = 'assign' | { userId: string; name: string };

export default function SessionPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const { orgId, can } = useStaff();
  const path = { orgId, sessionId };
  const seesRoster = can('attendance.manage') || can('people.read');
  const [dialog, setDialog] = useState<Dialog>();
  const [note, setNote] = useState<string>();

  const session = useLoad<ClassSession>(() => api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}', { params: { path } }), [orgId, sessionId]);
  const roster = useLoad<RosterEntry[]>(seesRoster ? () => api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/roster', { params: { path } }) : null, [orgId, sessionId, seesRoster]);
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);

  const reload = () => {
    session.reload();
    roster.reload();
  };

  if (!session.data && session.error) {
    return (
      <>
        <PageHeader title="Class" actions={<LinkButton href="/schedule">Back to schedule</LinkButton>} />
        <ErrorNote>{session.error}</ErrorNote>
      </>
    );
  }
  if (!session.data || !locations.data) return <Loading />;
  const s = session.data;
  const location = locations.data.find((l) => l.id === s.locationId);
  const zone = s.timezone;
  const canceled = s.status === 'canceled';
  const attendance = can('attendance.manage');
  const entries = roster.data ?? [];

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/schedule" className="text-brand-ink underline">
          ← Schedule
        </Link>
      </p>
      <PageHeader
        title={
          <>
            {s.name} {canceled && <Badge tone="bad">Canceled</Badge>}
          </>
        }
        subtitle={`${formatCalendarDate(dayKey(s.startsAt, zone))}, ${formatTime(s.startsAt, zone)} – ${formatTime(s.endsAt, zone)}${zoneNote(s.startsAt, zone)}`}
        actions={
          can('schedule.manage') &&
          !canceled && (
            <ActionButton
              small={false}
              variant="danger"
              busy="Canceling…"
              confirm={{
                title: 'Cancel this class?',
                body: `“${s.name}” will be canceled. All ${s.bookedCount} booking(s) and ${s.waitlistCount} waitlist place(s) are canceled and their credits returned. This cannot be undone.`,
                action: 'Cancel class',
              }}
              onAction={async () => {
                const result = await api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/cancel', { params: { path } });
                const message = failure(result, 'Could not cancel the class');
                if (message) return message;
                reload();
              }}
            >
              Cancel class
            </ActionButton>
          )
        }
      />

      <div className="space-y-6">
        <LoadError error={session.error} onRetry={session.reload} />
        <Summary session={s} location={location} note={note} onDialog={setDialog} onChanged={session.reload} />
        {dialog === 'assign' && (
          <AssignCoachesDialog
            session={s}
            onClose={() => setDialog(undefined)}
            onDone={(done) => {
              setDialog(undefined);
              setNote(done);
              session.reload();
            }}
          />
        )}
        {dialog && dialog !== 'assign' && (
          <AskForCoverDialog
            session={s}
            coach={dialog}
            onClose={() => setDialog(undefined)}
            onDone={() => {
              setDialog(undefined);
              setNote(`Colleagues have been asked to cover for ${dialog.name}.`);
              session.reload();
            }}
          />
        )}

        <Roster session={s} roster={roster} onChanged={reload} />

        {!canceled && <ClassWorkout sessionId={sessionId} date={dayKey(s.startsAt, zone)} timezone={zone} roster={entries.filter((e) => e.status === 'booked')} />}

        {attendance && !canceled && can('people.read') && <AddToClass sessionId={sessionId} roster={entries} onBooked={reload} />}
      </div>
    </>
  );
}

function Summary({
  session: s,
  location,
  note,
  onDialog,
  onChanged,
}: {
  session: ClassSession;
  location: Location | undefined;
  note: string | undefined;
  onDialog: (dialog: Dialog) => void;
  onChanged: () => void;
}) {
  const { orgId, can } = useStaff();
  const canceled = s.status === 'canceled';
  return (
    <Card>
      <Details
        items={[
          ['Location', location ? `${location.name} (${location.timezone})` : '—'],
          ['Coach', <CoachState key="coach" session={s} />],
          ['Booked', `${s.bookedCount} of ${s.capacity}`],
          ['Waitlist', String(s.waitlistCount)],
          ['Class type', s.classType?.name ?? 'None'],
          ['Repeats', s.seriesId ? (s.ownCoaches ? 'Part of a recurring class, with its own coaches' : 'Part of a recurring class') : 'One-off session'],
        ]}
      />
      {can('schedule.manage') && !canceled && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button small variant="secondary" onClick={() => onDialog('assign')}>
            {s.coachUserId ? 'Change coaches' : 'Choose a coach'}
          </Button>
          {!s.cover &&
            new Date(s.startsAt).getTime() > Date.now() &&
            s.coaches.map((c) => (
              <Button key={c.userId} small variant="secondary" onClick={() => onDialog({ userId: c.userId, name: c.name })}>
                Find cover for {c.name}
              </Button>
            ))}
          {s.cover && (
            <ActionButton
              onAction={async () => {
                const result = await api.POST('/v1/orgs/{orgId}/cover-requests/{coverId}/cancel', { params: { path: { orgId, coverId: s.cover!.id } } });
                const message = failure(result, 'Could not stop the search');
                if (message) return message;
                onChanged();
              }}
            >
              Stop looking for cover
            </ActionButton>
          )}
        </div>
      )}
      {note && (
        <div className="mt-3">
          <Notice tone="success">{note}</Notice>
        </div>
      )}
    </Card>
  );
}

function Roster({ session: s, roster, onChanged }: { session: ClassSession; roster: Loaded<RosterEntry[]>; onChanged: () => void }) {
  const { orgId, can } = useStaff();
  const seesRoster = can('attendance.manage') || can('people.read');
  const attendance = can('attendance.manage');
  const canceled = s.status === 'canceled';
  const entries = roster.data ?? [];
  return (
    <Card title="Roster">
      <ErrorNote>{roster.error}</ErrorNote>
      {!seesRoster && <p className="text-sm text-muted">Your role does not show you who is booked.</p>}
      {seesRoster && !roster.data && !roster.error && <Loading />}
      {roster.data && entries.length === 0 && (
        <EmptyState title={canceled ? 'This class was canceled' : 'Nobody is booked yet'}>
          {canceled ? 'Its bookings were canceled and credits returned.' : attendance ? 'Add someone below, or members can book themselves.' : 'Members can book themselves.'}
        </EmptyState>
      )}
      {entries.length > 0 && (
        <Table
          caption="Roster"
          head={
            <>
              <Th>Name</Th>
              <Th>Place</Th>
              <Th>Attendance</Th>
              <Th>Actions</Th>
            </>
          }
        >
          {entries.map((entry) => (
            <tr key={entry.id}>
              <Td>
                {can('people.read') ? (
                  <Link href={`/people/${entry.person.id}`} className="font-medium text-brand-ink underline">
                    {fullName(entry.person)}
                  </Link>
                ) : (
                  <span className="font-medium">{fullName(entry.person)}</span>
                )}{' '}
                {entry.trial && <Badge tone="info">Free trial</Badge>}
              </Td>
              <Td>{entry.status === 'booked' ? <Badge tone="good">Booked</Badge> : <Badge tone="warn">Waitlist #{entry.waitlistPosition}</Badge>}</Td>
              <Td>{entry.checkedIn ? <Badge tone="good">Checked in</Badge> : <span className="text-muted">Not checked in</span>}</Td>
              <Td>
                {attendance && !canceled && (
                  <span className="flex flex-wrap gap-2">
                    {!entry.checkedIn && <CheckInButton target={{ personId: entry.person.id, sessionId: s.id }} name={fullName(entry.person)} onDone={onChanged} />}
                    <ActionButton
                      variant="danger"
                      confirm={{
                        title: 'Cancel this reservation?',
                        body: `${fullName(entry.person)} loses their ${entry.status === 'booked' ? 'spot' : 'waitlist place'}. A held credit is returned and the first eligible person on the waitlist gets the spot.`,
                        action: 'Cancel reservation',
                      }}
                      onAction={async () => {
                        const result = await api.DELETE('/v1/orgs/{orgId}/reservations/{reservationId}', {
                          params: { path: { orgId, reservationId: entry.id } },
                        });
                        const message = failure(result, 'Could not cancel the reservation');
                        if (message) return message;
                        onChanged();
                      }}
                    >
                      Cancel reservation
                    </ActionButton>
                  </span>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

/** Shown for classes that follow a program with a workout that day. */
function ClassWorkout({ sessionId, date, timezone, roster }: { sessionId: string; date: string; timezone: string | undefined; roster: RosterEntry[] }) {
  const { orgId, can } = useStaff();
  const settings = useTrainingSettings();
  const found = useLoad<{ workout: Workout | null }>(
    () => api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/workout', { params: { path: { orgId, sessionId } } }),
    [orgId, sessionId],
  );
  const workout = found.data?.workout;
  if (found.error) return <ErrorNote>{found.error}</ErrorNote>;
  if (!workout) return null;
  return (
    <>
      <Card
        title={`Workout: ${workout.title}`}
        actions={
          <>
            <WorkoutStatus workout={workout} timezone={timezone} />
            <LinkButton small href={`/workouts/${workout.id}`}>
              Open
            </LinkButton>
          </>
        }
      >
        {workout.coachNotes && (
          <Notice tone="warning">
            <span className="font-semibold">Coach notes: </span>
            <span className="break-words whitespace-pre-wrap">{workout.coachNotes}</span>
          </Notice>
        )}
        <div className="mt-4 divide-y divide-border">
          {workout.parts.map((part) => (
            <PartView key={part.id} part={part} />
          ))}
        </div>
      </Card>
      {can('result.manage') && workout.visible && date <= todayIn(timezone) && settings.data && (
        <Card title="Results">
          <ResultGrid workout={workout} roster={roster.map((e) => e.person)} sessionId={sessionId} loadUnit={settings.data.loadUnit} />
        </Card>
      )}
    </>
  );
}

function AddToClass({ sessionId, roster, onBooked }: { sessionId: string; roster: RosterEntry[]; onBooked: () => void }) {
  const { orgId } = useStaff();
  const [q, setQ] = useState('');
  const [override, setOverride] = useState(false);
  const search = useDebounced(q.trim());
  const people = useLoad<Person[]>(
    search.length >= 2 ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q: search, limit: 8 } } }) : null,
    [orgId, search],
  );
  const onRoster = new Set(roster.map((r) => r.person.id));
  const results = search.length >= 2 ? (people.data ?? []) : [];

  return (
    <Card title="Add a person to this class">
      <div className="space-y-4">
        <div className="max-w-md">
          <Field
            label="Find a person"
            type="search"
            placeholder="Type a name or email"
            value={q}
            maxLength={100}
            onChange={(event) => setQ(event.target.value)}
            hint="Type at least two letters"
          />
        </div>
        <Checkbox
          checked={override}
          onChange={(event) => setOverride(event.target.checked)}
          label="Override the booking rules"
          hint="Books them even without an eligible membership, a signed waiver or a free spot, and after the class has started. No credit is taken. Leave unticked for a normal booking."
        />
        <ErrorNote>{search.length >= 2 ? people.error : undefined}</ErrorNote>
        {search.length >= 2 && people.data && results.length === 0 && (
          <p className="text-sm text-muted">Nobody matches “{search}”. Add them on the People page first.</p>
        )}
        {results.length > 0 && (
          <ul aria-label="Search results" className="divide-y divide-border rounded-md border border-border">
            {results.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{fullName(p)}</span>
                  <span className="block truncate text-xs text-muted">{p.email ?? 'No email'}</span>
                </span>
                {onRoster.has(p.id) ? (
                  <Badge>On the roster</Badge>
                ) : (
                  <ActionButton
                    variant="primary"
                    busy="Booking…"
                    onAction={async () => {
                      const result = await api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/reservations', {
                        params: { path: { orgId, sessionId } },
                        body: { personId: p.id, override },
                      });
                      const message = failure(result, 'Could not book');
                      if (message) return message;
                      onBooked();
                    }}
                  >
                    {override ? 'Book with override' : 'Book'}
                  </ActionButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
