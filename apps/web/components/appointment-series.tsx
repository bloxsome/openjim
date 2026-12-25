'use client';

import { useRef, useState } from 'react';
import { errorCode, type ApiResult, type AppointmentClient, type Body, failure, type SeriesDate } from '@/lib/api';
import { addDays, formatDayTime } from '@/lib/format';
import { Button, Checkbox, ErrorNote, Field, Form, Notice, Select } from '@/app/ui';
import { oneOf } from './choice';

type Series = NonNullable<AppointmentClient['series']>;

const EVERY = ['every week', 'every 2 weeks', 'every 3 weeks', 'every 4 weeks'];
export const repeats = ({ everyWeeks }: Pick<Series, 'everyWeeks'>): string => `Repeats ${EVERY[everyWeeks - 1]}`;
export const repeatsWithRest = (series: Series): string => `${repeats(series)}, ${series.remaining} still to come`;

// How often ------------------------------------------------------------------------

export interface Repetition {
  /** 0 for an appointment that does not repeat. */
  everyWeeks: number;
  ends: 'times' | 'until';
  times: string;
  until: string;
}
export const ONCE: Repetition = { everyWeeks: 0, ends: 'times', times: '8', until: '' };

type When = Extract<Body<'/v1/orgs/{orgId}/appointment-series/preview', 'post'>['when'], { startsOn: string }>;
export const whenOf = ({ everyWeeks, ends, times, until }: Repetition, place: { date: string; time: string }): When => ({
  startsOn: place.date,
  time: place.time,
  everyWeeks,
  end: ends === 'times' ? { times: Number(times) } : { until },
});

export function RepeatFields({ value, date, onChange }: { value: Repetition; date: string; onChange: (value: Repetition) => void }) {
  return (
    <>
      <Select label="Repeat" value={value.everyWeeks} onChange={(event) => onChange({ ...value, everyWeeks: Number(event.target.value) })}>
        <option value={0}>Does not repeat</option>
        {EVERY.map((label, i) => (
          <option key={label} value={i + 1}>
            {label[0]!.toUpperCase() + label.slice(1)}
          </option>
        ))}
      </Select>
      {value.everyWeeks > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="Ends" value={value.ends} onChange={(event) => onChange({ ...value, ends: oneOf(['times', 'until'], event.target.value) ?? value.ends })}>
            <option value="times">After a number of times</option>
            <option value="until">On a date</option>
          </Select>
          {value.ends === 'times' ? (
            <Field label="Times" type="number" min={2} max={52} required value={value.times} onChange={(event) => onChange({ ...value, times: event.target.value })} hint="Up to 52, within a year" />
          ) : (
            <Field
              label="Last date"
              type="date"
              required
              min={date || undefined}
              max={date ? addDays(date, 366) : undefined}
              value={value.until}
              onChange={(event) => onChange({ ...value, until: event.target.value })}
              hint="Up to 52 dates, within a year"
            />
          )}
        </div>
      )}
    </>
  );
}

// Which of them ----------------------------------------------------------------------

const SCOPES = ['one', 'following', 'all'] as const;
export type Scope = (typeof SCOPES)[number];

export function ScopeField({ value, onChange }: { value: Scope; onChange: (scope: Scope) => void }) {
  return (
    <Select label="Which ones" value={value} onChange={(event) => onChange(oneOf(SCOPES, event.target.value) ?? value)}>
      <option value="one">Only this one</option>
      <option value="following">This and the following</option>
      <option value="all">All that are still to come</option>
    </Select>
  );
}

// The dates ---------------------------------------------------------------------------

export type Found = SeriesDate & { bookingId?: string; from?: string };
export interface Chosen {
  date: string;
  time: string;
  accept: string[];
  bookingId?: string;
}

interface Row {
  key: number;
  date: string;
  time: string;
  skipped: boolean;
  /** Problems that were read and set aside. */
  accept: string[];
  found: Found;
}

