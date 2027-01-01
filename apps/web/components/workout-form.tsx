'use client';

import { PART_KIND_LABELS, PART_KINDS, SCORING_LABELS } from '@openjim/training';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, failure, type Benchmark, type Movement, type Program, type TrainingSettings, type Workout } from '@/lib/api';
import { text } from '@/lib/format';
import { useUnsavedWarning } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, Field, Form, Modal, Notice, Select, Textarea } from '@/app/ui';
import { newPart, PartEditor, toDraft, toInput, type PartDraft } from './workout-part';
import { programOptions } from './training-lists';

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
        <NameBenchmark
          part={naming}
          onClose={() => setNaming(undefined)}
          onCreated={(benchmark) => {
            setKnown((all) => [...all, benchmark]);
            edit(naming.key, { benchmarkId: benchmark.id });
            setNaming(undefined);
          }}
        />
      )}
    </div>
  );
}

/** Asks for the name of a new benchmark that is scored like this part. */
function NameBenchmark({ part, onClose, onCreated }: { part: PartDraft; onClose: () => void; onCreated: (benchmark: Benchmark) => void }) {
  const { orgId } = useStaff();
  return (
    <Modal title="Make this a benchmark" onClose={onClose}>
      <Form
        submit="Create benchmark"
        onCancel={onClose}
        onSubmit={async (form) => {
          const { scoring } = part;
          if (scoring === 'none') return 'A benchmark needs a score.';
          const result = await api.POST('/v1/orgs/{orgId}/benchmarks', { params: { path: { orgId } }, body: { name: text(form, 'name') ?? '', scoring } });
          const message = failure(result, 'Could not create the benchmark');
          if (message) return message;
          onCreated(result.data!);
        }}
      >
        <Field label="Name" name="name" required maxLength={80} defaultValue={part.title} hint={`Scored by: ${SCORING_LABELS[part.scoring].toLowerCase()}. This cannot change later.`} />
      </Form>
    </Modal>
  );
}
