'use client';

import { DISTANCE_UNITS, describeRecord, describeScoring, formatPrescribedSets, formatScore, LOAD_UNITS, loadNumber, PART_KIND_LABELS, readDraft, startDraft } from '@openjim/training';
import type { LoadUnit, ScoreDraft } from '@openjim/training';
import { useState, type ReactNode } from 'react';
import { failure, newRequestId, type ApiResult, type Body, type Leaderboard, type LoggedResult, type Result, type WorkoutPart } from '@/lib/api';
import { formatTime, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { ActionButton, Badge, Button, Checkbox, EmptyState, Field, Form, LoadError, Loading, Notice, Select, Textarea } from '@/app/ui';
import { isOneOf } from './options';

type Load = { grams: number; unit: LoadUnit };

/** A part as it is read before class. `children` goes below it, such as the result of whoever reads it. */
export function PartView({ part, workingLoads, children }: { part: WorkoutPart; workingLoads?: Array<Load | null>; children?: ReactNode }) {
  return (
    <section aria-label={part.title} className="space-y-2 py-4 first:pt-0 last:pb-0">
      <div>
        <p className="text-xs font-medium tracking-wide text-muted uppercase">{PART_KIND_LABELS[part.kind]}</p>
        <h3 className="font-semibold break-words">{part.title}</h3>
        <p className="text-sm text-muted">
          {[part.movement?.name !== part.title && part.movement?.name, part.benchmark && `Benchmark: ${part.benchmark.name}`, part.scoring !== 'none' && describeScoring(part)].filter(Boolean).join(' · ')}
        </p>
      </div>
      {part.prescription.length > 0 && (
        <ul className="text-sm font-medium">
          {part.prescription.map((line, i) => (
            <li key={i}>{formatPrescribedSets(line, workingLoads?.[i])}</li>
          ))}
        </ul>
      )}
      {part.description && <p className="text-sm break-words whitespace-pre-wrap">{part.description}</p>}
      {part.levels.some((l) => l.description) && (
        <dl className="space-y-1 text-sm">
          {part.levels.map((l) => (
            <div key={l.levelId} className="flex gap-2">
              <dt className="shrink-0 font-medium">{l.name}</dt>
              <dd className="min-w-0 break-words whitespace-pre-wrap text-muted">{l.description ?? 'As agreed with your coach'}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
    </section>
  );
}

export function RecordNotice({ records }: { records: LoggedResult['records'] }) {
  if (records.length === 0) return null;
  const best = records.some((r) => r.kind === 'improved');
  return (
    <div role="status">
      <Notice tone={best ? 'success' : 'info'}>
        {records.map((r) => (
          <p key={`${r.name}:${r.reps}`} className={r.kind === 'improved' ? 'font-semibold' : ''}>
            {describeRecord(r)}
          </p>
        ))}
      </Notice>
    </div>
  );
}

// Entering a result -----------------------------------------------------------------

type ResultFields = Omit<Body<'/v1/my/orgs/{orgId}/workout-parts/{partId}/results', 'post'>, 'requestId'>;

export function ResultForm({
  part,
  loadUnit,
  workingLoads,
  result,
  onSave,
  onDelete,
  onDone,
  onCancel,
  forMember = false,
}: {
  part: WorkoutPart;
  loadUnit: LoadUnit;
  workingLoads?: Array<Load | null>;
  /** The result to change; without it a new one is logged. */
  result: Result | null;
  onSave: (fields: ResultFields, requestId: string) => Promise<ApiResult<LoggedResult>>;
  onDelete: () => Promise<ApiResult>;
  onDone: (logged?: LoggedResult) => void;
  onCancel: () => void;
  /** Whether a coach fills this in for somebody else. */
  forMember?: boolean;
}) {
  const [draft, setDraft] = useState(() => startDraft(part, loadUnit, result?.score));
  // One id per opened form, so that pressing save again after a lost answer does not log twice.
  const [requestId] = useState(newRequestId);
  return (
    <Form
      submit="Save result"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const read = readDraft(part.scoring, draft);
        if (read.error !== undefined) return read.error;
        const levelId = part.levels.length ? (text(form, 'levelId') ?? null) : null;
        if (part.levels.length && !levelId) return 'Choose a level.';
        const saved = await onSave(
          { score: read.score, levelId, note: String(form.get('note') ?? '').trim() || null, ...(forMember ? {} : { private: form.get('private') === 'on' }) },
          requestId,
        );
        const message = failure(saved, 'Could not save the result');
        if (message) return message;
        onDone(saved.data);
      }}
    >
      <ScoreFields part={part} draft={draft} onChange={(change) => setDraft((d) => ({ ...d, ...change }))} workingLoads={workingLoads} />
      {part.levels.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium">Level</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {part.levels.map((l) => (
              <label
                key={l.levelId}
                className="cursor-pointer rounded-md border border-border px-3 py-2 text-sm font-medium has-checked:border-brand-ink has-checked:bg-brand-soft has-checked:text-brand-ink has-focus-visible:outline-2 has-focus-visible:outline-brand-ink"
              >
                <input type="radio" name="levelId" value={l.levelId} defaultChecked={result?.level?.id === l.levelId} className="sr-only" />
                {l.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <Textarea label="Notes (optional)" name="note" rows={2} maxLength={2000} defaultValue={result?.note ?? ''} />
      {!forMember && (
        <Checkbox name="private" label="Keep private" hint="Only you and your coaches see it. It is left off the leaderboard." defaultChecked={result?.private} />
      )}
      {result && (
        <ActionButton
          variant="danger"
          confirm={{ title: 'Delete this result?', body: 'Records it made go back to the best of the remaining results.', action: 'Delete result' }}
          onAction={async () => {
            const message = failure(await onDelete(), 'Could not delete the result');
            if (message) return message;
            onDone();
          }}
        >
          Delete result
        </ActionButton>
      )}
    </Form>
  );
}

function ScoreFields({
  part,
  draft,
  onChange,
  workingLoads,
}: {
  part: WorkoutPart;
  draft: ScoreDraft;
  onChange: (change: Partial<ScoreDraft>) => void;
  workingLoads?: Array<Load | null>;
}) {
  const box = (key: 'minutes' | 'seconds' | 'repsLeft' | 'rounds' | 'reps' | 'calories' | 'distance', label: string, decimal = false) => (
    <Field label={label} inputMode={decimal ? 'decimal' : 'numeric'} autoComplete="off" value={draft[key]} onChange={(event) => onChange({ [key]: event.target.value })} />
  );
  switch (part.scoring) {
    case 'time':
      return (
        <div className="space-y-4">
          {draft.capped ? (
            box('repsLeft', 'Reps left (optional)')
          ) : (
            <div className="grid grid-cols-2 gap-4">
              {box('minutes', 'Minutes')}
              {box('seconds', 'Seconds', true)}
            </div>
          )}
          {part.timeCapSeconds !== null && <Checkbox label="Time ran out" checked={draft.capped} onChange={(event) => onChange({ capped: event.target.checked })} />}
        </div>
      );
    case 'rounds_reps':
      return (
        <div className="grid grid-cols-2 gap-4">
          {box('rounds', 'Full rounds')}
          {box('reps', 'Extra reps')}
        </div>
      );
    case 'load': {
      const setRow = (index: number, change: Partial<ScoreDraft['sets'][number]>) => onChange({ sets: draft.sets.map((s, i) => (i === index ? { ...s, ...change } : s)) });
      return (
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">Sets</legend>
          {draft.sets.map((set, i) => {
            const target = workingLoads?.[i];
            return (
              <div key={i} className="flex items-end gap-2">
                <div className="w-20 shrink-0">
                  <Field label="Reps" aria-label={`Set ${i + 1} reps`} inputMode="numeric" autoComplete="off" value={set.reps} onChange={(e) => setRow(i, { reps: e.target.value })} />
                </div>
                <div className="min-w-0 flex-1">
                  <Field
                    label={`Weight (${draft.loadUnit})`}
                    aria-label={`Set ${i + 1} weight in ${draft.loadUnit}`}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder={target?.unit === draft.loadUnit ? loadNumber(target.grams, target.unit) : undefined}
                    value={set.load}
                    onChange={(e) => setRow(i, { load: e.target.value })}
                  />
                </div>
                {draft.sets.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove set ${i + 1}`}
                    onClick={() => onChange({ sets: draft.sets.filter((_, n) => n !== i) })}
                    className="mb-1 rounded-md px-3 py-2 text-lg leading-none text-muted hover:bg-background"
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
          <div className="flex flex-wrap items-end justify-between gap-3">
            <Button small variant="secondary" disabled={draft.sets.length >= 50} onClick={() => onChange({ sets: [...draft.sets, { ...(draft.sets.at(-1) ?? { reps: '1', load: '' }) }] })}>
              Add set
            </Button>
            <div className="w-24">
              <Select label="Unit" value={draft.loadUnit} onChange={(e) => isOneOf(LOAD_UNITS, e.target.value) && onChange({ loadUnit: e.target.value })}>
                {LOAD_UNITS.map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </Select>
            </div>
          </div>
        </fieldset>
      );
    }
    case 'reps':
      return box('reps', 'Reps');
    case 'calories':
      return box('calories', 'Calories');
    case 'distance':
      return (
        <div className="grid grid-cols-2 gap-4">
          {box('distance', 'Distance', true)}
          <Select label="Unit" value={draft.distanceUnit} onChange={(e) => isOneOf(DISTANCE_UNITS, e.target.value) && onChange({ distanceUnit: e.target.value })}>
            {DISTANCE_UNITS.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </Select>
        </div>
      );
    case 'pass_fail':
      return (
        <Select label="Result" value={draft.passed ? 'yes' : 'no'} onChange={(e) => onChange({ passed: e.target.value === 'yes' })}>
          <option value="yes">Completed</option>
          <option value="no">Not completed</option>
        </Select>
      );
    case 'none':
      return null;
  }
}

// Leaderboard -----------------------------------------------------------------------

export type LeaderboardFilters = { levelId?: string; sessionId?: string; divisionId?: string };

export function LeaderboardView({ read, deps }: { read: (query: LeaderboardFilters) => Promise<ApiResult<Leaderboard>>; deps: readonly unknown[] }) {
  const [query, setQuery] = useState<LeaderboardFilters>({});
  const board = useLoad<Leaderboard>(() => read(query), [query, ...deps]);
  const { data } = board;
  if (!data) return board.error ? <LoadError error={board.error} onRetry={board.reload} /> : <Loading />;

  const filter = (key: keyof LeaderboardFilters, label: string, all: string, options: Array<{ id: string; name: string }>, atLeast: number) =>
    options.length >= atLeast && (
      <div className="min-w-32 flex-1 sm:max-w-48">
        <Select label={label} value={query[key] ?? ''} onChange={(event) => setQuery({ ...query, [key]: event.target.value || undefined })}>
          <option value="">{all}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </div>
    );
  const sessions = data.filters.sessions.map((s) => ({ id: s.id, name: `${formatTime(s.startsAt, s.timezone)} ${s.name}` }));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        {filter('levelId', 'Level', 'All levels', data.filters.levels, 2)}
        {filter('sessionId', 'Class', 'All classes', sessions, 1)}
        {filter('divisionId', 'Group', 'Everyone', data.filters.divisions, 1)}
      </div>
      {data.hidden && (
        <Notice>
          Your result, {formatScore(data.hidden.score)}
          {data.hidden.level && ` (${data.hidden.level.name})`}, is not listed because{' '}
          {data.hidden.reason === 'private' ? 'you marked it private' : 'you are not shown on leaderboards'}.
        </Notice>
      )}
      {data.entries.length === 0 ? (
        <EmptyState title="No results to show yet" />
      ) : (
        <ol aria-label={`Leaderboard for ${data.part.title}`} className={`divide-y divide-border ${board.loading ? 'opacity-60' : ''}`}>
          {data.entries.map((e) => (
            <li key={e.resultId} className={`flex items-center gap-3 px-2 py-2 text-sm ${e.isMe ? 'rounded-md bg-brand-soft font-semibold' : ''}`}>
              <span className="w-7 shrink-0 text-right text-muted tabular-nums">{e.rank}</span>
              <span className="min-w-0 flex-1 truncate">
                {e.name}
                {e.isMe && ' (you)'}
              </span>
              {e.level && <Badge>{e.level.name}</Badge>}
              <span className="shrink-0 tabular-nums">{formatScore(e.score)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
