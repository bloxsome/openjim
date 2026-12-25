'use client';

import { benchmarkChart, formatLoad, formatOneRepMax, formatScore, LOAD_UNITS, liftChart, loadNumber, parseDecimal, parseLoad, roundToPlates, type LoadUnit } from '@openjim/training';
import { useState } from 'react';
import {
  api,
  failure,
  newRequestId,
  type ApiResult,
  type BenchmarkHistory,
  type LoggedResult,
  type MovementHistory,
  type PersonalRecords,
  type ResultHistory,
} from '@/lib/api';
import { formatCalendarDate, text } from '@/lib/format';
import { useLoad, useNewest } from '@/lib/hooks';
import { ActionButton, Badge, Button, Card, EmptyState, Field, Form, LoadError, Loading, Modal, Select, Table, Td, Th } from '@/app/ui';
import { isOneOf } from './options';
import { ProgressChart } from './progress-chart';
import { RecordNotice } from './training';

export interface RecordsSource {
  records: () => Promise<ApiResult<PersonalRecords>>;
  movement: (movementId: string) => Promise<ApiResult<MovementHistory>>;
  benchmark: (benchmarkId: string) => Promise<ApiResult<BenchmarkHistory>>;
  results: (limit: number, offset: number) => Promise<ApiResult<ResultHistory[]>>;
  /** Only members add and delete lifts themselves. */
  own?: { orgId: string; today: string; loadUnit: LoadUnit };
}

