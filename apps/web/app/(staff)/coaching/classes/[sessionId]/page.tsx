'use client';

import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { CheckInButton } from '@/components/checkin';
import { AskForCoverDialog, coachNames } from '@/components/coaches';
import { api, failure, type MyCoachingClassDetail } from '@/lib/api';
import { dayKey, formatCalendarDate, formatDayTime, formatTimeRange, fullName } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useLocations } from '@/lib/locations';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Capacity, Card, EmptyState, ErrorNote, LinkButton, LoadError, Loading, Notice, PageHeader, RowLink } from '../../../../ui';

const count = (n: number, one: string, many: string) => (n === 0 ? undefined : n === 1 ? `1 ${one}` : `${n} ${many}`);

export default function MyClassPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const { orgId, can } = useStaff();
  const [asking, setAsking] = useState(false);
  const locations = useLocations();
  const load = useLoad<MyCoachingClassDetail>(() => api.GET('/v1/orgs/{orgId}/coaching/classes/{sessionId}', { params: { path: { orgId, sessionId } } }), [orgId, sessionId]);
  const back = (
    <p className="mb-2 text-sm">
      <Link href="/coaching" className="inline-flex items-center gap-1 text-brand-ink underline coarse:min-h-11">
        <ChevronLeft aria-hidden size={16} strokeWidth={1.75} />
        My schedule
      </Link>
    </p>
  );
  if (!load.data && load.error) {
    return (
      <>
        {back}
        <ErrorNote>{load.error}</ErrorNote>
      </>
    );
  }
  if (!load.data || !locations.data) return <Loading />;
  const c = load.data;
  const place = locations.data.find((l) => l.id === c.locationId);
  const zone = c.timezone;
  const canceled = c.status === 'canceled';
  const upcoming = new Date(c.startsAt).getTime() > Date.now();

  return (
    <>
      {back}
      <PageHeader
        title={
          <>
            {c.name} {canceled && <Badge tone="bad">Canceled</Badge>} {c.role === 'assistant' && <Badge>Assisting</Badge>}
          </>
        }
        subtitle={
          <>
            {formatCalendarDate(dayKey(c.startsAt, zone))}, {formatTimeRange(c, zone)}
            <br />
            {place?.name}
            {c.coaches.length > 1 && `, ${coachNames(c.coaches)}`}
          </>
        }
        actions={
          <>
            {can('result.manage') && !canceled && <LinkButton href={`/schedule/sessions/${sessionId}`}>Workout and results</LinkButton>}
            {upcoming && !canceled && !c.cover && (
              <Button variant="secondary" onClick={() => setAsking(true)}>
                Ask for cover
              </Button>
            )}
          </>
        }
      />
      <div className="space-y-6">
        <LoadError error={load.error} onRetry={load.reload} />
        {c.cover && (
          <Notice tone={c.cover.escalated ? 'warning' : 'info'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {c.cover.escalated
                  ? 'Nobody has agreed to cover this class yet, and managers have been told. It is still yours.'
                  : `Your colleagues have been asked to cover this class. It stays yours until someone accepts. Managers are told if nobody has by ${formatDayTime(c.cover.respondBy, zone)}.`}
              </span>
              <ActionButton
                onAction={async () => {
                  const result = await api.POST('/v1/orgs/{orgId}/cover-requests/{coverId}/cancel', { params: { path: { orgId, coverId: c.cover!.id } } });
                  const message = failure(result, 'Could not stop the search');
                  if (message) return message;
                  load.reload();
                }}
              >
                I can make it after all
              </ActionButton>
            </div>
          </Notice>
        )}
        <Roster session={c} onChanged={load.reload} />
      </div>
      {asking && (
        <AskForCoverDialog
          session={c}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            load.reload();
          }}
        />
      )}
    </>
  );
}

/** Who is booked and who is here, with what a coach should know about them before the class starts. */
function Roster({ session: c, onChanged }: { session: MyCoachingClassDetail; onChanged: () => void }) {
  const { can } = useStaff();
  const canceled = c.status === 'canceled';
  const booked = c.roster.filter((r) => r.status === 'booked');
  const waiting = c.roster.filter((r) => r.status === 'waitlisted');
  const here = booked.filter((r) => r.checkedIn).length;
  const summary = [
    count(booked.filter((r) => r.isNew).length, 'person is new', 'people are new'),
    count(booked.filter((r) => r.unsigned.length > 0).length, 'person has something to sign', 'people have something to sign'),
  ].filter(Boolean);
  return (
    <Card
      title={canceled ? 'Roster' : `${here} of ${booked.length} here`}
      actions={
        !canceled && (
          <span className="self-center text-sm">
            <Capacity booked={booked.length} capacity={c.capacity} waitlist={waiting.length} />
          </span>
        )
      }
    >
      {summary.length > 0 && <p className="mb-3 text-sm">{summary.join(', ')}.</p>}
      {booked.length === 0 && <EmptyState title={canceled ? 'This class was canceled' : 'Nobody is booked yet'}>{canceled ? 'Its bookings were canceled.' : 'People appear here as they book.'}</EmptyState>}
      <ul aria-label="Roster" className="divide-y divide-border">
        {booked.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="font-medium break-words">
                {can('people.read') ? (
                  <RowLink href={`/people/${r.personId}`} className="underline decoration-border-strong hover:decoration-current">
                    {fullName(r.person)}
                  </RowLink>
                ) : (
                  fullName(r.person)
                )}{' '}
                {r.isNew && <Badge tone="info">New here</Badge>}
              </p>
              {r.unsigned.length > 0 && <p className="text-sm text-danger">Not signed: {r.unsigned.join(', ')}</p>}
            </div>
            {r.checkedIn ? (
              <Badge tone="good">Here</Badge>
            ) : (
              can('attendance.manage') && !canceled && <CheckInButton target={{ personId: r.personId, sessionId: c.id }} name={fullName(r.person)} onDone={onChanged} small={false} />
            )}
          </li>
        ))}
      </ul>
      {waiting.length > 0 && (
        <section aria-label="Waitlist" className="mt-4 border-t border-border pt-4 text-sm">
          <h3 className="font-semibold">Waitlist</h3>
          <ol className="mt-1 list-decimal pl-5">
            {waiting.map((r) => (
              <li key={r.id}>{fullName(r.person)}</li>
            ))}
          </ol>
        </section>
      )}
    </Card>
  );
}
