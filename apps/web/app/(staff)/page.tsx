'use client';

import { REPORT_PERIODS, REPORTS, type ReportPeriod } from '@openjim/contracts/reports';
import { CalendarClock, CircleAlert, ScanLine, ShoppingBasket, UserPlus, UserRoundX, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { api, type ClassSession, type Invoice, type LeadSummary, type Location, type Person, type ReportOverview, type TimeOff } from '@/lib/api';
import { CoachState, needsAttention } from '@/components/coaches';
import { Definitions, PeriodNote } from '@/components/report-notes';
import { Marker, phaseOf } from '@/components/today';
import { dayKey, formatCalendarDate, formatDate, formatDateRange, formatDayTime, formatTime, fullName, todayIn, zoneNote } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { changeOf, formatValue, NO_CHANGE } from '@/lib/report';
import { useStaff } from '@/lib/session';
import { Avatar, Badge, Capacity, Card, EmptyState, ErrorNote, LinkButton, LoadError, Loading, PageHeader, RowLink, Select, Stat, Table, Td, Th } from '../ui';

const PEOPLE_PAGE = 200;
const INVOICE_PAGE = 500;
const GAP_DAYS = 14;
const GAPS_SHOWN = 6;

export default function DashboardPage() {
  const { org, orgId, can, timezone } = useStaff();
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

  // Upcoming classes nobody can coach as things are.
  const showGaps = can('schedule.manage');
  const ahead = useMemo(() => ({ from: new Date().toISOString(), to: new Date(Date.now() + GAP_DAYS * 86_400_000).toISOString() }), []);
  const upcoming = useLoad<ClassSession[]>(
    showGaps ? () => api.GET('/v1/orgs/{orgId}/class-sessions', { params: { path, query: ahead } }) : null,
    [orgId, ahead, showGaps],
  );
  const showTimeOff = can('coach.manage');
  const timeOff = useLoad<TimeOff[]>(
    showTimeOff ? () => api.GET('/v1/orgs/{orgId}/time-off', { params: { path, query: { status: 'requested' } } }) : null,
    [orgId, showTimeOff],
  );

  const places = useMemo(() => new Map((locations.data ?? []).map((l) => [l.id, l])), [locations.data]);
  const today = (sessions.data ?? []).filter((s) => dayKey(s.startsAt, s.timezone) === todayIn(s.timezone));
  const severalPlaces = places.size > 1;

  const recent = useMemo(
    () => [...(people.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5),
    [people.data],
  );

  const open = openInvoices.data ?? [];
  const failed = open.filter((i) => i.attemptCount > 0);
  const count = (n: number) => (open.length >= INVOICE_PAGE ? `${n}+` : String(n));
  const gaps = (upcoming.data ?? []).filter(needsAttention);
  const waiting = timeOff.data ?? [];

  const shortcuts = [
    can('attendance.manage') && { href: '/front-desk', label: 'Check someone in', icon: ScanLine },
    can('retail.sell') && { href: '/till', label: 'Open till', icon: ShoppingBasket },
    can('people.manage') && { href: '/people?new=1', label: 'Add person', icon: UserPlus },
  ].filter((s) => !!s);

  const now = Date.now();
  const next = today.find((s) => s.status !== 'canceled' && phaseOf(s, now) === 'ahead');

  // What someone should act on, most pressing first. Each line is absent while there is nothing to do.
  const matters: Array<{ key: string; icon: LucideIcon; tone: 'bad' | 'warn' | 'info'; body: ReactNode; action?: ReactNode }> = [];
  if (failed.length > 0) {
    matters.push({
      key: 'failed',
      icon: CircleAlert,
      tone: 'bad',
      body: (
        <>
          <p className="font-semibold">{failed.length === 1 ? `${count(1)} invoice is past due` : `${count(failed.length)} invoices are past due`}</p>
          <p className="text-muted">
            A charge has failed{failed[0]!.personName ? ` for ${failed[0]!.personName}${failed.length > 1 ? ` and ${count(failed.length - 1)} more` : ''}` : ''}.
          </p>
        </>
      ),
      action: <LinkButton href="/billing?status=open" small>Open billing</LinkButton>,
    });
  }
  if (gaps.length > 0) {
    matters.push({
      key: 'gaps',
      icon: UserRoundX,
      tone: 'warn',
      body: (
        <>
          <p className="font-semibold">Classes that need a coach</p>
          <ul aria-label="Classes that need a coach" className="mt-1 space-y-2">
            {gaps.slice(0, GAPS_SHOWN).map((s) => (
              <li key={s.id} className="grid gap-x-4 gap-y-0.5 sm:grid-cols-2">
                <span>
                  <RowLink href={`/schedule/sessions/${s.id}`} className="font-medium text-brand-ink underline">
                    {s.name}
                  </RowLink>
                  <span className="block text-muted">
                    {formatDayTime(s.startsAt, s.timezone)}
                    {severalPlaces && `, ${places.get(s.locationId)?.name}`}
                  </span>
                </span>
                <CoachState session={s} />
              </li>
            ))}
          </ul>
          {gaps.length > GAPS_SHOWN && <p className="mt-2 text-muted">And {gaps.length - GAPS_SHOWN} more in the next two weeks.</p>}
        </>
      ),
      action: <LinkButton href="/schedule" small>Open schedule</LinkButton>,
    });
  }
  if (waiting.length > 0) {
    matters.push({
      key: 'time-off',
      icon: CalendarClock,
      tone: 'info',
      body: (
        <p className="font-semibold">
          {waiting.length === 1
            ? `${waiting[0]!.coachName} asks for time off, ${formatDateRange(waiting[0]!.startsOn, waiting[0]!.endsOn)}.`
            : `${waiting.length} requests for time off wait for an answer.`}
        </p>
      ),
      action: <LinkButton href="/coaches?tab=time-off" small>Review</LinkButton>,
    });
  }
  if (leads.data && (leads.data.stages.new > 0 || leads.data.due > 0)) {
    matters.push({
      key: 'leads',
      icon: UserPlus,
      tone: leads.data.due > 0 ? 'warn' : 'info',
      body: (
        <>
          <p className="font-semibold">Leads</p>
          <p className="flex flex-wrap gap-x-5 gap-y-1">
            <span>
              <Link href="/leads?show=new" className="text-brand-ink underline">
                New leads
              </Link>{' '}
              <span className="tabular-nums font-semibold">{leads.data.stages.new}</span>
            </span>
            <span>
              <Link href="/leads?show=due" className="text-brand-ink underline">
                Follow-ups due
              </Link>{' '}
              <span className={`tabular-nums font-semibold ${leads.data.due > 0 ? 'text-danger' : ''}`}>{leads.data.due}</span>
            </span>
          </p>
        </>
      ),
      action: <LinkButton href="/leads" small>All leads</LinkButton>,
    });
  }
  const checks = [openInvoices, upcoming, timeOff, leads];
  const mayAct = showBilling || showGaps || showTimeOff || showPeople;
  const settled = checks.every((c) => !c.loading);
  const tones = { bad: 'text-danger', warn: 'text-warning', info: 'text-brand-ink' };

  return (
    <>
      <PageHeader
        title={org.name}
        subtitle={`Today is ${formatCalendarDate(todayIn(timezone))}`}
        actions={shortcuts.map((s, index) => (
          <LinkButton key={s.href} href={s.href} variant={index === 0 ? 'primary' : 'secondary'}>
            <s.icon aria-hidden size={18} strokeWidth={1.75} />
            {s.label}
          </LinkButton>
        ))}
      />
      <div className="space-y-6">
        {locations.data?.length === 0 && (
          <EmptyState title="Add your first location" action={<LinkButton href="/settings" variant="primary">Open settings</LinkButton>}>
            Classes happen at a location, and each location has its own time zone. Add one in Settings to start building the schedule.
          </EmptyState>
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
                  <Th className="w-36">Time</Th>
                  <Th>Class</Th>
                  {severalPlaces && <Th>Location</Th>}
                  <Th>Coach</Th>
                  <Th>Booked</Th>
                </>
              }
            >
              {today.map((s) => {
                const phase = s.status === 'canceled' ? 'over' : phaseOf(s, now);
                const over = phase === 'over';
                return (
                  <tr key={s.id} className={over ? 'text-muted' : ''}>
                    <Td className="whitespace-nowrap">
                      <span className={over ? '' : 'font-semibold'}>{formatTime(s.startsAt, s.timezone)}</span>
                      <span className="mr-1.5 text-xs text-muted">{zoneNote(s.startsAt, s.timezone)}</span>
                      {phase === 'now' ? <Marker>Now</Marker> : s === next && <Marker quiet>Next</Marker>}
                    </Td>
                    <Td>
                      <RowLink href={`/schedule/sessions/${s.id}`} className={`font-medium underline ${s.status === 'canceled' ? 'line-through' : 'text-brand-ink'}`}>
                        {s.name}
                      </RowLink>{' '}
                      {s.status === 'canceled' && <Badge tone="bad">Canceled</Badge>}
                    </Td>
                    {severalPlaces && <Td>{places.get(s.locationId)?.name ?? '—'}</Td>}
                    <Td>
                      <CoachState session={s} />
                    </Td>
                    <Td>{s.status === 'canceled' ? '—' : <Capacity booked={s.bookedCount} capacity={s.capacity} waitlist={s.waitlistCount} />}</Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>

        {(mayAct || showPeople) && (
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            {mayAct && (
              <Card title="Needs attention">
                {checks.map((c, index) => (
                  <ErrorNote key={index}>{c.error}</ErrorNote>
                ))}
                {!settled && matters.length === 0 && <Loading />}
                {settled && matters.length === 0 && checks.every((c) => !c.error) && <p className="text-sm text-muted">Nothing is waiting for you.</p>}
                {matters.length > 0 && (
                  <ul className="-my-3 divide-y divide-border text-sm">
                    {matters.map((m) => (
                      <li key={m.key} className="flex items-start gap-3 py-3">
                        <m.icon aria-hidden size={18} strokeWidth={1.75} className={`mt-0.5 shrink-0 ${tones[m.tone]}`} />
                        <div className="min-w-0 flex-1">{m.body}</div>
                        {m.action && <div className="shrink-0">{m.action}</div>}
                      </li>
                    ))}
                  </ul>
                )}
                {showBilling && openInvoices.data && open.length > 0 && failed.length === 0 && (
                  <p className={`text-sm text-muted ${matters.length > 0 ? 'mt-6 border-t border-border pt-3' : 'mt-2'}`}>
                    <Link href="/billing?status=open" className="text-brand-ink underline">
                      {count(open.length)} open {open.length === 1 ? 'invoice' : 'invoices'}
                    </Link>{' '}
                    to collect, none past due.
                  </p>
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
                  <ul className="-my-2 divide-y divide-border">
                    {recent.map((p) => (
                      <li key={p.id} className="flex items-center gap-3 py-2 text-sm">
                        <Avatar name={fullName(p)} size="sm" />
                        <RowLink href={`/people/${p.id}`} className="min-w-0 flex-1 truncate font-medium text-brand-ink underline">
                          {fullName(p)}
                        </RowLink>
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
        )}

        {Object.values(REPORTS).some((r) => can(r.permission)) && <MainFigures orgId={orgId} />}
      </div>
    </>
  );
}

/** The headline figures of the reports this person may see, from the same place as the reports themselves. */
function MainFigures({ orgId }: { orgId: string }) {
  const [period, setPeriod] = useState<ReportPeriod>('last_30_days');
  const overview = useLoad<ReportOverview>(() => api.GET('/v1/orgs/{orgId}/reports/overview', { params: { path: { orgId }, query: { period } } }), [orgId, period]);
  const { data } = overview;
  const changeTones = { good: 'text-success', bad: 'text-danger', neutral: 'text-muted' };
  return (
    <section aria-labelledby="figures" className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-end justify-between gap-3 p-4 sm:flex-nowrap sm:px-6 sm:pt-6">
        <div className="min-w-0">
          <h2 id="figures" className="font-display text-lg">
            How the gym is doing
          </h2>
          {data && <PeriodNote frame={data} />}
        </div>
        <div className="w-44 shrink-0">
          <Select label="Period" value={period} onChange={(e) => setPeriod(e.target.value as ReportPeriod)}>
            {Object.entries(REPORT_PERIODS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {(overview.error || !data) && (
        <div className="px-4 pb-4 sm:px-6 sm:pb-6">
          <LoadError error={overview.error} onRetry={overview.reload} />
          {!data && !overview.error && <Loading />}
        </div>
      )}
      {data && (
        <div className={`transition-opacity ${overview.loading ? 'opacity-50' : ''}`} aria-busy={overview.loading}>
          {/* One sheet of figures ruled by hairlines; the outer edge of the grid is clipped away. */}
          <div className="overflow-hidden border-t border-border">
            <ul className="-mr-px -mb-px grid grid-cols-2 lg:grid-cols-4">
              {data.tiles.map((tile) => {
                const change = changeOf(tile);
                return (
                  <li key={`${tile.metric} ${tile.currency}`} className="border-r border-b border-border p-4 sm:px-6">
                    <Stat
                      label={
                        <Link href={`/reports/${tile.report}?period=${period}`} className="underline decoration-border-strong hover:text-text">
                          {tile.label}
                        </Link>
                      }
                      value={<span className="break-words">{formatValue(tile.value, tile.unit, tile.currency)}</span>}
                      detail={
                        change && (
                          <>
                            <span className={`font-semibold ${changeTones[change.tone]}`}>{change.text}</span>
                            {change.text !== NO_CHANGE && <> from {formatValue(tile.previous, tile.unit, tile.currency)}</>}
                          </>
                        )
                      }
                    />
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="border-t border-border px-4 py-3 sm:px-6">
            <Definitions columns={data.tiles.map((t) => ({ key: t.metric, ...t }))} />
          </div>
        </div>
      )}
    </section>
  );
}
