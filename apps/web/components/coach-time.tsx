'use client';

import { useState } from 'react';
import { api, errorMessage, failure, newRequestId, type Coach, type CoachHours, type Location, type TimeOff } from '@/lib/api';
import { addDays, formatCalendarDate, formatDateRange, formatDayTime, formatLocalTime, text, todayIn, WEEKDAYS } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, EmptyState, ErrorNote, Field, Form, Loading, Modal, Notice, Select, Textarea, type Tone } from '@/app/ui';

type Range = { startTime: string; endTime: string };

const clock = (time: string) => (time === '24:00' ? 'midnight' : formatLocalTime(time));
const rangeText = (ranges: Range[]) => ranges.map((r) => `${clock(r.startTime)} to ${clock(r.endTime)}`).join(', ');
/** A time field cannot show 24:00, so the end of the day is typed as 00:00. */
const typedEnd = (time: string) => (time === '00:00' ? '24:00' : time);

export function useLocations() {
  const { orgId } = useStaff();
  return useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
}

// Hours ----------------------------------------------------------------------------

export function HoursCard({ userId, editable, onSaved }: { userId: string; editable: boolean; onSaved?: () => void }) {
  const { orgId } = useStaff();
  const path = { orgId, userId };
  const locations = useLocations();
  const hours = useLoad<CoachHours>(() => api.GET('/v1/orgs/{orgId}/coaches/{userId}/hours', { params: { path } }), [orgId, userId]);
  const [editing, setEditing] = useState<{ location: Location; weekday: number } | 'date'>();
  if (hours.error || locations.error) return <ErrorNote>{hours.error ?? locations.error}</ErrorNote>;
  if (!hours.data || !locations.data) return <Loading />;
  const { weekly, dates } = hours.data;
  const nameOf = (id: string) => locations.data!.find((l) => l.id === id)?.name ?? '—';
  const rangesOn = (locationId: string, weekday: number) => weekly.filter((w) => w.locationId === locationId && w.weekday === weekday);

  return (
    <Card title="Hours">
      <p className="mb-4 text-sm text-muted">
        {weekly.length === 0
          ? 'No hours yet. Until there are some, classes at any time can be assigned without a warning.'
          : 'Classes outside these hours come with a warning when they are assigned.'}
      </p>
      <div className="space-y-6">
        {locations.data.map((location) => (
          <section key={location.id} aria-label={`Hours at ${location.name}`}>
            <h3 className="text-sm font-semibold">{location.name}</h3>
            <p className="text-xs text-muted">Times are in {location.timezone}</p>
            <ul className="mt-2 divide-y divide-border text-sm">
              {[1, 2, 3, 4, 5, 6, 0].map((weekday) => {
                const ranges = rangesOn(location.id, weekday);
                return (
                  <li key={weekday} className="flex items-center justify-between gap-3 py-1.5">
                    <span className="grid flex-1 gap-x-4 sm:grid-cols-[7rem_1fr]">
                      <span className="font-medium">{WEEKDAYS[weekday]}</span>
                      <span className={ranges.length ? '' : 'text-muted'}>{ranges.length ? rangeText(ranges) : 'Not available'}</span>
                    </span>
                    {editable && (
                      <Button small variant="ghost" aria-label={`Change ${WEEKDAYS[weekday]} at ${location.name}`} onClick={() => setEditing({ location, weekday })}>
                        Change
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <section aria-label="Dates that differ">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Dates that differ</h3>
            {editable && (
              <Button small variant="secondary" onClick={() => setEditing('date')}>
                Add a date
              </Button>
            )}
          </div>
          {dates.length === 0 && <p className="mt-1 text-sm text-muted">None. Add one for a day with different hours, such as a public holiday.</p>}
          <ul className="mt-2 divide-y divide-border text-sm">
            {dates.map((d) => (
              <li key={d.locationId + d.date} className="flex items-center justify-between gap-3 py-1.5">
                <span>
                  <span className="font-medium">{formatCalendarDate(d.date)}</span>
                  {locations.data!.length > 1 && <span className="text-muted">, {nameOf(d.locationId)}</span>}
                  <span className="block">{d.ranges.length ? rangeText(d.ranges) : 'Not available'}</span>
                </span>
                {editable && (
                  <ActionButton
                    onAction={async () => {
                      const result = await api.DELETE('/v1/orgs/{orgId}/coaches/{userId}/hours/{locationId}/{date}', {
                        params: { path: { ...path, locationId: d.locationId, date: d.date } },
                      });
                      if (!result.data) return errorMessage(result.error, 'Could not remove the date');
                      hours.set(result.data);
                    }}
                  >
                    Remove
                  </ActionButton>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>

      {editing === 'date' && (
        <DateDialog
          userId={userId}
          locations={locations.data}
          onClose={() => setEditing(undefined)}
          onDone={(saved) => {
            hours.set(saved);
            setEditing(undefined);
          }}
        />
      )}
      {editing && editing !== 'date' && (
        <DayDialog
          title={`${WEEKDAYS[editing.weekday]}s at ${editing.location.name}`}
          ranges={rangesOn(editing.location.id, editing.weekday)}
          onClose={() => setEditing(undefined)}
          save={async (ranges, everyWeekday) => {
            const days = everyWeekday ? [1, 2, 3, 4, 5] : [editing.weekday];
            const others = weekly.filter((w) => w.locationId !== editing.location.id || !days.includes(w.weekday));
            const result = await api.PUT('/v1/orgs/{orgId}/coaches/{userId}/hours', {
              params: { path },
              body: { weekly: [...others, ...days.flatMap((weekday) => ranges.map((r) => ({ ...r, locationId: editing.location.id, weekday })))] },
            });
            if (!result.data) return errorMessage(result.error, 'Could not save the hours');
            hours.set(result.data);
            onSaved?.();
            setEditing(undefined);
          }}
          offerWeekdays={editing.weekday >= 1 && editing.weekday <= 5}
        />
      )}
    </Card>
  );
}

function RangeFields({ ranges, onChange }: { ranges: Range[]; onChange: (ranges: Range[]) => void }) {
  const set = (i: number, change: Partial<Range>) => onChange(ranges.map((r, j) => (i === j ? { ...r, ...change } : r)));
  return (
    <div className="space-y-3">
      {ranges.length === 0 && <p className="text-sm text-muted">Not available. Add hours to change that.</p>}
      {ranges.map((r, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
          <Field label="From" type="time" required value={r.startTime} onChange={(event) => set(i, { startTime: event.target.value })} />
          <Field label="To" type="time" required value={r.endTime === '24:00' ? '00:00' : r.endTime} onChange={(event) => set(i, { endTime: typedEnd(event.target.value) })} />
          <Button variant="ghost" aria-label={`Remove hours ${i + 1}`} onClick={() => onChange(ranges.filter((_, j) => j !== i))}>
            Remove
          </Button>
        </div>
      ))}
      <Button small variant="secondary" onClick={() => onChange([...ranges, { startTime: '09:00', endTime: '17:00' }])}>
        Add hours
      </Button>
      {ranges.length > 0 && <p className="text-xs text-muted">For hours past midnight, end this day at 12:00 AM and add the rest to the next day.</p>}
    </div>
  );
}

function DayDialog({
  title,
  ranges: saved,
  offerWeekdays,
  onClose,
  save,
}: {
  title: string;
  ranges: Range[];
  offerWeekdays: boolean;
  onClose: () => void;
  save: (ranges: Range[], everyWeekday: boolean) => Promise<string | undefined | void>;
}) {
  const [ranges, setRanges] = useState<Range[]>(saved.length ? saved.map(({ startTime, endTime }) => ({ startTime, endTime })) : [{ startTime: '09:00', endTime: '17:00' }]);
  return (
    <Modal title={title} onClose={onClose}>
      <Form submit="Save hours" onCancel={onClose} onSubmit={(form) => save(ranges, form.get('everyWeekday') === 'on')}>
        <RangeFields ranges={ranges} onChange={setRanges} />
        {offerWeekdays && <Checkbox name="everyWeekday" label="Use these hours from Monday to Friday" />}
      </Form>
    </Modal>
  );
}

function DateDialog({ userId, locations, onClose, onDone }: { userId: string; locations: Location[]; onClose: () => void; onDone: (hours: CoachHours) => void }) {
  const { orgId } = useStaff();
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [ranges, setRanges] = useState<Range[]>([]);
  const today = todayIn(locations.find((l) => l.id === locationId)?.timezone);
  return (
    <Modal title="Different hours on one date" onClose={onClose}>
      <Form
        submit="Save date"
        onCancel={onClose}
        onSubmit={async (form) => {
          const result = await api.PUT('/v1/orgs/{orgId}/coaches/{userId}/hours/{locationId}/{date}', {
            params: { path: { orgId, userId, locationId, date: text(form, 'date') ?? '' } },
            body: { ranges },
          });
          if (!result.data) return errorMessage(result.error, 'Could not save the date');
          onDone(result.data);
        }}
      >
        <Field label="Date" name="date" type="date" required min={today} hint="These hours replace the weekly ones on that date. For several days away, ask for time off instead." />
        {locations.length > 1 && (
          <Select label="Location" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        )}
        <RangeFields ranges={ranges} onChange={setRanges} />
      </Form>
    </Modal>
  );
}

// Time off -------------------------------------------------------------------------

const STATUS: Record<TimeOff['status'], [string, Tone]> = {
  requested: ['Waiting for an answer', 'warn'],
  approved: ['Approved', 'good'],
  declined: ['Declined', 'bad'],
  canceled: ['Withdrawn', 'neutral'],
};

const whenAway = (t: TimeOff) =>
  [formatDateRange(t.startsOn, t.endsOn), t.startTime && `from ${formatLocalTime(t.startTime)}`, t.endTime && `until ${formatLocalTime(t.endTime)}`].filter(Boolean).join(', ');

/** One's own time off, or with `coaches` that of everybody, to decide on. */
export function TimeOffCard({ coaches }: { coaches?: Coach[] }) {
  const { orgId, me, timezone } = useStaff();
  const manage = coaches !== undefined;
  const [adding, setAdding] = useState(false);
  const [deciding, setDeciding] = useState<TimeOff>();
  const list = useLoad<TimeOff[]>(
    () => api.GET('/v1/orgs/{orgId}/time-off', { params: { path: { orgId }, query: manage ? {} : { userId: me.user.id } } }),
    [orgId, manage],
  );
  const reload = () => {
    setAdding(false);
    setDeciding(undefined);
    list.reload();
  };
  const rows = [...(list.data ?? [])].sort((a, b) => Number(b.status === 'requested') - Number(a.status === 'requested'));
  return (
    <Card
      title="Time off"
      actions={
        <Button small onClick={() => setAdding(true)}>
          {manage ? 'Enter time off' : 'Ask for time off'}
        </Button>
      }
    >
      <ErrorNote>{list.error}</ErrorNote>
      {!list.data && !list.error && <Loading />}
      {list.data?.length === 0 && (
        <EmptyState title="No time off">{manage ? 'Requests from coaches appear here for you to answer.' : 'Ask for days off here. A manager answers, and you get an email.'}</EmptyState>
      )}
      <ul aria-label="Time off" className="divide-y divide-border">
        {rows.map((t) => {
          const [label, tone] = STATUS[t.status];
          const open = t.status === 'requested' || (t.status === 'approved' && t.endsOn >= addDays(todayIn(timezone), -1));
          return (
            <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
              <div className="min-w-0 space-y-1">
                <p>
                  <span className="font-medium">{manage ? t.coachName : whenAway(t)}</span> <Badge tone={tone}>{label}</Badge>
                </p>
                {manage && <p>{whenAway(t)}</p>}
                {t.reason && <p className="text-muted">Reason: {t.reason}</p>}
                {t.decisionNote && <p className="text-muted">Answer: {t.decisionNote}</p>}
                {open && <Affected timeOff={t} link={manage} />}
              </div>
              {open && (
                <div className="flex flex-wrap gap-2">
                  {manage && t.status === 'requested' && (
                    <Button small onClick={() => setDeciding(t)}>
                      Answer
                    </Button>
                  )}
                  <ActionButton
                    confirm={{
                      title: 'Withdraw this time off?',
                      body: `${whenAway(t)}. ${manage ? t.coachName : 'You'} will count as available again.`,
                      action: 'Withdraw',
                    }}
                    onAction={async () => {
                      const result = await api.POST('/v1/orgs/{orgId}/time-off/{timeOffId}/cancel', { params: { path: { orgId, timeOffId: t.id } } });
                      const message = failure(result, 'Could not withdraw the time off');
                      if (message) return message;
                      reload();
                    }}
                  >
                    Withdraw
                  </ActionButton>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {adding && <TimeOffDialog coaches={coaches} onClose={() => setAdding(false)} onDone={reload} />}
      {deciding && <DecideDialog timeOff={deciding} onClose={() => setDeciding(undefined)} onDone={reload} />}
    </Card>
  );
}

function Affected({ timeOff: t, link = false }: { timeOff: TimeOff; link?: boolean }) {
  if (!t.classes.length && !t.appointments.length) return t.status === 'approved' ? null : <p className="text-muted">No classes or appointments in that time.</p>;
  return (
    <div className="space-y-2">
      {t.classes.length > 0 && <AffectedClasses timeOff={t} link={link} />}
      {t.appointments.length > 0 && (
        <div>
          <p className="text-warning">
            {t.appointments.length === 1 ? 'One appointment' : `${t.appointments.length} appointments`} in that time {t.status === 'approved' ? 'still' : 'would'}{' '}
            {t.appointments.length === 1 && t.status === 'approved' ? 'has' : 'have'} to be moved or canceled:
          </p>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto">
            {t.appointments.map((a) => (
              <li key={a.appointmentId}>
                <a href={`/appointments?open=${a.appointmentId}`} className="text-brand-ink underline">
                  {a.name}
                </a>
                , {formatDayTime(a.startsAt, a.timezone)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function AffectedClasses({ timeOff: t, link }: { timeOff: TimeOff; link: boolean }) {
  return (
    <div>
      <p className="text-warning">
        {t.classes.length === 1 ? 'One class' : `${t.classes.length} classes`} in that time {t.status === 'approved' ? 'still need someone else' : 'would need someone else'}:
      </p>
      <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto">
        {t.classes.map((c) => (
          <li key={c.sessionId}>
            {link ? (
              <a href={`/schedule/sessions/${c.sessionId}`} className="text-brand-ink underline">
                {c.name}
              </a>
            ) : (
              c.name
            )}
            , {formatDayTime(c.startsAt, c.timezone)} {c.coverRequested && <Badge tone="info">Looking for cover</Badge>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TimeOffDialog({ coaches, onClose, onDone }: { coaches?: Coach[] | undefined; onClose: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [requestId] = useState(newRequestId);
  const [first, setFirst] = useState('');
  return (
    <Modal title={coaches ? 'Enter time off for a coach' : 'Ask for time off'} onClose={onClose}>
      <Form
        submit={coaches ? 'Save time off' : 'Send request'}
        onCancel={onClose}
        onSubmit={async (form) => {
          const startsOn = text(form, 'startsOn') ?? '';
          const reason = text(form, 'reason');
          const userId = text(form, 'userId');
          const result = await api.POST('/v1/orgs/{orgId}/time-off', {
            params: { path: { orgId } },
            body: {
              requestId,
              startsOn,
              endsOn: text(form, 'endsOn') ?? startsOn,
              startTime: text(form, 'startTime')?.slice(0, 5) ?? null,
              endTime: text(form, 'endTime')?.slice(0, 5) ?? null,
              ...(reason ? { reason } : {}),
              ...(userId ? { userId } : {}),
            },
          });
          const message = failure(result, 'Could not save the time off');
          if (message) return message;
          onDone();
        }}
      >
        {coaches && (
          <Select label="Coach" name="userId" required defaultValue="">
            <option value="" disabled>
              Choose a coach
            </option>
            {coaches.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First day" name="startsOn" type="date" required value={first} onChange={(event) => setFirst(event.target.value)} />
          <Field label="Last day" name="endsOn" type="date" min={first || undefined} hint="Leave empty for one day" />
        </div>
        <details>
          <summary className="cursor-pointer text-sm font-medium">Only part of the first or last day</summary>
          <div className="mt-2 grid gap-4 sm:grid-cols-2">
            <Field label="Away from" name="startTime" type="time" hint="On the first day" />
            <Field label="Back at" name="endTime" type="time" hint="On the last day" />
          </div>
        </details>
        <Textarea
          label="Reason (optional)"
          name="reason"
          rows={2}
          maxLength={500}
          hint={coaches ? 'Seen by the coach and by those who can approve time off.' : 'Seen only by those who can approve time off. It is not put in any email.'}
        />
        {coaches && <Notice>This counts as approved right away. The coach gets an email.</Notice>}
      </Form>
    </Modal>
  );
}

function DecideDialog({ timeOff: t, onClose, onDone }: { timeOff: TimeOff; onClose: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [approve, setApprove] = useState(true);
  return (
    <Modal title={`Time off for ${t.coachName}`} onClose={onClose}>
      <Form
        submit={approve ? 'Approve' : 'Decline'}
        variant={approve ? 'primary' : 'danger'}
        onCancel={onClose}
        onSubmit={async (form) => {
          const note = text(form, 'note');
          const result = await api.POST('/v1/orgs/{orgId}/time-off/{timeOffId}/decision', {
            params: { path: { orgId, timeOffId: t.id } },
            body: { approve, askForCover: approve && form.get('askForCover') === 'on', ...(note ? { note } : {}) },
          });
          const message = failure(result, 'Could not save the answer');
          if (message) return message;
          onDone();
        }}
      >
        <div className="space-y-2 text-sm">
          <p className="font-medium">{whenAway(t)}</p>
          {t.reason && <p className="text-muted">Reason: {t.reason}</p>}
          <Affected timeOff={t} />
        </div>
        <fieldset className="flex gap-4 text-sm">
          <legend className="sr-only">Answer</legend>
          {([true, false] as const).map((value) => (
            <label key={String(value)} className="flex items-center gap-2">
              <input type="radio" name="approve" className="accent-(--oj-brand)" checked={approve === value} onChange={() => setApprove(value)} />
              {value ? 'Approve' : 'Decline'}
            </label>
          ))}
        </fieldset>
        {approve && t.classes.length > 0 && (
          <Checkbox name="askForCover" defaultChecked label="Ask colleagues to cover these classes" hint="Everyone who is qualified and free gets an email for each class. The first to accept takes it." />
        )}
        <Textarea label="Note to the coach (optional)" name="note" rows={2} maxLength={500} />
      </Form>
    </Modal>
  );
}
