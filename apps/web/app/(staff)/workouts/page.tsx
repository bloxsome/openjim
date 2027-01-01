'use client';

import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CopyDialog, PublishDialog, WorkoutStatus } from '@/components/workouts';
import { programOptions, usePrograms } from '@/components/training-lists';
import { api, type Program, type Workout } from '@/lib/api';
import { addDays, formatCalendarDate, todayIn, weekStart, WEEKDAYS_SHORT } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, LinkButton, LoadError, Loading, PageHeader, RowLink, Segmented, Select } from '../../ui';

const PROGRAM_KEY = 'openjim.program';
const VIEW_KEY = 'openjim.workoutView';
const VIEWS = [
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
] as const;

export default function WorkoutsPage() {
  const programs = usePrograms();
  if (!programs.data) return programs.error ? <LoadError error={programs.error} onRetry={programs.reload} /> : <Loading />;
  return <Calendar programs={programs.data} />;
}

type View = 'week' | 'month';

/** The days a view shows around `at`: its week, or the whole weeks that hold its month. */
function shownDays(view: View, at: string) {
  const monthStart = `${at.slice(0, 7)}-01`;
  const monthEnd = addDays(`${addDays(monthStart, 31).slice(0, 7)}-01`, -1);
  const from = weekStart(view === 'week' ? at : monthStart);
  const to = view === 'week' ? addDays(from, 6) : addDays(weekStart(monthEnd), 6);
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return { monthStart, monthEnd, from, to, days };
}

