'use client';

import { formatLoad, formatScore, LOAD_UNITS, type LoadUnit } from '@openjim/training';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LeaderboardView, PartView, RecordNotice, ResultForm } from '@/components/training';
import { api, failure, OFFLINE, type LoggedResult, type MyTraining, type MyWorkout } from '@/lib/api';
import { addDays, formatCalendarDate } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { Badge, Button, Card, EmptyState, ErrorNote, LoadError, Loading, Modal, Select, Switch } from '../../ui';

type MyPart = MyWorkout['parts'][number];
const PROGRAM_KEY = 'openjim.memberProgram';

export default function MemberWorkoutsPage() {
  const { orgId } = useMembership();
  const training = useLoad<MyTraining>(() => api.GET('/v1/my/orgs/{orgId}/training', { params: { path: { orgId } } }), [orgId]);
  if (!training.data) return training.error ? <LoadError error={training.error} onRetry={training.reload} /> : <Loading />;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Day training={training.data} />
      <Preferences training={training.data} onSaved={training.set} />
    </div>
  );
}

function Day({ training }: { training: MyTraining }) {
  const { orgId } = useMembership();
  const { today, loadUnit, programs } = training;
  const [date, setDate] = useState(today);
  const [programId, setProgramId] = useState('');
  useEffect(() => {
    const kept = window.localStorage.getItem(PROGRAM_KEY);
    if (kept && programs.some((p) => p.id === kept)) setProgramId(kept);
  }, [programs]);
  const [logging, setLogging] = useState<MyPart>();
  const [board, setBoard] = useState<MyPart>();
  const [made, setMade] = useState<LoggedResult['records']>([]);
  const workouts = useLoad<MyWorkout[]>(
    () => api.GET('/v1/my/orgs/{orgId}/workouts', { params: { path: { orgId }, query: { from: date, to: date, ...(programId ? { programId } : {}) } } }),
    [orgId, date, programId, loadUnit],
  );
  const show = (next: string) => {
    setMade([]);
    setDate(next);
  };
  // The previous day's workouts stay on screen while the next ones load, but not under the wrong date.
  const data = workouts.data?.filter((w) => w.date === date);
  const loading = workouts.loading && !data?.length;

  return (
    <>
      <DayPicker date={date} today={today} onShow={show} />
      {programs.length > 1 && (
        <div className="max-w-xs">
          <Select
            label="Program"
            value={programId}
            onChange={(event) => {
              window.localStorage.setItem(PROGRAM_KEY, event.target.value);
              setProgramId(event.target.value);
            }}
          >
            <option value="">All programs</option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
      )}
      <RecordNotice records={made} />
      <LoadError error={workouts.error} onRetry={workouts.reload} />
      {loading && <Loading />}
      {!loading && data?.length === 0 && !workouts.error && (
        <EmptyState title="No workout for this day">{date >= today ? 'Your gym may not have published it yet.' : 'Look at another day with the arrows above.'}</EmptyState>
      )}
      {data?.map((w) => (
        <Card key={w.id} title={w.title}>
          {programs.length > 1 && <p className="-mt-3 mb-4 text-sm text-muted">{w.program.name}</p>}
          {w.description && <p className="mb-4 text-sm break-words whitespace-pre-wrap">{w.description}</p>}
          <div className="divide-y divide-border">
            {w.parts.map((part) => (
              <MyPartView key={part.id} part={part} mayLog={date <= today} onLog={setLogging} onBoard={setBoard} />
            ))}
          </div>
        </Card>
      ))}
      {logging && (
        <Modal title={logging.title} onClose={() => setLogging(undefined)}>
          <ResultForm
            part={logging}
            loadUnit={loadUnit}
            workingLoads={logging.workingLoads}
            result={logging.myResult}
            onCancel={() => setLogging(undefined)}
            onSave={(fields, requestId) =>
              logging.myResult
                ? api.PATCH('/v1/my/orgs/{orgId}/results/{resultId}', { params: { path: { orgId, resultId: logging.myResult.id } }, body: fields })
                : api.POST('/v1/my/orgs/{orgId}/workout-parts/{partId}/results', { params: { path: { orgId, partId: logging.id } }, body: { ...fields, requestId } })
            }
            onDelete={() => api.DELETE('/v1/my/orgs/{orgId}/results/{resultId}', { params: { path: { orgId, resultId: logging.myResult!.id } } })}
            onDone={(logged) => {
              setLogging(undefined);
              setMade(logged?.records ?? []);
              workouts.reload();
            }}
          />
        </Modal>
      )}
      {board && (
        <Modal title={`${board.title}: leaderboard`} onClose={() => setBoard(undefined)} wide>
          <LeaderboardView
            deps={[board.id]}
            read={(query) => api.GET('/v1/my/orgs/{orgId}/workout-parts/{partId}/leaderboard', { params: { path: { orgId, partId: board.id }, query } })}
          />
        </Modal>
      )}
    </>
  );
}

