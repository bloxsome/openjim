'use client';

import { PART_KIND_LABELS, PART_KINDS, SCORING_LABELS, SCORINGS, type PartKind, type Scoring } from '@openjim/training';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useId } from 'react';
import { newRequestId, type Benchmark, type Body, type Movement, type TrainingSettings, type WorkoutPart } from '@/lib/api';
import { Button, Checkbox, Field, Select, Textarea } from '@/app/ui';
import { isOneOf } from './options';

/** A part while it is being edited: text as typed, and a key that stays with it when parts are reordered. */
export interface PartDraft {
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

export function toDraft(part: WorkoutPart): PartDraft {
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

export const newPart = (kind: PartKind, settings: TrainingSettings): PartDraft => ({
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

/** A whole number as typed; null when left empty, NaN when it is anything else. */
const whole = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : value.trim() === '' ? null : NaN);

/** The sets and reps of a part, or undefined when a line is not in whole numbers. */
function prescriptionOf(part: PartDraft): PartInput['prescription'] | undefined {
  const prescription = [];
  for (const line of part.prescription) {
    const [sets, reps, percent] = [whole(line.sets), whole(line.reps), whole(line.percent)];
    if (!sets || !reps || Number.isNaN(percent) || percent === 0) return undefined;
    prescription.push({ sets, reps, percent });
  }
  return prescription;
}

/** What the API takes, or what is wrong with the part. */
export function toInput(part: PartDraft, movements: Movement[]): PartInput | string {
  const at = `“${part.title.trim() || 'Untitled part'}”`;
  if (!part.title.trim()) return 'Every part needs a title.';
  const minutes = whole(part.capMinutes);
  const seconds = whole(part.capSeconds);
  if (Number.isNaN(minutes) || Number.isNaN(seconds)) return `${at}: enter the time cap in whole minutes and seconds.`;
  const cap = (minutes ?? 0) * 60 + (seconds ?? 0);
  const repsPerRound = whole(part.repsPerRound);
  if (Number.isNaN(repsPerRound) || repsPerRound === 0) return `${at}: enter the reps in a round as a whole number.`;
  const name = part.movement.trim().toLowerCase();
  const movement = name ? movements.find((m) => m.name.toLowerCase() === name) : undefined;
  if (name && !movement) return `${at}: “${part.movement.trim()}” is not in your movements. Pick one from the list, or add it under Movements.`;
  const prescription = prescriptionOf(part);
  if (!prescription) return `${at}: enter sets, reps and any percentage as whole numbers.`;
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

function PartHeading({ position, onUp, onDown, onRemove }: { position: number; onUp: (() => void) | undefined; onDown: (() => void) | undefined; onRemove: () => void }) {
  return (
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
  );
}

type Prescription = PartDraft['prescription'];

function PrescriptionLines({ lines, onChange }: { lines: Prescription; onChange: (lines: Prescription) => void }) {
  const edit = (index: number, fields: Partial<Prescription[number]>) => onChange(lines.map((p, i) => (i === index ? { ...p, ...fields } : p)));
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Sets and reps (optional)</legend>
      {lines.map((p, i) => (
        <div key={i} className="flex items-end gap-2">
          <div className="min-w-0 flex-1 sm:max-w-28">
            <Field label="Sets" inputMode="numeric" value={p.sets} onChange={(e) => edit(i, { sets: e.target.value })} />
          </div>
          <div className="min-w-0 flex-1 sm:max-w-28">
            <Field label="Reps" inputMode="numeric" value={p.reps} onChange={(e) => edit(i, { reps: e.target.value })} />
          </div>
          <div className="min-w-0 flex-1 sm:max-w-28">
            <Field label="% of max" inputMode="numeric" value={p.percent} onChange={(e) => edit(i, { percent: e.target.value })} />
          </div>
          <button
            type="button"
            aria-label={`Remove line ${i + 1}`}
            onClick={() => onChange(lines.filter((_, n) => n !== i))}
            className="mb-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-sunken hover:text-text coarse:h-11 coarse:w-11"
          >
            <X aria-hidden size={18} strokeWidth={1.75} />
          </button>
        </div>
      ))}
      <Button small variant="secondary" disabled={lines.length >= 20} onClick={() => onChange([...lines, lines.at(-1) ?? { sets: '5', reps: '5', percent: '' }])}>
        Add a line
      </Button>
    </fieldset>
  );
}

/** Which of the gym's levels a part offers, and what each means for it. */
function LevelChoices({ levels, chosen, onChange }: { levels: TrainingSettings['levels']; chosen: PartDraft['levels']; onChange: (chosen: PartDraft['levels']) => void }) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">Levels members can choose</legend>
      {levels.map((level) => {
        const on = level.id in chosen;
        return (
          <div key={level.id} className="space-y-1">
            <Checkbox
              label={level.name}
              checked={on}
              onChange={(e) => {
                const { [level.id]: _, ...rest } = chosen;
                onChange(e.target.checked ? { ...chosen, [level.id]: '' } : rest);
              }}
            />
            {on && (
              <div className="pl-6">
                <Field
                  label={`${level.name} means`}
                  placeholder="Weights or changes at this level"
                  maxLength={500}
                  value={chosen[level.id]}
                  onChange={(e) => onChange({ ...chosen, [level.id]: e.target.value })}
                />
              </div>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

function BenchmarkChoice({ benchmarks, value, onChange, onName }: { benchmarks: Benchmark[]; value: string; onChange: (id: string) => void; onName: () => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1 sm:max-w-xs">
        <Select label="Benchmark (optional)" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Not a benchmark</option>
          {benchmarks.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      </div>
      {!value && (
        <Button variant="secondary" onClick={onName}>
          Make this a benchmark
        </Button>
      )}
    </div>
  );
}

export function PartEditor({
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
    <section aria-label={`Part ${position}: ${part.title}`} className="rounded-xl border border-border bg-surface p-4 sm:p-6">
      <PartHeading position={position} onUp={onUp} onDown={onDown} onRemove={onRemove} />
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Select label="Kind" value={part.kind} onChange={(e) => isOneOf(PART_KINDS, e.target.value) && onChange({ kind: e.target.value })}>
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
            onChange={(e) => isOneOf(SCORINGS, e.target.value) && onChange({ scoring: e.target.value, benchmarkId: '' })}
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
        <PrescriptionLines lines={part.prescription} onChange={(prescription) => onChange({ prescription })} />
        {scored && <LevelChoices levels={settings.levels} chosen={part.levels} onChange={(levels) => onChange({ levels })} />}
        {scored && <BenchmarkChoice benchmarks={benchmarks} value={part.benchmarkId} onChange={chooseBenchmark} onName={onName} />}
        {part.benchmarkId && <p className="text-xs text-muted">Members can compare their results each time this benchmark comes back.</p>}
      </div>
    </section>
  );
}