/** One person's records and log, for themselves or for a coach. `of` identifies whose. */
export function RecordsView({ of, source }: { of: string; source: RecordsSource }) {
  const [open, setOpen] = useState<{ kind: 'movement' | 'benchmark'; id: string }>();
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState<LoggedResult['records']>([]);
  const records = useLoad<PersonalRecords>(source.records, [of]);
  const stopAdding = () => {
    setAdding(false);
    records.reload();
  };
  const { data } = records;

  if (open) {
    const back = () => {
      setOpen(undefined);
      records.reload();
    };
    return (
      <div className="space-y-4">
        <Button small variant="ghost" onClick={back}>
          ← All records
        </Button>
        {open.kind === 'movement' ? <MovementRecords of={of} movementId={open.id} source={source} /> : <BenchmarkRecords of={of} benchmarkId={open.id} source={source} />}
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <RecordNotice records={made} />
      <Card
        title="Lifts"
        actions={
          source.own && (
            <Button small variant="secondary" onClick={() => setAdding(true)}>
              Add a lift
            </Button>
          )
        }
      >
        <LoadError error={records.error} onRetry={records.reload} />
        {!data && !records.error && <Loading />}
        {data?.movements.length === 0 && (
          <EmptyState title="No lifts yet">Weights logged in a workout’s lifting parts count here{source.own ? ', and so do lifts added by hand' : ''}.</EmptyState>
        )}
        {data && data.movements.length > 0 && (
          <ul className="divide-y divide-border">
            {data.movements.map(({ movement, oneRepMax }) => (
              <li key={movement.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <button type="button" onClick={() => setOpen({ kind: 'movement', id: movement.id })} className="min-w-0 text-left font-medium break-words text-brand-ink underline">
                  {movement.name}
                </button>
                <span className="shrink-0 text-right">
                  <span className="font-semibold">{formatOneRepMax(oneRepMax)}</span>
                  <span className="block text-xs text-muted">{oneRepMax.estimatedFrom ? 'Estimated 1-rep max' : '1-rep max'}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Benchmarks">
        {!data && !records.error && <Loading />}
        {data?.benchmarks.length === 0 && <EmptyState title="No benchmarks yet">Workouts your gym repeats to measure progress show up here once logged.</EmptyState>}
        {data && data.benchmarks.length > 0 && (
          <ul className="divide-y divide-border">
            {data.benchmarks.map(({ benchmark, best, attempts }) => (
              <li key={benchmark.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <button type="button" onClick={() => setOpen({ kind: 'benchmark', id: benchmark.id })} className="min-w-0 text-left font-medium break-words text-brand-ink underline">
                  {benchmark.name}
                </button>
                <span className="shrink-0 text-right">
                  <span className="font-semibold">{formatScore(best.score)}</span>
                  <span className="block text-xs text-muted">{[best.level?.name, `${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`].filter(Boolean).join(' · ')}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ResultLog of={of} source={source} />
      {adding && source.own && (
        <Modal title="Add a lift" onClose={stopAdding}>
          <AddLiftForm
            own={source.own}
            onCancel={stopAdding}
            onDone={(next) => {
              setAdding(false);
              setMade(next);
              records.reload();
            }}
          />
        </Modal>
      )}
    </div>
  );
}

function MovementRecords({ of, movementId, source }: { of: string; movementId: string; source: RecordsSource }) {
  const history = useLoad<MovementHistory>(() => source.movement(movementId), [of, movementId]);
  const [reps, setReps] = useState(1);
  const { data } = history;
  if (!data) return history.error ? <LoadError error={history.error} onRetry={history.reload} /> : <Loading />;
  const max = data.oneRepMax;
  if (!max) return <EmptyState title={`No ${data.movement.name} logged`} />;
  const chart = liftChart(data.lifts, reps);
  return (
    <>
      <LoadError error={history.error} onRetry={history.reload} />
      <Card title={data.movement.name}>
        <p className="text-3xl font-semibold">{formatOneRepMax(max)}</p>
        <p className="mb-6 text-sm text-muted">
          {max.estimatedFrom ? `1-rep max, estimated from ${formatLoad(max.estimatedFrom)} × ${max.estimatedFrom.reps}` : '1-rep max'}
        </p>
        <div className="grid gap-6 sm:grid-cols-2">
          <section aria-label="Best weights">
            <h3 className="mb-1 text-sm font-semibold">Best weights</h3>
            <ul className="divide-y divide-border text-sm">
              {data.maxes.map((m) => (
                <li key={m.reps} className="flex justify-between gap-3 py-1.5">
                  <span>{m.reps === 1 ? '1 rep' : `${m.reps} reps`}</span>
                  <span className="text-right">
                    <span className="font-medium">{formatLoad(m.lift)}</span> <span className="text-muted">{formatCalendarDate(m.lift.on)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <Percentages max={max} />
        </div>
      </Card>
      <Card>
        {data.maxes.length > 1 && (
          <div className="mb-4 w-40">
            <Select label="Reps, at least" value={String(reps)} onChange={(event) => setReps(Number(event.target.value))}>
              {[...new Set([1, ...data.maxes.map((m) => m.reps)])].map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
          </div>
        )}
        <ProgressChart chart={chart} title="Heaviest set per day" />
      </Card>
      <Card title="Every set">
        <ul className="divide-y divide-border text-sm">
          {data.lifts.map((lift, i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">
                  {formatLoad(lift)} × {lift.reps}
                </span>
                <span className="block text-muted">
                  {formatCalendarDate(lift.on)} · {lift.workoutTitle ?? 'Added by hand'}
                </span>
              </span>
              {source.own && lift.manualLiftId && (
                <ActionButton
                  variant="danger"
                  confirm={{ title: 'Delete this lift?', body: `${formatLoad(lift)} × ${lift.reps} no longer counts towards your records.`, action: 'Delete lift' }}
                  onAction={async () => {
                    const { orgId } = source.own!;
                    const message = failure(await api.DELETE('/v1/my/orgs/{orgId}/lifts/{liftId}', { params: { path: { orgId, liftId: lift.manualLiftId! } } }), 'Could not delete the lift');
                    if (message) return message;
                    history.reload();
                  }}
                >
                  Delete
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

function Percentages({ max }: { max: { grams: number; unit: LoadUnit } }) {
  const [custom, setCustom] = useState('');
  const load = (percent: number) => formatLoad({ grams: roundToPlates((max.grams * percent) / 100, max.unit), unit: max.unit });
  const typed = parseDecimal(custom, 1);
  return (
    <section aria-label="Percentages">
      <h3 className="mb-1 text-sm font-semibold">Percentages, rounded to plates</h3>
      <ul className="grid grid-cols-2 gap-x-6 text-sm">
        {[95, 90, 85, 80, 75, 70, 65, 60, 55, 50].map((p) => (
          <li key={p} className="flex justify-between border-b border-border py-1.5">
            <span className="text-muted">{p}%</span>
            <span className="font-medium">{load(p)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-end gap-3">
        <div className="w-44">
          <Field label="Another percentage" inputMode="decimal" autoComplete="off" value={custom} onChange={(event) => setCustom(event.target.value)} />
        </div>
        <output className="pb-2.5 font-medium">{typed !== null && typed > 0 && typed <= 200 ? load(typed) : ''}</output>
      </div>
    </section>
  );
}

function BenchmarkRecords({ of, benchmarkId, source }: { of: string; benchmarkId: string; source: RecordsSource }) {
  const history = useLoad<BenchmarkHistory>(() => source.benchmark(benchmarkId), [of, benchmarkId]);
  const { data } = history;
  if (!data) return history.error ? <LoadError error={history.error} onRetry={history.reload} /> : <Loading />;
  if (!data.best) return <EmptyState title={`No ${data.benchmark.name} logged`} />;
  const chart = benchmarkChart(data.attempts, data.repsPerRound);
  return (
    <>
      <Card title={data.benchmark.name}>
        <p className="text-3xl font-semibold">{formatScore(data.best.score)}</p>
        <p className="text-sm text-muted">{['Best', data.best.level?.name, formatCalendarDate(data.best.on)].filter(Boolean).join(' · ')}</p>
      </Card>
      {chart.points.length > 0 && (
        <Card>
          <ProgressChart chart={chart} title={chart.kind === 'time' ? 'Finishing time, lower is better' : 'Every attempt'} />
        </Card>
      )}
      <Card title="Every attempt">
        <ul className="divide-y divide-border text-sm">
          {data.attempts.map((a) => (
            <li key={a.resultId} className="py-2">
              <span className="font-medium">{formatScore(a.score)}</span> {a.level && <Badge>{a.level.name}</Badge>}{' '}
              {a.resultId === data.best!.resultId && <Badge tone="good">Best</Badge>}
              <span className="block text-muted">{formatCalendarDate(a.on)}</span>
              {a.note && <span className="block break-words whitespace-pre-wrap">{a.note}</span>}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

function ResultLog({ of, source }: { of: string; source: RecordsSource }) {
  const log = useNewest(
    async (limit, offset) => {
      // The API returns at most 100 at once.
      const found = [];
      for (let at = 0; at < limit; at += 100) {
        const page = await source.results(Math.min(100, limit - at), offset + at);
        if (!page.data) return { response: page.response, error: page.error };
        found.push(...page.data.map((r) => ({ ...r, id: r.result.id })));
        if (page.data.length < 100 || at + 100 >= limit) return { data: found, response: page.response };
      }
      throw new Error('limit must be positive');
    },
    [of],
  );
  return (
    <Card title="All results">
      <LoadError error={log.error} onRetry={log.reload} />
      {!log.data && !log.error && <Loading />}
      {log.data?.length === 0 && <EmptyState title="No results yet" />}
      {log.rows.length > 0 && (
        <Table
          caption="All results"
          head={
            <>
              <Th>Date</Th>
              <Th>Workout</Th>
              <Th>Result</Th>
              <Th>Notes</Th>
            </>
          }
        >
          {log.rows.map(({ result, date, workoutTitle, partTitle, programName }) => (
            <tr key={result.id}>
              <Td className="whitespace-nowrap">{formatCalendarDate(date)}</Td>
              <Td>
                <span className="font-medium">{partTitle}</span>
                <span className="block text-xs text-muted">
                  {workoutTitle} · {programName}
                </span>
              </Td>
              <Td>
                {formatScore(result.score)} {result.level && <Badge>{result.level.name}</Badge>} {result.private && <Badge tone="warn">Private</Badge>}
              </Td>
              <Td className="max-w-xs break-words whitespace-pre-wrap">{result.note}</Td>
            </tr>
          ))}
        </Table>
      )}
      {log.more && (
        <div className="mt-4">
          <Button small variant="secondary" onClick={log.loadMore}>
            Load more
          </Button>
        </div>
      )}
    </Card>
  );
}

function AddLiftForm({ own, onCancel, onDone }: { own: NonNullable<RecordsSource['own']>; onCancel: () => void; onDone: (records: LoggedResult['records']) => void }) {
  const { orgId, today } = own;
  const [requestId] = useState(newRequestId);
  const [unit, setUnit] = useState(own.loadUnit);
  const movements = useLoad<Array<{ id: string; name: string }>>(() => api.GET('/v1/my/orgs/{orgId}/movements', { params: { path: { orgId } } }), [orgId]);
  if (!movements.data) return movements.error ? <LoadError error={movements.error} onRetry={movements.reload} /> : <Loading />;
  return (
    <Form
      submit="Add lift"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const reps = parseDecimal(text(form, 'reps') ?? '', 0);
        const grams = parseLoad(text(form, 'load') ?? '', unit);
        if (!reps) return 'Enter the reps as a whole number.';
        if (grams === null) return `Enter the weight as a number, up to ${loadNumber(2_000_000, unit)} ${unit}.`;
        const result = await api.POST('/v1/my/orgs/{orgId}/lifts', {
          params: { path: { orgId } },
          body: { requestId, movementId: text(form, 'movementId')!, reps, grams, unit, performedOn: text(form, 'performedOn')! },
        });
        const message = failure(result, 'Could not add the lift');
        if (message) return message;
        onDone(result.data!.records);
      }}
    >
      <Select label="Movement" name="movementId" required defaultValue="">
        <option value="" disabled>
          Choose a movement
        </option>
        {movements.data.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </Select>
      <div className="grid grid-cols-3 gap-4">
        <Field label="Reps" name="reps" inputMode="numeric" autoComplete="off" required defaultValue="1" />
        <Field label="Weight" name="load" inputMode="decimal" autoComplete="off" required />
        <Select label="Unit" value={unit} onChange={(event) => isOneOf(LOAD_UNITS, event.target.value) && setUnit(event.target.value)}>
          {LOAD_UNITS.map((u) => (
            <option key={u}>{u}</option>
          ))}
        </Select>
      </div>
      <Field label="Date" name="performedOn" type="date" required max={today} defaultValue={today} />
    </Form>
  );
}