function DayPicker({ date, today, onShow }: { date: string; today: string; onShow: (date: string) => void }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="font-display text-2xl">{date === today ? 'Today' : formatCalendarDate(date)}</h2>
        {date === today && <p className="text-sm text-muted">{formatCalendarDate(date)}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button small variant="secondary" aria-label="Previous day" onClick={() => onShow(addDays(date, -1))}>
          <ChevronLeft aria-hidden size={18} strokeWidth={1.75} />
        </Button>
        <input
          type="date"
          aria-label="Date"
          value={date}
          onChange={(event) => event.target.value && onShow(event.target.value)}
          className="min-h-8 rounded-md border border-border-strong bg-surface px-2 py-1 text-sm text-text coarse:min-h-11"
        />
        <Button small variant="secondary" aria-label="Next day" onClick={() => onShow(addDays(date, 1))}>
          <ChevronRight aria-hidden size={18} strokeWidth={1.75} />
        </Button>
        {date !== today && (
          <Button small variant="ghost" onClick={() => onShow(today)}>
            Today
          </Button>
        )}
      </div>
    </div>
  );
}

/** A part with what it means for this member: their weights, their result, and, once its day has come, the ways to log and compare. */
function MyPartView({ part, mayLog, onLog, onBoard }: { part: MyPart; mayLog: boolean; onLog: (part: MyPart) => void; onBoard: (part: MyPart) => void }) {
  return (
    <PartView part={part} workingLoads={part.workingLoads}>
      {part.percentOf && (
        <p className="text-xs text-muted">
          Your weights are based on{' '}
          {part.percentOf.estimatedFrom
            ? `an estimated 1-rep max, from ${formatLoad(part.percentOf.estimatedFrom)} × ${part.percentOf.estimatedFrom.reps}`
            : `your 1-rep max of ${formatLoad(part.percentOf)}`}
          .
        </p>
      )}
      {!part.percentOf && part.prescription.some((s) => s.percent !== null) && (
        <p className="text-xs text-muted">Log or add a {part.movement?.name} lift to see your weights here.</p>
      )}
      {part.myResult?.note && <p className="text-sm break-words whitespace-pre-wrap text-muted">{part.myResult.note}</p>}
      {part.scoring !== 'none' && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {part.myResult && (
            <p className="mr-2 text-sm">
              <span className="font-semibold">{formatScore(part.myResult.score)}</span> {part.myResult.level && <Badge>{part.myResult.level.name}</Badge>}{' '}
              {part.myResult.private && <Badge tone="warn">Private</Badge>}
            </p>
          )}
          {mayLog && (
            <Button small variant={part.myResult ? 'secondary' : 'primary'} onClick={() => onLog(part)}>
              {part.myResult ? 'Edit result' : 'Log result'}
            </Button>
          )}
          {mayLog && (
            <Button small variant="ghost" onClick={() => onBoard(part)}>
              Leaderboard
            </Button>
          )}
        </div>
      )}
    </PartView>
  );
}

function Preferences({ training, onSaved }: { training: MyTraining; onSaved: (training: MyTraining) => void }) {
  const { orgId } = useMembership();
  const [error, setError] = useState<string>();
  async function save(body: { loadUnit?: LoadUnit; showOnLeaderboards?: boolean; divisionIds?: string[] }) {
    const result = await api.PATCH('/v1/my/orgs/{orgId}/training', { params: { path: { orgId } }, body });
    const message = failure(result, 'Could not save');
    if (!message) onSaved(result.data!);
    return message;
  }
  const mine = training.divisions.filter((d) => d.mine).map((d) => d.id);
  return (
    <Card title="My workout settings">
      <div className="space-y-5">
        <div className="w-40">
          <Select
            label="Weights in"
            value={training.loadUnit}
            onChange={(event) => {
              const loadUnit = LOAD_UNITS.find((u) => u === event.target.value);
              if (!loadUnit) return;
              setError(undefined);
              save({ loadUnit }).then(setError, () => setError(OFFLINE));
            }}
          >
            {LOAD_UNITS.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </Select>
        </div>
        <ErrorNote>{error}</ErrorNote>
        <Switch
          label="Show me on leaderboards"
          hint="Others at your gym see your first name, the initial of your last name and your result. Results you mark private are never shown."
          checked={training.showOnLeaderboards}
          onChange={(showOnLeaderboards) => save({ showOnLeaderboards })}
        />
        {training.divisions.length > 0 && (
          <fieldset>
            <legend className="text-sm font-semibold">Leaderboard groups</legend>
            <p className="text-xs text-muted">Optional. You are listed when somebody filters a leaderboard by a group you are in.</p>
            <div className="mt-2 space-y-2">
              {training.divisions.map((d) => (
                <Switch
                  key={d.id}
                  label={d.name}
                  checked={d.mine}
                  onChange={(on) => save({ divisionIds: on ? [...mine, d.id] : mine.filter((id) => id !== d.id) })}
                />
              ))}
            </div>
          </fieldset>
        )}
      </div>
    </Card>
  );
}