const inOrder = (rows: Row[]) => rows.toSorted((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
const isOpen = (row: Row) => !row.skipped && row.found.problems.some((p) => !p.canAccept || !row.accept.includes(p.message));
const canKeep = (row: Row) => row.found.problems.length > 0 && row.found.problems.every((p) => p.canAccept);
const messages = (row: Row) => row.found.problems.map((p) => p.message);

/**
 * Every date of a series with what stands in its way, to be skipped, changed or kept before anything is booked or moved.
 * Each change looks at all of them again, since a skipped date can free a credit for the next.
 */
export function SeriesDates({
  found,
  zone,
  moving = false,
  look,
  send,
  onBack,
}: {
  found: Found[];
  zone: string;
  /** They are booked already: a date that is skipped stays where it is. */
  moving?: boolean;
  look: (dates: Chosen[]) => Promise<ApiResult & { data?: Found[] | undefined }>;
  /** Resolves to nothing once it is done. */
  send: (dates: Chosen[], override: boolean) => Promise<ApiResult | undefined>;
  onBack: () => void;
}) {
  const [rows, setRows] = useState<Row[]>(() => found.map((f, key) => ({ key, date: f.date, time: f.time, skipped: false, accept: [], found: f })));
  const [editing, setEditing] = useState<{ key: number; date: string; time: string }>();
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string>();
  const [unsigned, setUnsigned] = useState(false);
  const latest = useRef(0);

  const chosen = (list: Row[]): Chosen[] => list.filter((r) => !r.skipped).map((r) => ({ date: r.date, time: r.time, accept: r.accept, ...(r.found.bookingId ? { bookingId: r.found.bookingId } : {}) }));

  /** Show these rows, and what stands in their way now. */
  async function refresh(next: Row[]) {
    setRows(next);
    setError(undefined);
    const wanted = chosen(next);
    const turn = ++latest.current;
    if (!wanted.length) return setLooking(false);
    setLooking(true);
    try {
      const result = await look(wanted);
      if (turn !== latest.current) return;
      if (!result.data) return setError(failure(result, 'Could not look at the dates'));
      const answers = [...result.data];
      const take = (r: Row) => {
        const i = answers.findIndex((f) => (r.found.bookingId ? f.bookingId === r.found.bookingId : f.date === r.date && f.time === r.time));
        return i < 0 ? undefined : answers.splice(i, 1)[0];
      };
      const seen = next.map((r) => (r.skipped ? r : { ...r, found: take(r) }));
      // One that was canceled meanwhile has no answer and is not there to be moved.
      setRows(inOrder(seen.filter((r): r is Row => r.found !== undefined)));
    } catch {
      if (turn === latest.current) setError('Could not look at the dates. Check the connection and try again.');
    } finally {
      if (turn === latest.current) setLooking(false);
    }
  }
  const change = (key: number, to: Partial<Row>) => rows.map((r) => (r.key === key ? { ...r, ...to } : r));

  const kept = rows.filter((r) => !r.skipped);
  const open = rows.filter(isOpen);
  const keepable = open.filter(canKeep);
  const count = `${kept.length} ${kept.length === 1 ? 'appointment' : 'appointments'}`;
  return (
    <Form
      submit={`${moving ? 'Move' : 'Book'} ${count}`}
      busy={moving ? 'Moving…' : 'Booking…'}
      disabled={looking || !kept.length || editing !== undefined}
      onSubmit={async (form) => {
        if (open.length) return `Something stands in the way of ${open.length === 1 ? 'one date' : `${open.length} dates`}. ${moving ? 'Change the date, do not move it, or choose to move it anyway.' : 'Skip it, change it, or choose to book it anyway.'}`;
        const result = await send(chosen(rows), form.get('override') === 'on');
        if (!result) return;
        if (errorCode(result.error) === 'waiver_required') setUnsigned(true);
        else if (result.response.status === 409) await refresh(rows);
        return failure(result, moving ? 'Could not move the appointments' : 'Could not book the appointments');
      }}
    >
      <p className="text-sm" role="status">
        {looking
          ? 'Looking at the dates…'
          : open.length
            ? `Something stands in the way of ${open.length} of ${kept.length} dates.`
            : `Nothing stands in the way. ${moving ? 'The client is told once about all of them.' : 'The client gets one message with all of the dates.'}`}
      </p>
      {keepable.length > 1 && (
        <Button small variant="secondary" disabled={looking} onClick={() => setRows(rows.map((r) => (keepable.includes(r) ? { ...r, accept: messages(r) } : r)))}>
          {moving ? 'Move' : 'Book'} {keepable.length} of them anyway
        </Button>
      )}
      <ErrorNote>{error}</ErrorNote>
      <ul aria-label="Dates" className="divide-y divide-border">
        {rows.map((r) => {
          const label = formatDayTime(r.found.startsAt, zone);
          return (
            <li key={r.key} aria-label={label} className="space-y-2 py-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className={r.skipped ? 'text-muted line-through' : 'font-medium'}>{label}</p>
                  {r.skipped ? (
                    <p className="text-muted">{moving ? `Stays on ${formatDayTime(r.found.from!, zone)}` : 'Skipped'}</p>
                  ) : (
                    <>
                      {r.found.from && <p className="text-muted">Now {formatDayTime(r.found.from, zone)}</p>}
                      {r.found.payment && <p className="text-muted">{r.found.payment}</p>}
                      {r.found.note && <p className="text-muted">{r.found.note}.</p>}
                    </>
                  )}
                </div>
                <div className="flex gap-2">
                  {!r.skipped && (
                    <Button small variant="ghost" disabled={looking} onClick={() => setEditing({ key: r.key, date: r.date, time: r.time })}>
                      Change
                    </Button>
                  )}
                  <Button small variant="secondary" disabled={looking} onClick={() => (setEditing(undefined), void refresh(change(r.key, { skipped: !r.skipped })))}>
                    {r.skipped ? 'Put back' : moving ? 'Do not move' : 'Skip'}
                  </Button>
                </div>
              </div>
              {!r.skipped && r.found.problems.length > 0 && (
                <Notice tone="warning">
                  {messages(r).map((m) => (
                    <p key={m}>{/[.!?]$/.test(m) ? m : `${m}.`}</p>
                  ))}
                  {canKeep(r) && (
                    <div className="mt-2">
                      <Checkbox
                        label={moving ? 'Move it anyway' : 'Book it anyway'}
                        checked={!isOpen(r)}
                        onChange={(event) => setRows(change(r.key, { accept: event.target.checked ? messages(r) : [] }))}
                      />
                    </div>
                  )}
                </Notice>
              )}
              {editing?.key === r.key && (
                <div className="flex flex-wrap items-end gap-2">
                  <Field label="New date" type="date" value={editing.date} onChange={(event) => setEditing({ ...editing, date: event.target.value })} />
                  <Field label="New time" type="time" value={editing.time} onChange={(event) => setEditing({ ...editing, time: event.target.value })} />
                  <Button
                    small
                    disabled={!editing.date || !editing.time}
                    onClick={() => {
                      setEditing(undefined);
                      void refresh(change(r.key, { date: editing.date, time: editing.time, accept: [] }));
                    }}
                  >
                    Use this
                  </Button>
                  <Button small variant="ghost" onClick={() => setEditing(undefined)}>
                    Keep as it was
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {unsigned && <Checkbox name="override" label="Book them anyway" />}
      <Button small variant="ghost" onClick={onBack}>
        Back
      </Button>
    </Form>
  );
}
