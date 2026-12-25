'use client';

import { REPORT_PERIODS, REPORTS, type ReportPeriod } from '@openjim/contracts/reports';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { api, type ClassSession, type Invoice, type LeadSummary, type Location, type Person, type ReportOverview, type TimeOff } from '@/lib/api';
import { CoachState, needsAttention } from '@/components/coaches';
import { Definitions, FigureTile, PeriodNote } from '@/components/reports';
import { dayKey, formatDate, formatDateRange, formatDayTime, formatTime, fullName, todayIn, zoneNote } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Card, EmptyState, ErrorNote, LinkButton, LoadError, Loading, Notice, PageHeader, Select, Table, Td, Th } from '../ui';

const PEOPLE_PAGE = 200;
const INVOICE_PAGE = 500;

export default function DashboardPage() {
  const { org, orgId, me, can, timezone } = useStaff();
  const path = { orgId };

  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path } }), [orgId]);

  // A day and a half either side of now covers "today" in every time zone.
  const range = useMemo(() => {
    const now = Date.now();
    return { from: new Date(now - 36 * 3_600_000).toISOString(), to: new Date(now + 36 * 3_600_000).toISOString() };
  }, []);
  const sessions = useLoad<ClassSession[]>(() => api.GET('/v1/orgs/{orgId}/class-sessions', { params: { path, query: range } }), [orgId, range]);

  const showBilling = can('billing.read');
  const openInvoices = useLoad<Invoice[]>(
    showBilling ? () => api.GET('/v1/orgs/{orgId}/invoices', { params: { path, query: { status: 'open', limit: INVOICE_PAGE } } }) : null,
    [orgId, showBilling],
  );

  const showPeople = can('people.read');
  const people = useLoad<Person[]>(
    showPeople ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path, query: { limit: PEOPLE_PAGE } } }) : null,
    [orgId, showPeople],
  );

  const leads = useLoad<LeadSummary>(
    showPeople ? () => api.GET('/v1/orgs/{orgId}/leads/summary', { params: { path } }) : null,
    [orgId, showPeople],
  );

  const places = useMemo(() => new Map((locations.data ?? []).map((l) => [l.id, l])), [locations.data]);
  const today = (sessions.data ?? []).filter((s) => dayKey(s.startsAt, s.timezone) === todayIn(s.timezone));

  const recent = useMemo(
    () => [...(people.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5),
    [people.data],
  );

  const open = openInvoices.data ?? [];
  const failed = open.filter((i) => i.attemptCount > 0);
  const count = (n: number) => (open.length >= INVOICE_PAGE ? `${n}+` : String(n));

  return (
    <>
      <PageHeader title={org.name} subtitle={`Signed in as ${me.user.name}`} />
      <div className="space-y-6">
        {locations.data?.length === 0 && (
          <EmptyState title="Add your first location" action={<LinkButton href="/settings" variant="primary">Open settings</LinkButton>}>
            Classes happen at a location, and each location has its own time zone. Add one in Settings to start building the schedule.
          </EmptyState>
        )}

        {Object.values(REPORTS).some((r) => can(r.permission)) && <MainFigures orgId={orgId} />}
        {can('schedule.manage') && <CoachGaps places={places} />}
        {can('coach.manage') && <PendingTimeOff />}
        {showPeople && leads.data && (leads.data.stages.new > 0 || leads.data.due > 0) && (
          <Card title="Leads" actions={<LinkButton href="/leads" small>All leads</LinkButton>}>
            <ul className="grid grid-cols-2 gap-4">
              <li>
                <Link href="/leads?show=new" className="block text-sm text-brand-ink underline">
                  New leads
                </Link>
                <span className="text-3xl font-semibold">{leads.data.stages.new}</span>
              </li>
              <li>
                <Link href="/leads?show=due" className="block text-sm text-brand-ink underline">
                  Follow-ups due
                </Link>
                <span className={`text-3xl font-semibold ${leads.data.due > 0 ? 'text-danger' : ''}`}>{leads.data.due}</span>
              </li>
            </ul>
          </Card>
        )}

        <Card title="Today’s classes" actions={<LinkButton href="/schedule" small>Open schedule</LinkButton>}>
          <ErrorNote>{sessions.error ?? locations.error}</ErrorNote>
          {!sessions.data && !sessions.error && <Loading />}
          {sessions.data && today.length === 0 && (
            <p className="text-sm text-muted">No classes are scheduled for today. Add classes from the Schedule page.</p>
          )}
          {today.length > 0 && (
            <Table
              caption="Classes today"
              head={
                <>
                  <Th>Time</Th>
                  <Th>Class</Th>
                  <Th>Location</Th>
                  <Th>Coach</Th>
                  <Th>Booked</Th>
                  <Th>Waitlist</Th>
                </>
              }
            >
              {today.map((s) => {
                const location = places.get(s.locationId);
                return (
                  <tr key={s.id}>
                    <Td className="whitespace-nowrap">
                      {formatTime(s.startsAt, s.timezone)}
                      <span className="text-xs text-muted">{zoneNote(s.startsAt, s.timezone)}</span>
                    </Td>
                    <Td>
                      <Link href={`/schedule/sessions/${s.id}`} className="font-medium text-brand-ink underline">
                        {s.name}
                      </Link>{' '}
                      {s.status === 'canceled' && <Badge tone="bad">Canceled</Badge>}
                    </Td>
                    <Td>{location?.name ?? '—'}</Td>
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
          )}
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {showBilling && (
            <Card title="Invoices to collect" actions={<LinkButton href="/billing?status=open" small>Open billing</LinkButton>}>
              <ErrorNote>{openInvoices.error}</ErrorNote>
              {!openInvoices.data && !openInvoices.error && <Loading />}
              {openInvoices.data && (
                <dl className="grid grid-cols-2 gap-4">
                  <div>
                    <dt className="text-sm text-muted">Open invoices</dt>
                    <dd className="text-3xl font-semibold">{count(open.length)}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">Past due (a charge has failed)</dt>
                    <dd className={`text-3xl font-semibold ${failed.length > 0 ? 'text-danger' : ''}`}>{count(failed.length)}</dd>
                  </div>
                </dl>
              )}
            </Card>
          )}

          {showPeople && (
            <Card title="Recent sign-ups" actions={<LinkButton href="/people" small>All people</LinkButton>}>
              <ErrorNote>{people.error}</ErrorNote>
              {!people.data && !people.error && <Loading />}
              {people.data && recent.length === 0 && (
                <p className="text-sm text-muted">Nobody yet. Add a person from the People page, or share your join link from Settings.</p>
              )}
              {recent.length > 0 && (
                <ul className="divide-y divide-border">
                  {recent.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <Link href={`/people/${p.id}`} className="min-w-0 truncate font-medium text-brand-ink underline">
                        {fullName(p)}
                      </Link>
                      <span className="shrink-0 text-muted">{formatDate(p.createdAt, timezone)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {people.data && people.data.length >= PEOPLE_PAGE && (
                <p className="mt-3 text-xs text-muted">Taken from the first {PEOPLE_PAGE} profiles by name; newer ones beyond that are not shown here.</p>
              )}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

const GAP_DAYS = 14;
const GAPS_SHOWN = 6;

/** Upcoming classes nobody can coach as things are. Absent while there are none. */
function CoachGaps({ places }: { places: Map<string, Location> }) {
  const { orgId } = useStaff();
  const query = useMemo(() => ({ from: new Date().toISOString(), to: new Date(Date.now() + GAP_DAYS * 86_400_000).toISOString() }), []);
  const sessions = useLoad<ClassSession[]>(() => api.GET('/v1/orgs/{orgId}/class-sessions', { params: { path: { orgId }, query } }), [orgId, query]);
  const gaps = (sessions.data ?? []).filter(needsAttention);
  if (sessions.error) return <ErrorNote>{sessions.error}</ErrorNote>;
  if (!gaps.length) return null;
  return (
    <Card title="Classes that need a coach" actions={<LinkButton href="/schedule" small>Open schedule</LinkButton>}>
      <ul aria-label="Classes that need a coach" className="divide-y divide-border text-sm">
        {gaps.slice(0, GAPS_SHOWN).map((s) => (
          <li key={s.id} className="grid gap-1 py-2 sm:grid-cols-2 sm:gap-4">
            <span>
              <Link href={`/schedule/sessions/${s.id}`} className="font-medium text-brand-ink underline">
                {s.name}
              </Link>
              <span className="block text-muted">
                {formatDayTime(s.startsAt, s.timezone)}
                {places.size > 1 && `, ${places.get(s.locationId)?.name}`}
              </span>
            </span>
            <CoachState session={s} />
          </li>
        ))}
      </ul>
      {gaps.length > GAPS_SHOWN && <p className="mt-3 text-sm text-muted">And {gaps.length - GAPS_SHOWN} more in the next two weeks.</p>}
    </Card>
  );
}

function PendingTimeOff() {
  const { orgId } = useStaff();
  const pending = useLoad<TimeOff[]>(() => api.GET('/v1/orgs/{orgId}/time-off', { params: { path: { orgId }, query: { status: 'requested' } } }), [orgId]);
  if (!pending.data?.length) return null;
  return (
    <Notice>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {pending.data.length === 1
            ? `${pending.data[0]!.coachName} asks for time off, ${formatDateRange(pending.data[0]!.startsOn, pending.data[0]!.endsOn)}.`
            : `${pending.data.length} requests for time off wait for an answer.`}
        </span>
        <LinkButton href="/coaches?tab=time-off" small>
          Review
        </LinkButton>
      </div>
    </Notice>
  );
}

/** The headline figures of the reports this person may see, from the same place as the reports themselves. */
function MainFigures({ orgId }: { orgId: string }) {
  const [period, setPeriod] = useState<ReportPeriod>('last_30_days');
  const overview = useLoad<ReportOverview>(() => api.GET('/v1/orgs/{orgId}/reports/overview', { params: { path: { orgId }, query: { period } } }), [orgId, period]);
  const { data } = overview;
  return (
    <section aria-labelledby="figures" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="figures" className="text-lg font-semibold">
          How the gym is doing
        </h2>
        <div className="w-44">
          <Select label="Period" value={period} onChange={(e) => setPeriod(e.target.value as ReportPeriod)}>
            {Object.entries(REPORT_PERIODS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <LoadError error={overview.error} onRetry={overview.reload} />
      {!data && !overview.error && <Loading />}
      {data && (
        <div className={`space-y-3 transition-opacity ${overview.loading ? 'opacity-50' : ''}`} aria-busy={overview.loading}>
          <PeriodNote frame={data} />
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {data.tiles.map((tile) => (
              <FigureTile key={`${tile.metric} ${tile.currency}`} tile={tile} href={`/reports/${tile.report}?period=${period}`} explain={false} />
            ))}
          </dl>
          <Definitions columns={data.tiles.map((t) => ({ key: t.metric, ...t }))} />
        </div>
      )}
    </section>
  );
}
