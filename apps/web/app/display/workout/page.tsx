'use client';

import { formatScore } from '@openjim/training';
import { useEffect, useState } from 'react';
import { PartView } from '@/components/training';
import { api, type Leaderboard, type WorkoutDisplay } from '@/lib/api';
import { formatCalendarDate } from '@/lib/format';
import { useLoad, usePoll } from '@/lib/hooks';
import { LinkButton } from '../../ui';

const REFRESH_MS = 20_000;
const SHOWN = 10;

/** Today's workout for a television in the gym. It keeps itself up to date and moves on to the next day by itself. */
export default function WorkoutDisplayPage() {
  const [ids, setIds] = useState<{ orgId: string; programId: string }>();
  const [tick, setTick] = useState(0);
  const [boards, setBoards] = useState(true);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setIds({ orgId: query.get('org') ?? '', programId: query.get('program') ?? '' });
    const timer = setInterval(() => setTick((t) => t + 1), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const display = useLoad<WorkoutDisplay>(
    ids ? () => api.GET('/v1/orgs/{orgId}/workout-display', { params: { path: { orgId: ids.orgId }, query: { programId: ids.programId } } }) : null,
    [ids, tick],
  );
  // A dropped connection should not blank the screen in the middle of a class.
  const [shown, setShown] = useState<WorkoutDisplay>();
  useEffect(() => {
    if (display.data) setShown(display.data);
  }, [display.data]);
  const workout = shown?.workout;
  const scored = workout?.parts.filter((p) => p.scoring !== 'none') ?? [];

  return (
    <main className="min-h-screen bg-surface p-4 text-lg sm:p-8 lg:p-10">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-muted">
            {shown && formatCalendarDate(shown.today)}
            {workout && ` · ${workout.program.name}`}
          </p>
          <h1 className="text-3xl font-semibold break-words sm:text-5xl">{workout?.title ?? (shown ? 'No workout published for today' : 'Today’s workout')}</h1>
          {display.error && (
            <p role="alert" className="mt-2 text-base text-danger">
              {display.error} {shown && 'This may be out of date.'}
            </p>
          )}
        </div>
        <div className="flex items-center gap-4 text-base">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={boards} onChange={(event) => setBoards(event.target.checked)} className="h-5 w-5 accent-(--oj-brand)" />
            Leaderboard
          </label>
          <LinkButton small href="/workouts">
            Close
          </LinkButton>
        </div>
      </header>
      {workout && (
        <div className={`grid gap-10 ${boards && scored.length > 0 ? 'lg:grid-cols-2' : ''}`}>
          {/* The parts are written for a page; on a screen across the room they are read at a larger size. */}
          <div className="divide-y divide-border [&_dl]:text-xl [&_h3]:text-2xl [&_p]:text-xl [&_ul]:text-xl">
            {workout.description && <p className="pb-4 whitespace-pre-wrap">{workout.description}</p>}
            {workout.parts.map((part) => (
              <PartView key={part.id} part={part} />
            ))}
          </div>
          {boards && scored.length > 0 && (
            <div className="space-y-8">
              {scored.map((p) => (
                <Board key={p.id} orgId={ids!.orgId} partId={p.id} title={p.title} />
              ))}
            </div>
          )}
        </div>
      )}
    </main>
  );
}

function Board({ orgId, partId, title }: { orgId: string; partId: string; title: string }) {
  const board = useLoad<Leaderboard>(
    () => api.GET('/v1/orgs/{orgId}/workout-parts/{partId}/leaderboard', { params: { path: { orgId, partId }, query: {} } }),
    [orgId, partId],
  );
  usePoll(true, board, REFRESH_MS);
  const entries = board.data?.entries ?? [];
  return (
    <section aria-label={`Leaderboard for ${title}`}>
      <h2 className="mb-2 text-2xl font-semibold">{title}</h2>
      {board.data && entries.length === 0 && <p className="text-muted">No results yet</p>}
      <ol className="divide-y divide-border text-xl sm:text-2xl">
        {entries.slice(0, SHOWN).map((e) => (
          <li key={e.resultId} className="flex items-baseline gap-4 py-2">
            <span className="w-8 shrink-0 text-right text-muted tabular-nums">{e.rank}</span>
            <span className="min-w-0 flex-1 break-words">{e.name}</span>
            {e.level && <span className="text-base text-muted">{e.level.name}</span>}
            <span className="shrink-0 font-semibold tabular-nums">{formatScore(e.score)}</span>
          </li>
        ))}
      </ol>
      {entries.length > SHOWN && <p className="mt-2 text-muted">and {entries.length - SHOWN} more</p>}
    </section>
  );
}