function Calendar({ programs }: { programs: Program[] }) {
  const { orgId, can } = useStaff();
  const manage = can('workout.manage');
  const [programId, setProgramId] = useState<string>();
  const [view, setView] = useState<View>('week');
  const [day, setDay] = useState<string>();
  const [dialog, setDialog] = useState<'copy' | 'publish'>();
  useEffect(() => {
    setProgramId(window.localStorage.getItem(PROGRAM_KEY) ?? undefined);
    if (window.localStorage.getItem(VIEW_KEY) === 'month') setView('month');
  }, []);
  const program = programs.find((p) => p.id === programId) ?? programs.find((p) => p.active) ?? programs[0]!;
  const today = todayIn(program.timezone);
  const at = day ?? today;

  const { monthStart, monthEnd, from, to, days } = shownDays(view, at);
  const step = (by: 1 | -1) => setDay(view === 'week' ? addDays(from, 7 * by) : by === 1 ? addDays(monthEnd, 1) : `${addDays(monthStart, -1).slice(0, 7)}-01`);

  const workouts = useLoad<Workout[]>(
    () => api.GET('/v1/orgs/{orgId}/workouts', { params: { path: { orgId }, query: { from, to, programId: program.id } } }),
    [orgId, from, to, program.id],
  );
  const byDate = new Map((workouts.data ?? []).filter((w) => w.program.id === program.id).map((w) => [w.date, w]));
  const drafts = [...byDate.values()].filter((w) => w.status === 'draft' && w.date >= from && w.date <= to);
  const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${monthStart}T12:00:00Z`));

  return (
    <>
      <PageHeader
        title="Workouts"
        actions={
          manage &&
          program.active && (
            <LinkButton variant="primary" href={`/workouts/new?program=${program.id}&date=${at}`}>
              New workout
            </LinkButton>
          )
        }
      />
      <Card>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <h2 className="font-display text-xl">{view === 'week' ? `Week of ${formatCalendarDate(from)}` : monthName}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button small variant="secondary" aria-label={`Previous ${view}`} onClick={() => step(-1)}>
                <ChevronLeft aria-hidden size={18} strokeWidth={1.75} />
              </Button>
              <Button small variant="secondary" onClick={() => setDay(undefined)}>
                Today
              </Button>
              <Button small variant="secondary" aria-label={`Next ${view}`} onClick={() => step(1)}>
                <ChevronRight aria-hidden size={18} strokeWidth={1.75} />
              </Button>
              <Segmented
                label="View"
                options={VIEWS}
                value={view}
                onChange={(v) => {
                  window.localStorage.setItem(VIEW_KEY, v);
                  setView(v);
                }}
              />
            </div>
          </div>
          <div className="w-full sm:w-56">
            <Select
              label="Program"
              value={program.id}
              onChange={(event) => {
                window.localStorage.setItem(PROGRAM_KEY, event.target.value);
                setProgramId(event.target.value);
              }}
            >
              {programOptions(programs, program.id)}
            </Select>
          </div>
        </div>
        <LoadError error={workouts.error} onRetry={workouts.reload} />
        {!workouts.data && !workouts.error && <Loading />}
        {workouts.data && <Grid view={view} days={days} month={at.slice(0, 7)} today={today} byDate={byDate} program={program} manage={manage} dimmed={workouts.loading} />}
        {manage && workouts.data && byDate.size > 0 && (view === 'week' || drafts.length > 0) && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
            {drafts.length > 0 && (
              <Button small onClick={() => setDialog('publish')}>
                Publish {drafts.length} {drafts.length === 1 ? 'draft' : 'drafts'}
              </Button>
            )}
            {view === 'week' && (
              <Button small variant="secondary" onClick={() => setDialog('copy')}>
                Copy week
              </Button>
            )}
          </div>
        )}
      </Card>
      {dialog === 'publish' && (
        <PublishDialog
          workouts={drafts}
          program={program}
          onClose={() => setDialog(undefined)}
          onDone={() => {
            setDialog(undefined);
            workouts.reload();
          }}
        />
      )}
      {dialog === 'copy' && <CopyDialog programs={programs} program={program} from={from} to={to} onClose={() => setDialog(undefined)} onDone={workouts.reload} />}
    </>
  );
}

/** One cell for each day. A month also shows the days around it that fill its first and last week. */
function Grid({
  view,
  days,
  month,
  today,
  byDate,
  program,
  manage,
  dimmed,
}: {
  view: View;
  days: string[];
  month: string;
  today: string;
  byDate: Map<string, Workout>;
  program: Program;
  manage: boolean;
  dimmed: boolean;
}) {
  return (
    <>
      {view === 'month' && (
        <div aria-hidden className="hidden grid-cols-7 gap-px text-center text-xs font-semibold text-muted md:grid">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <span key={d} className="pb-1">
              {WEEKDAYS_SHORT[d]}
            </span>
          ))}
        </div>
      )}
      <ol aria-label={view === 'week' ? 'Days of the week' : 'Days of the month'} className={`grid gap-2 md:grid-cols-7 ${dimmed ? 'opacity-60' : ''}`}>
        {days.map((date) => (
          <Day key={date} date={date} today={today} workout={byDate.get(date)} program={program} manage={manage} compact={view === 'month'} outside={view === 'month' && !date.startsWith(month)} />
        ))}
      </ol>
    </>
  );
}

function Day({
  date,
  today,
  workout,
  program,
  manage,
  compact,
  outside,
}: {
  date: string;
  today: string;
  workout: Workout | undefined;
  program: Program;
  manage: boolean;
  compact: boolean;
  /** Belongs to the month before or after. */
  outside: boolean;
}) {
  const label = formatCalendarDate(date);
  // On a phone a month is a list; days without a workout would only make it long.
  const hide = compact && !workout ? 'hidden md:block' : outside ? 'hidden md:block' : '';
  return (
    <li aria-label={label} className={`min-w-0 rounded-md border p-2 ${compact ? 'md:min-h-20' : 'md:min-h-32'} ${date === today ? 'border-border-strong shadow-[inset_0_3px_0_var(--oj-brand-ink)]' : 'border-border'} ${outside ? 'bg-sunken/50' : ''} ${hide}`}>
      <p className="mb-1 flex items-center justify-between gap-1 text-xs text-muted">
        <span className={date === today ? 'font-semibold text-text' : ''}>
          <span className="md:hidden">{label}</span>
          <span className="hidden md:inline">{compact ? Number(date.slice(8)) : label.replace(/, \d{4}$/, '')}</span>
        </span>
        {date === today && <span className="font-semibold text-text">Today</span>}
      </p>
      {workout ? (
        <RowLink href={`/workouts/${workout.id}`} className="block space-y-1 rounded text-sm focus-visible:outline-2 focus-visible:outline-brand-ink">
          <span className={`block font-medium break-words text-brand-ink underline ${compact ? 'md:truncate' : ''}`}>{workout.title}</span>
          {!compact && workout.parts.length > 0 && (
            <span className="block text-xs text-muted">
              {workout.parts.map((p) => (
                <span key={p.id} className="block break-words">
                  {p.title}
                </span>
              ))}
            </span>
          )}
          <WorkoutStatus workout={workout} timezone={program.timezone} />
          {!compact && workout.resultCount > 0 && (
            <span className="block">
              <Badge>
                {workout.resultCount} {workout.resultCount === 1 ? 'result' : 'results'}
              </Badge>
            </span>
          )}
        </RowLink>
      ) : (
        manage &&
        program.active && (
          <Link href={`/workouts/new?program=${program.id}&date=${date}`} aria-label={`Add a workout on ${label}`} className="-mx-1 flex min-h-8 items-center gap-1 rounded-[0.375rem] px-1 text-sm text-muted transition-colors hover:bg-sunken hover:text-text coarse:min-h-11">
            <Plus aria-hidden size={16} strokeWidth={1.75} />
            Add
          </Link>
        )
      )}
    </li>
  );
}
