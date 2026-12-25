'use client';

import { formatScore, type LoadUnit } from '@openjim/training';
import { useState } from 'react';
import {
  api,
  failure,
  type Benchmark,
  type LoggedResult,
  type Movement,
  type Person,
  type PersonResult,
  type Program,
  type TrainingSettings,
  type Workout,
  type WorkoutPart,
} from '@/lib/api';
import { addDays, formatCalendarDate, formatDayTime, formatLocalTime, fullName, text, wholeNumber, zoneAbbreviation, zonedToInstant } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, EmptyState, Field, Form, Modal, Notice, Select, Table, Td, Th } from '@/app/ui';
import { RecordNotice, ResultForm } from './training';

export function usePrograms() {
  const { orgId } = useStaff();
  return useLoad<Program[]>(() => api.GET('/v1/orgs/{orgId}/programs', { params: { path: { orgId } } }), [orgId]);
}
export function useTrainingSettings() {
  const { orgId } = useStaff();
  return useLoad<TrainingSettings>(() => api.GET('/v1/orgs/{orgId}/training-settings', { params: { path: { orgId } } }), [orgId]);
}
export function useMovements() {
  const { orgId } = useStaff();
  return useLoad<Movement[]>(() => api.GET('/v1/orgs/{orgId}/movements', { params: { path: { orgId } } }), [orgId]);
}
export function useBenchmarks() {
  const { orgId } = useStaff();
  return useLoad<Benchmark[]>(() => api.GET('/v1/orgs/{orgId}/benchmarks', { params: { path: { orgId } } }), [orgId]);
}

/** Program ids that are no longer in use keep their place where one of them is already chosen. */
export const programOptions = (programs: Program[], chosen?: string | null) =>
  programs
    .filter((p) => p.active || p.id === chosen)
    .map((p) => (
      <option key={p.id} value={p.id}>
        {p.name}
      </option>
    ));

export function WorkoutStatus({ workout, timezone }: { workout: Workout; timezone: string | undefined }) {
  if (workout.status === 'draft') return <Badge>Draft</Badge>;
  if (workout.visible) return <Badge tone="good">Published</Badge>;
  return (
    <span className="inline-block rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand-ink">Publishes {formatDayTime(workout.publishAt!, timezone)}</span>
  );
}

/** When the program's workouts become visible, in words. */
export function publishRule(program: Pick<Program, 'publishDaysBefore' | 'publishTime'>): string {
  const days = program.publishDaysBefore;
  const when = days === 0 ? 'On the day' : days === 1 ? 'The day before' : `${days} days before`;
  return `${when} at ${formatLocalTime(program.publishTime)}`;
}

export function PublishDialog({ workouts, program, onClose, onDone }: { workouts: Workout[]; program: Program; onClose: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [when, setWhen] = useState<'rule' | 'now' | 'custom'>('rule');
  const option = (value: typeof when, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input type="radio" name="when" checked={when === value} onChange={() => setWhen(value)} className="h-4 w-4 accent-(--oj-brand)" />
      {label}
    </label>
  );
  return (
    <Modal title={workouts.length === 1 ? 'Publish workout' : `Publish ${workouts.length} workouts`} onClose={onClose}>
      <Form
        submit="Publish"
        busy="Publishing…"
        onCancel={onClose}
        onSubmit={async (form) => {
          let at: string | undefined;
          if (when === 'now') at = 'now';
          if (when === 'custom') at = zonedToInstant(text(form, 'date')!, text(form, 'time')!.slice(0, 5), program.timezone).toISOString();
          const result = await api.POST('/v1/orgs/{orgId}/workouts/publish', {
            params: { path: { orgId } },
            body: { workoutIds: workouts.map((w) => w.id), ...(at ? { at } : {}) },
          });
          const message = failure(result, 'Could not publish');
          if (message) return message;
          onDone();
        }}
      >
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">Members can see {workouts.length === 1 ? 'it' : 'them'}</legend>
          {option('rule', publishRule(program))}
          {option('now', 'Now')}
          {option('custom', 'At a time I choose')}
        </fieldset>
        {when === 'custom' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Date" name="date" type="date" required defaultValue={addDays(workouts[0]!.date, -program.publishDaysBefore)} />
            <Field label="Time" name="time" type="time" required defaultValue={program.publishTime} />
          </div>
        )}
        {when !== 'now' && (
          <p className="text-xs text-muted">
            Times are in {program.timezone} ({zoneAbbreviation(new Date(), program.timezone)}). A time that has passed publishes now.
          </p>
        )}
      </Form>
    </Modal>
  );
}

