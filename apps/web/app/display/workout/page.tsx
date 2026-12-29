'use client';

import { formatScore } from '@openjim/training';
import { useEffect, useState } from 'react';
import { GymTheme } from '@/components/gym-theme';
import { PartView } from '@/components/training';
import { api, type Leaderboard, type Org, type WorkoutDisplay } from '@/lib/api';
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
  const org = useLoad<Org>(ids ? () => api.GET('/v1/orgs/{orgId}', { params: { path: { orgId: ids.orgId } } }) : null, [ids]);
  // A dropped connection should not blank the screen in the middle of a class.
  const [shown, setShown] = useState<WorkoutDisplay>();
  useEffect(() => {
    if (display.data) setShown(display.data);
  }, [display.data]);
  const workout = shown?.workout;
  const scored = workout?.parts.filter((p) => p.scoring !== 'none') ?? [];

  return (
    // Dark whatever the device says: it is read across a lit room, and a white screen glares.
    <main data-theme="dark" className="min-h-dvh bg-background p-4 text-lg sm:p-8 lg:p-12">
      <GymTheme color={org.data?.brandColor} />
      <header className="mb-8 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-border pb-6">
        <div className="min-w-0">
          <p className="text-xl text-muted">{[shown && formatCalendarDate(shown.today), workout?.program.name].filter(Boolean).join(', ')}</p>
          <h1 className="font-display mt-1 text-4xl leading-none break-words sm:text-6xl lg:text-7xl">{workout?.title ?? (shown ? 'No workout published for today' : 'Today’s workout')}</h1>
          {display.error && (
            <p role="alert" className="mt-3 text-base font-medium text-danger">
              {display.error} {shown && 'This may be out of date.'}
            </p>
          )}
        </div>
        <div className="flex items-center gap-4 text-sm text-muted">
          <label className="flex min-h-10 items-center gap-2">
            <input type="checkbox" checked={boards} onChange={(event) => setBoards(event.target.checked)} className="h-5 w-5 accent-(--oj-brand)" />
            Leaderboard
          </label>
          <LinkButton small href="/workouts">
            Close
          </LinkButton>
        </div>
      </header>
      {workout && (
        <div className={`grid gap-x-16 gap-y-10 ${boards && scored.length > 0 ? 'lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : ''}`}>
          {/* The parts are written for a page; on a screen across the room they are read at a larger size. */}
          <div className="divide-y divide-border [&_dl]:text-xl [&_h3]:[font-stretch:84%] [&_h3]:text-3xl [&_h3]:font-bold [&_p]:text-xl [&_section]:space-y-3 [&_section]:py-6 [&_ul]:text-2xl [&_ul]:font-semibold">
            {workout.description && <p className="pb-6 whitespace-pre-wrap">{workout.description}</p>}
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
      <h2 className="font-display mb-2 text-2xl">{title}</h2>
      {board.data && entries.length === 0 && <p className="text-muted">No results yet</p>}
      <ol className="divide-y divide-border text-xl sm:text-2xl">
        {entries.slice(0, SHOWN).map((e) => (
          <li key={e.resultId} className="flex items-baseline gap-4 py-2.5">
            <span className="font-display tabular-nums w-8 shrink-0 text-right text-muted">{e.rank}</span>
            <span className="min-w-0 flex-1 break-words">{e.name}</span>
            {e.level && <span className="text-base text-muted">{e.level.name}</span>}
            <span className="font-display tabular-nums shrink-0">{formatScore(e.score)}</span>
          </li>
        ))}
      </ol>
      {entries.length > SHOWN && <p className="mt-2 text-muted">and {entries.length - SHOWN} more</p>}
    </section>
  );
}
