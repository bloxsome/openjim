'use client';

import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { LeaderboardView, PartView } from '@/components/training';
import { CopyDialog, PublishDialog, ResultGrid, WorkoutStatus } from '@/components/workouts';
import { PersonSearch } from '@/components/person-search';
import { usePrograms, useTrainingSettings } from '@/components/training-lists';
import { api, failure, type Person, type Workout } from '@/lib/api';
import { formatCalendarDate, todayIn } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Button, Card, EmptyState, ErrorNote, LinkButton, LoadError, Loading, Notice, PageHeader, Select, Tabs } from '../../../ui';

const TABS = [
  { id: 'workout', label: 'Workout' },
  { id: 'results', label: 'Results' },
  { id: 'leaderboard', label: 'Leaderboard' },
] as const;

export default function WorkoutPage() {
  const { workoutId } = useParams<{ workoutId: string }>();
  const { orgId, can } = useStaff();
  const router = useRouter();
  const path = { orgId, workoutId };
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('workout');
  const [dialog, setDialog] = useState<'copy' | 'publish'>();
  const workout = useLoad<Workout>(() => api.GET('/v1/orgs/{orgId}/workouts/{workoutId}', { params: { path } }), [orgId, workoutId]);
  const programs = usePrograms();
  const error = workout.error ?? programs.error;
  const w = workout.data;
  const program = programs.data?.find((p) => p.id === w?.program.id);
  if (!w || !program) return error ? <ErrorNote>{error}</ErrorNote> : <Loading />;
  const manage = can('workout.manage');
  const tabs = TABS.filter((t) => t.id !== 'results' || can('result.manage'));
  const started = w.date <= todayIn(program.timezone);

  return (
    <>
      <PageHeader
        title={w.title}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            {formatCalendarDate(w.date)} · {w.program.name} <WorkoutStatus workout={w} timezone={program.timezone} />
          </span>
        }
        actions={
          <>
            {manage && !w.visible && <Button onClick={() => setDialog('publish')}>{w.status === 'draft' ? 'Publish' : 'Change publish time'}</Button>}
            {manage && (
              <LinkButton href={`/workouts/${w.id}/edit`} variant="secondary">
                Edit
              </LinkButton>
            )}
            {manage && (
              <Button variant="secondary" onClick={() => setDialog('copy')}>
                Copy
              </Button>
            )}
            {w.visible && w.date === todayIn(program.timezone) && <LinkButton href={`/display/workout?org=${orgId}&program=${program.id}`}>Show on a screen</LinkButton>}
          </>
        }
      />
      {workout.error && (
        <div className="mb-4">
          <LoadError error={workout.error} onRetry={workout.reload} />
        </div>
      )}
      <Tabs tabs={tabs} value={tab} onChange={setTab} label="Sections" />
      {tab === 'workout' && (
        <div className="space-y-6">
          {w.coachNotes && (
            <Notice tone="warning">
              <p className="font-semibold">Coach notes, only staff see these</p>
              <p className="break-words whitespace-pre-wrap">{w.coachNotes}</p>
            </Notice>
          )}
          <Card>
            {w.description && <p className="mb-4 text-sm break-words whitespace-pre-wrap">{w.description}</p>}
            {w.parts.length === 0 && <EmptyState title="Nothing in this workout yet">{manage && 'Use Edit to add its parts.'}</EmptyState>}
            <div className="divide-y divide-border">
              {w.parts.map((part) => (
                <PartView key={part.id} part={part} />
              ))}
            </div>
          </Card>
          {manage && (
            <div className="flex flex-wrap gap-2">
              {w.status === 'published' && (
                <ActionButton
                  confirm={{ title: 'Turn back into a draft?', body: 'Members no longer see this workout until you publish it again.', action: 'Turn into draft' }}
                  onAction={async () => {
                    const result = await api.POST('/v1/orgs/{orgId}/workouts/{workoutId}/unpublish', { params: { path } });
                    const message = failure(result, 'Could not change the workout');
                    if (message) return message;
                    workout.set(result.data!);
                  }}
                >
                  Turn into draft
                </ActionButton>
              )}
              <ActionButton
                variant="danger"
                confirm={{ title: 'Delete this workout?', body: `“${w.title}” on ${formatCalendarDate(w.date)} is removed. This cannot be undone.`, action: 'Delete workout' }}
                onAction={async () => {
                  const message = failure(await api.DELETE('/v1/orgs/{orgId}/workouts/{workoutId}', { params: { path } }), 'Could not delete the workout');
                  if (message) return message;
                  router.push('/workouts');
                }}
              >
                Delete workout
              </ActionButton>
            </div>
          )}
        </div>
      )}
      {tab === 'results' && <Results workout={w} started={started} />}
      {tab === 'leaderboard' && <Boards workout={w} />}
      {dialog === 'publish' && (
        <PublishDialog
          workouts={[w]}
          program={program}
          onClose={() => setDialog(undefined)}
          onDone={() => {
            setDialog(undefined);
            workout.reload();
          }}
        />
      )}
      {dialog === 'copy' && <CopyDialog programs={programs.data!} program={program} from={w.date} to={w.date} onClose={() => setDialog(undefined)} onDone={() => {}} />}
    </>
  );
}

function Results({ workout, started }: { workout: Workout; started: boolean }) {
  const { can } = useStaff();
  const settings = useTrainingSettings();
  const [added, setAdded] = useState<Person[]>([]);
  if (!workout.visible) return <EmptyState title="Not published yet">Results can be logged once members can see the workout.</EmptyState>;
  if (!started) return <EmptyState title="Not yet">Results can be logged from the day of the workout.</EmptyState>;
  if (!settings.data) return settings.error ? <ErrorNote>{settings.error}</ErrorNote> : <Loading />;
  return (
    <Card>
      <div className="space-y-6">
        <ResultGrid workout={workout} roster={added} loadUnit={settings.data.loadUnit} />
        {can('people.read') && <PersonSearch label="Log for somebody else" onPick={(p) => setAdded((all) => [...all, p])} />}
      </div>
    </Card>
  );
}

function Boards({ workout }: { workout: Workout }) {
  const { orgId } = useStaff();
  const scored = workout.parts.filter((p) => p.scoring !== 'none');
  const [partId, setPartId] = useState(scored.at(-1)?.id);
  if (!partId) return <EmptyState title="No part of this workout is scored" />;
  return (
    <Card>
      <div className="space-y-4">
        {scored.length > 1 && (
          <div className="sm:max-w-xs">
            <Select label="Part" value={partId} onChange={(event) => setPartId(event.target.value)}>
              {scored.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </Select>
          </div>
        )}
        <LeaderboardView
          key={partId}
          deps={[partId]}
          read={(query) => api.GET('/v1/orgs/{orgId}/workout-parts/{partId}/leaderboard', { params: { path: { orgId, partId }, query } })}
        />
        <p className="text-xs text-muted">Private results and members who opted out are not listed. Coaches find every result under Results.</p>
      </div>
    </Card>
  );
}