export function CopyDialog({
  programs,
  program,
  from,
  to,
  onClose,
  onDone,
}: {
  programs: Program[];
  program: Program;
  /** The days to copy, both included. */
  from: string;
  to: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { orgId } = useStaff();
  const [result, setResult] = useState<{ created: Workout[]; skippedDates: string[] }>();
  const week = from !== to;
  const what = week ? `the week of ${formatCalendarDate(from)}` : formatCalendarDate(from);
  if (result) {
    const close = () => (onDone(), onClose());
    return (
      <Modal title="Copied" onClose={close}>
        <div className="space-y-4">
          <p className="text-sm">
            {result.created.length === 0
              ? 'Nothing was copied.'
              : `${result.created.length} ${result.created.length === 1 ? 'workout was' : 'workouts were'} added as ${result.created.length === 1 ? 'a draft' : 'drafts'}, up to ${formatCalendarDate(result.created.at(-1)!.date)}.`}
          </p>
          {result.skippedDates.length > 0 && (
            <Notice tone="warning">These days already had a workout, which was left as it is: {result.skippedDates.map(formatCalendarDate).join('; ')}.</Notice>
          )}
          <Button onClick={close}>Close</Button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={`Copy ${what}`} onClose={onClose}>
      <Form
        submit="Copy"
        busy="Copying…"
        onCancel={onClose}
        onSubmit={async (form) => {
          const first = text(form, 'first')!;
          const times = wholeNumber(form, 'times');
          if (!times || times > 52) return 'Enter how many weeks to fill, from 1 to 52.';
          const copied = await api.POST('/v1/orgs/{orgId}/workouts/copy', {
            params: { path: { orgId } },
            body: {
              fromProgramId: program.id,
              from,
              to,
              toProgramId: text(form, 'toProgramId')!,
              toDates: Array.from({ length: times }, (_, i) => addDays(first, 7 * i)),
            },
          });
          const message = failure(copied, 'Could not copy');
          if (message) return message;
          setResult(copied.data);
        }}
      >
        <Select label="To program" name="toProgramId" defaultValue={program.id}>
          {programOptions(programs)}
        </Select>
        <Field label={week ? 'Starting on' : 'To date'} name="first" type="date" required defaultValue={addDays(from, 7)} hint={week ? 'The first day of the week lands here, and the others follow.' : undefined} />
        <Field label="Weeks to fill" name="times" type="number" min={1} max={52} required defaultValue={1} hint="More than 1 repeats the copy every week." />
      </Form>
    </Modal>
  );
}

// Results in class --------------------------------------------------------------------

type Who = { id: string; firstName: string; lastName: string };

/** A row per person and a column per scored part, to enter a class's results quickly. */
export function ResultGrid({ workout, roster, sessionId, loadUnit }: { workout: Workout; roster: Who[]; sessionId?: string; loadUnit: LoadUnit }) {
  const { orgId } = useStaff();
  const [editing, setEditing] = useState<{ person: Who; part: WorkoutPart; result: PersonResult | null }>();
  const [made, setMade] = useState<{ person: Who; records: LoggedResult['records'] }>();
  const results = useLoad<PersonResult[]>(
    () => api.GET('/v1/orgs/{orgId}/workouts/{workoutId}/results', { params: { path: { orgId, workoutId: workout.id } } }),
    [orgId, workout.id],
  );
  const parts = workout.parts.filter((p) => p.scoring !== 'none');
  // A class shows its own roster; the workout's page shows everybody with a result.
  const extra = sessionId ? [] : (results.data ?? []).map((r) => r.person);
  const everyone = [...new Map([...roster, ...extra].map((p) => [p.id, p])).values()].sort((a, b) => fullName(a).localeCompare(fullName(b)));

  if (parts.length === 0) return <p className="text-sm text-muted">No part of this workout is scored.</p>;
  if (everyone.length === 0) return <EmptyState title={sessionId ? 'Nobody is booked yet' : 'No results yet'} />;
  return (
    <div className="space-y-4">
      {made && made.records.length > 0 && (
        <div>
          <p className="mb-1 text-sm font-medium">{fullName(made.person)}</p>
          <RecordNotice records={made.records} />
        </div>
      )}
      {results.error && <Notice tone="warning">{results.error}</Notice>}
      <Table
        caption="Results"
        head={
          <>
            <Th>Name</Th>
            {parts.map((p) => (
              <Th key={p.id}>{p.title}</Th>
            ))}
          </>
        }
      >
        {everyone.map((person) => (
          <tr key={person.id}>
            <Td className="font-medium">{fullName(person)}</Td>
            {parts.map((part) => {
              const result = results.data?.find((r) => r.person.id === person.id && r.partId === part.id) ?? null;
              return (
                <Td key={part.id}>
                  <button
                    type="button"
                    disabled={!results.data}
                    aria-label={`${fullName(person)}, ${part.title}: ${result ? `${formatScore(result.score)}, change` : 'log result'}`}
                    onClick={() => setEditing({ person, part, result })}
                    className="rounded-md px-2 py-1 text-left font-medium text-brand-ink hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand-ink"
                  >
                    {result ? formatScore(result.score) : 'Log'}
                  </button>
                  {result?.level && <span className="ml-1 text-xs text-muted">{result.level.name}</span>} {result?.private && <Badge tone="warn">Private</Badge>}
                </Td>
              );
            })}
          </tr>
        ))}
      </Table>
      {editing && (
        <Modal title={`${fullName(editing.person)}: ${editing.part.title}`} onClose={() => setEditing(undefined)}>
          <ResultForm
            forMember
            part={editing.part}
            loadUnit={loadUnit}
            result={editing.result}
            onCancel={() => setEditing(undefined)}
            onSave={(fields, requestId) =>
              editing.result
                ? api.PATCH('/v1/orgs/{orgId}/results/{resultId}', { params: { path: { orgId, resultId: editing.result.id } }, body: fields })
                : api.POST('/v1/orgs/{orgId}/workout-parts/{partId}/results', {
                    params: { path: { orgId, partId: editing.part.id } },
                    body: { ...fields, requestId, personId: editing.person.id, ...(sessionId ? { sessionId } : {}) },
                  })
            }
            onDelete={() => api.DELETE('/v1/orgs/{orgId}/results/{resultId}', { params: { path: { orgId, resultId: editing.result!.id } } })}
            onDone={(logged) => {
              setMade(logged && { person: editing.person, records: logged.records });
              setEditing(undefined);
              results.reload();
            }}
          />
        </Modal>
      )}
    </div>
  );
}

export function PersonSearch({ label, onPick }: { label: string; onPick: (person: Person) => void }) {
  const { orgId } = useStaff();
  const [q, setQ] = useState('');
  const search = useDebounced(q.trim());
  const people = useLoad<Person[]>(
    search.length >= 2 ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q: search, limit: 8 } } }) : null,
    [orgId, search],
  );
  const found = search.length >= 2 ? people.data : undefined;
  return (
    <div className="max-w-md space-y-2">
      <Field label={label} type="search" value={q} maxLength={100} placeholder="Type a name or email" onChange={(event) => setQ(event.target.value)} />
      {found?.length === 0 && <p className="text-sm text-muted">Nobody matches “{search}”.</p>}
      {found && found.length > 0 && (
        <ul aria-label="Search results" className="divide-y divide-border rounded-md border border-border">
          {found.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 truncate">{fullName(p)}</span>
              <Button
                small
                variant="secondary"
                onClick={() => {
                  onPick(p);
                  setQ('');
                }}
              >
                Add
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
