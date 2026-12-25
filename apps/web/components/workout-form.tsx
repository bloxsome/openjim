'use client';

import { PART_KIND_LABELS, PART_KINDS, SCORING_LABELS, SCORINGS, type PartKind, type Scoring } from '@openjim/training';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { api, failure, newRequestId, type Benchmark, type Body, type Movement, type Program, type TrainingSettings, type Workout, type WorkoutPart } from '@/lib/api';
import { text } from '@/lib/format';
import { useUnsavedWarning } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, Checkbox, Field, Form, Modal, Notice, Select, Textarea } from '@/app/ui';
import { programOptions } from './workouts';

/** A part while it is being edited: text as typed, and a key that stays with it when parts are reordered. */
interface PartDraft {
  key: string;
  id?: string;
  kind: PartKind;
  title: string;
  description: string;
  scoring: Scoring;
  capMinutes: string;
  capSeconds: string;
  repsPerRound: string;
  movement: string;
  benchmarkId: string;
  prescription: Array<{ sets: string; reps: string; percent: string }>;
  /** Level id to its description; a level that is not a key is not offered. */
  levels: Record<string, string>;
}

const MEASURE_SCORING: Record<Movement['measure'], Scoring> = { load: 'load', reps: 'reps', distance: 'distance', time: 'time', calories: 'calories' };

function toDraft(part: WorkoutPart): PartDraft {
  const cap = part.timeCapSeconds;
  return {
    key: newRequestId(),
    id: part.id,
    kind: part.kind,
    title: part.title,
    description: part.description ?? '',
    scoring: part.scoring,
    capMinutes: cap === null ? '' : String(Math.floor(cap / 60)),
    capSeconds: cap === null || cap % 60 === 0 ? '' : String(cap % 60),
    repsPerRound: part.repsPerRound === null ? '' : String(part.repsPerRound),
    movement: part.movement?.name ?? '',
    benchmarkId: part.benchmark?.id ?? '',
    prescription: part.prescription.map((p) => ({ sets: String(p.sets), reps: String(p.reps), percent: p.percent === null ? '' : String(p.percent) })),
    levels: Object.fromEntries(part.levels.map((l) => [l.levelId, l.description ?? ''])),
  };
}

const newPart = (kind: PartKind, settings: TrainingSettings): PartDraft => ({
  key: newRequestId(),
  kind,
  title: PART_KIND_LABELS[kind],
  description: '',
  scoring: kind === 'conditioning' ? 'time' : kind === 'strength' ? 'load' : 'none',
  capMinutes: '',
  capSeconds: '',
  repsPerRound: '',
  movement: '',
  benchmarkId: '',
  prescription: [],
  levels: kind === 'conditioning' ? Object.fromEntries(settings.levels.map((l) => [l.id, ''])) : {},
});

type PartInput = Body<'/v1/orgs/{orgId}/workouts', 'post'>['parts'][number];

/** What the API takes, or what is wrong with the part. */
function toInput(part: PartDraft, movements: Movement[]): PartInput | string {
  const at = `“${part.title.trim() || 'Untitled part'}”`;
  if (!part.title.trim()) return 'Every part needs a title.';
  const whole = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : value.trim() === '' ? null : NaN);
  const minutes = whole(part.capMinutes);
  const seconds = whole(part.capSeconds);
  if (Number.isNaN(minutes) || Number.isNaN(seconds)) return `${at}: enter the time cap in whole minutes and seconds.`;
  const cap = (minutes ?? 0) * 60 + (seconds ?? 0);
  const repsPerRound = whole(part.repsPerRound);
  if (Number.isNaN(repsPerRound) || repsPerRound === 0) return `${at}: enter the reps in a round as a whole number.`;
  const name = part.movement.trim().toLowerCase();
  const movement = name ? movements.find((m) => m.name.toLowerCase() === name) : undefined;
  if (name && !movement) return `${at}: “${part.movement.trim()}” is not in your movements. Pick one from the list, or add it under Movements.`;
  const prescription = [];
  for (const line of part.prescription) {
    const [sets, reps, percent] = [whole(line.sets), whole(line.reps), whole(line.percent)];
    if (!sets || !reps || Number.isNaN(percent) || percent === 0) return `${at}: enter sets, reps and any percentage as whole numbers.`;
    prescription.push({ sets, reps, percent });
  }
  return {
    ...(part.id ? { id: part.id } : {}),
    kind: part.kind,
    title: part.title.trim(),
    description: part.description.trim() || null,
    scoring: part.scoring,
    timeCapSeconds: part.scoring === 'time' && cap > 0 ? cap : null,
    repsPerRound: part.scoring === 'rounds_reps' ? repsPerRound : null,
    prescription,
    movementId: movement?.id ?? null,
    benchmarkId: part.scoring === 'none' ? null : part.benchmarkId || null,
    levels: part.scoring === 'none' ? [] : Object.entries(part.levels).map(([levelId, description]) => ({ levelId, description: description.trim() || null })),
  };
}

export function WorkoutForm({
  workout,
  programs,
  movements,
  benchmarks,
  settings,
  start,
}: {
  /** The workout to change; without it a new one is made at `start`. */
  workout?: Workout;
  programs: Program[];
  movements: Movement[];
  benchmarks: Benchmark[];
  settings: TrainingSettings;
  start: { programId: string; date: string };
}) {
  const { orgId } = useStaff();
  const router = useRouter();
  const [parts, setParts] = useState<PartDraft[]>(() => workout?.parts.map(toDraft) ?? []);
  const [known, setKnown] = useState(benchmarks);
  const [naming, setNaming] = useState<PartDraft>();
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const leave = () => router.push(workout ? `/workouts/${workout.id}` : '/workouts');
  useUnsavedWarning(dirty, 'Leave without saving this workout?');

  const change = (next: PartDraft[]) => {
    setDirty(true);
    setParts(next);
  };
  const edit = (key: string, fields: Partial<PartDraft>) => change(parts.map((p) => (p.key === key ? { ...p, ...fields } : p)));
  const move = (index: number, by: number) => {
    const next = [...parts];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    change(next);
  };

  return (
    <div onChange={() => setDirty(true)}>
      <Form
        submit="Save workout"
        className="space-y-6"
        onCancel={() => {
          if (dirty) setLeaving(true);
          else leave();
        }}
        onSubmit={async (form) => {
          const inputs = [];
          for (const part of parts) {
            const input = toInput(part, movements);
            if (typeof input === 'string') return input;
            inputs.push(input);
          }
          const body = {
            programId: text(form, 'programId')!,
            date: text(form, 'date')!,
            title: text(form, 'title') ?? '',
            description: text(form, 'description') ?? null,
            coachNotes: text(form, 'coachNotes') ?? null,
            parts: inputs,
          };
          const result = workout
            ? await api.PUT('/v1/orgs/{orgId}/workouts/{workoutId}', { params: { path: { orgId, workoutId: workout.id } }, body: { ...body, updatedAt: workout.updatedAt } })
            : await api.POST('/v1/orgs/{orgId}/workouts', { params: { path: { orgId } }, body });
          const message = failure(result, 'Could not save the workout');
          if (message) return message;
          setDirty(false);
          router.push(`/workouts/${result.data!.id}`);
        }}
      >
        <Card>
          <div className="space-y-4">
            <Field label="Title" name="title" required maxLength={120} defaultValue={workout?.title} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Select label="Program" name="programId" defaultValue={start.programId}>
                {programOptions(programs, start.programId)}
              </Select>
              <Field label="Date" name="date" type="date" required defaultValue={start.date} />
            </div>
            <Textarea label="Description (optional)" name="description" rows={2} maxLength={5000} defaultValue={workout?.description ?? ''} />
            <Textarea label="Coach notes (optional)" name="coachNotes" rows={2} maxLength={5000} defaultValue={workout?.coachNotes ?? ''} hint="Only staff see these." />
          </div>
        </Card>
        {workout?.visible && <Notice tone="warning">Members can already see this workout. Changes show as soon as you save.</Notice>}
        {parts.map((part, i) => (
          <PartEditor
            key={part.key}
            part={part}
            position={i + 1}
            movements={movements}
            benchmarks={known}
            settings={settings}
            onName={() => setNaming(part)}
            onChange={(fields) => edit(part.key, fields)}
            onUp={i > 0 ? () => move(i, -1) : undefined}
            onDown={i < parts.length - 1 ? () => move(i, 1) : undefined}
            onRemove={() => change(parts.filter((p) => p.key !== part.key))}
          />
        ))}
        <div>
          <p className="mb-2 text-sm font-medium">Add a part</p>
          <div className="flex flex-wrap gap-2">
            {PART_KINDS.map((kind) => (
              <Button key={kind} small variant="secondary" disabled={parts.length >= 20} onClick={() => change([...parts, newPart(kind, settings)])}>
                {PART_KIND_LABELS[kind]}
              </Button>
            ))}
          </div>
        </div>
      </Form>
      {leaving && (
        <Modal title="Leave without saving this workout?" onClose={() => setLeaving(false)}>
          <div className="space-y-4">
            <p className="text-sm">What you changed here is lost if you leave now.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="danger" onClick={leave}>
                Leave without saving
              </Button>
              <Button variant="secondary" onClick={() => setLeaving(false)}>
                Keep editing
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {/* Outside the form above, as a form cannot hold another. */}
      {naming && (
        <Modal title="Make this a benchmark" onClose={() => setNaming(undefined)}>
          <Form
            submit="Create benchmark"
            onCancel={() => setNaming(undefined)}
            onSubmit={async (form) => {
              const { scoring } = naming;
              if (scoring === 'none') return 'A benchmark needs a score.';
              const result = await api.POST('/v1/orgs/{orgId}/benchmarks', { params: { path: { orgId } }, body: { name: text(form, 'name') ?? '', scoring } });
              const message = failure(result, 'Could not create the benchmark');
              if (message) return message;
              setKnown((all) => [...all, result.data!]);
              edit(naming.key, { benchmarkId: result.data!.id });
              setNaming(undefined);
            }}
          >
            <Field
              label="Name"
              name="name"
              required
              maxLength={80}
              defaultValue={naming.title}
              hint={`Scored by: ${SCORING_LABELS[naming.scoring].toLowerCase()}. This cannot change later.`}
            />
          </Form>
        </Modal>
      )}
    </div>
  );
}

function PartEditor({
  part,
  position,
  movements,
  benchmarks,
  settings,
  onName,
  onChange,
  onUp,
  onDown,
  onRemove,
}: {
  part: PartDraft;
  position: number;
  movements: Movement[];
  benchmarks: Benchmark[];
  settings: TrainingSettings;
  /** Asks for the name of a new benchmark made from this part. */
  onName: () => void;
  onChange: (fields: Partial<PartDraft>) => void;
  onUp: (() => void) | undefined;
  onDown: (() => void) | undefined;
  onRemove: () => void;
}) {
  const listId = useId();
  const scored = part.scoring !== 'none';
  const line = (index: number, fields: Partial<PartDraft['prescription'][number]>) =>
    onChange({ prescription: part.prescription.map((p, i) => (i === index ? { ...p, ...fields } : p)) });

  function chooseMovement(name: string) {
    const movement = movements.find((m) => m.name.toLowerCase() === name.trim().toLowerCase());
    // A strength part named after its kind is better named after what is lifted.
    const title = movement && part.title === PART_KIND_LABELS[part.kind] ? { title: movement.name } : {};
    const scoring = movement && !part.benchmarkId && !part.id && part.kind === 'strength' ? { scoring: MEASURE_SCORING[movement.measure] } : {};
    onChange({ movement: name, ...title, ...scoring });
  }

  function chooseBenchmark(id: string) {
    const benchmark = benchmarks.find((b) => b.id === id);
    if (!benchmark) return onChange({ benchmarkId: '' });
    if (!benchmark.latest) return onChange({ benchmarkId: id, scoring: benchmark.scoring });
    // Repeating a benchmark means the same workout, so start from how it was done last time. Retired levels stay behind.
    const last = toDraft(benchmark.latest);
    const levels = Object.fromEntries(Object.entries(last.levels).filter(([levelId]) => settings.levels.some((l) => l.id === levelId)));
    onChange({ ...last, key: part.key, id: part.id, levels });
  }

  return (
    <section aria-label={`Part ${position}: ${part.title}`} className="rounded-card border border-border bg-surface p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg">Part {position}</h2>
        <div className="flex gap-2">
          <Button small variant="secondary" disabled={!onUp} onClick={onUp} aria-label={`Move part ${position} up`}>
            <ArrowUp aria-hidden size={16} strokeWidth={1.75} />
          </Button>
          <Button small variant="secondary" disabled={!onDown} onClick={onDown} aria-label={`Move part ${position} down`}>
            <ArrowDown aria-hidden size={16} strokeWidth={1.75} />
          </Button>
          <Button small variant="danger" onClick={onRemove} aria-label={`Remove part ${position}`}>
            Remove
          </Button>
        </div>
      </div>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Select label="Kind" value={part.kind} onChange={(e) => onChange({ kind: e.target.value as PartKind })}>
            {PART_KINDS.map((k) => (
              <option key={k} value={k}>
                {PART_KIND_LABELS[k]}
              </option>
            ))}
          </Select>
          <div className="sm:col-span-2">
            <Field label="Part title" value={part.title} maxLength={120} onChange={(e) => onChange({ title: e.target.value })} />
          </div>
        </div>
        <Textarea label="What to do" rows={4} maxLength={5000} value={part.description} onChange={(e) => onChange({ description: e.target.value })} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Scored by"
            value={part.scoring}
            onChange={(e) => onChange({ scoring: e.target.value as Scoring, benchmarkId: '' })}
            hint={part.benchmarkId ? 'Changing this takes the part off the benchmark.' : undefined}
          >
            {SCORINGS.map((s) => (
              <option key={s} value={s}>
                {SCORING_LABELS[s]}
              </option>
            ))}
          </Select>
          <div>
            <Field
              label="Movement (optional)"
              list={listId}
              autoComplete="off"
              value={part.movement}
              onChange={(e) => chooseMovement(e.target.value)}
              hint={part.scoring === 'load' ? 'Needed for personal records and percentages.' : 'Type to search.'}
            />
            <datalist id={listId}>
              {movements
                .filter((m) => m.active)
                .map((m) => (
                  <option key={m.id} value={m.name} />
                ))}
            </datalist>
          </div>
        </div>
        {part.scoring === 'time' && (
          <fieldset>
            <legend className="text-sm font-medium">Time cap (optional)</legend>
            <div className="grid max-w-xs grid-cols-2 gap-4">
              <Field label="Minutes" inputMode="numeric" value={part.capMinutes} onChange={(e) => onChange({ capMinutes: e.target.value })} />
              <Field label="Seconds" inputMode="numeric" value={part.capSeconds} onChange={(e) => onChange({ capSeconds: e.target.value })} />
            </div>
          </fieldset>
        )}
        {part.scoring === 'rounds_reps' && (
          <div className="max-w-xs">
            <Field
              label="Reps in one round (optional)"
              inputMode="numeric"
              value={part.repsPerRound}
              onChange={(e) => onChange({ repsPerRound: e.target.value })}
              hint="Catches typing mistakes, and lets benchmarks be charted."
            />
          </div>
        )}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Sets and reps (optional)</legend>
          {part.prescription.map((p, i) => (
            <div key={i} className="flex items-end gap-2">
              <div className="min-w-0 flex-1 sm:max-w-28">
                <Field label="Sets" inputMode="numeric" value={p.sets} onChange={(e) => line(i, { sets: e.target.value })} />
              </div>
              <div className="min-w-0 flex-1 sm:max-w-28">
                <Field label="Reps" inputMode="numeric" value={p.reps} onChange={(e) => line(i, { reps: e.target.value })} />
              </div>
              <div className="min-w-0 flex-1 sm:max-w-28">
                <Field label="% of max" inputMode="numeric" value={p.percent} onChange={(e) => line(i, { percent: e.target.value })} />
              </div>
              <button
                type="button"
                aria-label={`Remove line ${i + 1}`}
                onClick={() => onChange({ prescription: part.prescription.filter((_, n) => n !== i) })}
                className="mb-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-control text-muted transition-colors hover:bg-sunken hover:text-text coarse:h-11 coarse:w-11"
              >
                <X aria-hidden size={18} strokeWidth={1.75} />
              </button>
            </div>
          ))}
          <Button
            small
            variant="secondary"
            disabled={part.prescription.length >= 20}
            onClick={() => onChange({ prescription: [...part.prescription, part.prescription.at(-1) ?? { sets: '5', reps: '5', percent: '' }] })}
          >
            Add a line
          </Button>
        </fieldset>
        {scored && (
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Levels members can choose</legend>
            {settings.levels.map((level) => {
              const on = level.id in part.levels;
              return (
                <div key={level.id} className="space-y-1">
                  <Checkbox
                    label={level.name}
                    checked={on}
                    onChange={(e) => {
                      const { [level.id]: _, ...rest } = part.levels;
                      onChange({ levels: e.target.checked ? { ...part.levels, [level.id]: '' } : rest });
                    }}
                  />
                  {on && (
                    <div className="pl-6">
                      <Field
                        label={`${level.name} means`}
                        placeholder="Weights or changes at this level"
                        maxLength={500}
                        value={part.levels[level.id]}
                        onChange={(e) => onChange({ levels: { ...part.levels, [level.id]: e.target.value } })}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </fieldset>
        )}
        {scored && (
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 sm:max-w-xs">
              <Select label="Benchmark (optional)" value={part.benchmarkId} onChange={(e) => chooseBenchmark(e.target.value)}>
                <option value="">Not a benchmark</option>
                {benchmarks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </div>
            {!part.benchmarkId && (
              <Button variant="secondary" onClick={onName}>
                Make this a benchmark
              </Button>
            )}
          </div>
        )}
        {part.benchmarkId && <p className="text-xs text-muted">Members can compare their results each time this benchmark comes back.</p>}
      </div>
    </section>
  );
}
