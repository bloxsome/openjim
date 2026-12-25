'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, failure, type ApiResult, type Trial } from '@/lib/api';
import { dayKey, formatCalendarDate, formatDate, formatTime, zoneNote } from '@/lib/format';
import { ActionButton, Card, EmptyState, ErrorNote, Field, Form, Loading, Notice } from '../ui';

type Session = Trial['sessions'][number];

const when = (s: Session) => `${formatCalendarDate(dayKey(s.startsAt, s.timezone))}, ${formatTime(s.startsAt, s.timezone)}${zoneNote(s.startsAt, s.timezone)}`;

/** Where a lead books a free class, without an account. The link in their email carries the key after the #, which browsers send to nobody. */
export default function TrialPage() {
  const [token, setToken] = useState('');
  const [trial, setTrial] = useState<Trial>();
  const [error, setError] = useState<string>();

  /** Every call answers with the trial as it is now. Returns why it was refused, if it was. */
  const show = useCallback((result: ApiResult<Trial>): string | undefined => {
    const message = failure(result, 'Something went wrong. Try again.');
    if (!message) setTrial(result.data);
    return message;
  }, []);

  const load = useCallback(
    (key: string) =>
      api.POST('/v1/public/trial/lookup', { body: { token: key } }).then(
        (result) => setError(show(result)),
        () => setError('Could not reach the server. Check your connection and reload the page.'),
      ),
    [show],
  );

  useEffect(() => {
    const open = () => {
      const key = window.location.hash.slice(1);
      setToken(key);
      if (key) void load(key);
      else setError('Part of this link is missing. Open the link in the email again.');
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [load]);

  if (!trial) return <main className="mx-auto max-w-lg px-4 py-12">{error ? <ErrorNote>{error}</ErrorNote> : <Loading />}</main>;

  const waiver = trial.documents[0];

  return (
    <main className="mx-auto max-w-lg space-y-6 px-4 py-12">
      <header>
        <p className="text-sm font-medium tracking-wide text-muted uppercase">Free trial</p>
        <h1 className="text-2xl font-semibold">{trial.gym.name}</h1>
      </header>

      {trial.bookings.length > 0 && (
        <Card title="You are booked">
          <ul aria-label="Your bookings" className="divide-y divide-border">
            {trial.bookings.map(({ reservationId, checkedIn, session: s }) => (
              <li key={reservationId} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="text-sm">
                  <span className="text-base font-medium">{s.name}</span>
                  <span className="block">{when(s)}</span>
                  <span className="block text-muted">{s.location}</span>
                </div>
                {!checkedIn && (
                  <ActionButton
                    variant="danger"
                    confirm={{ title: 'Cancel this class?', body: `${s.name}, ${when(s)}. You can choose another one instead.`, action: 'Cancel class' }}
                    onAction={async () => show(await api.POST('/v1/public/trial/cancellations', { body: { token, reservationId } }))}
                  >
                    Cancel
                  </ActionButton>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {waiver && (trial.bookings.length > 0 || !trial.refusal) ? (
        <Card title={`Please sign: ${waiver.name}`} key={waiver.id}>
          <div className="mb-4 max-h-72 overflow-y-auto rounded-md border border-border bg-background p-3 text-sm whitespace-pre-wrap">
            {waiver.body}
          </div>
          <Form
            submit="I agree"
            onSubmit={async (form) => {
              const signedName = String(form.get('signedName') ?? '').trim();
              const problem = show(await api.POST('/v1/public/trial/signatures', { body: { token, documentId: waiver.id, version: waiver.version, signedName } }));
              // The text may have changed while it was read: show the current one next to the refusal.
              if (problem) void load(token);
              return problem;
            }}
          >
            <Field label="Your full name" name="signedName" required minLength={2} maxLength={160} autoComplete="name" hint="Typing your name counts as your signature." />
          </Form>
        </Card>
      ) : trial.refusal ? (
        trial.bookings.length === 0 && (
          <Notice>
            {trial.refusal.message} Contact {trial.gym.name} to see how you can carry on.
          </Notice>
        )
      ) : (
        <ChooseClass trial={trial} onBook={async (sessionId) => show(await api.POST('/v1/public/trial/bookings', { body: { token, sessionId } }))} />
      )}
    </main>
  );
}

/** The classes with a free place, day by day. `onBook` resolves to why the booking was refused, if it was. */
function ChooseClass({ trial, onBook }: { trial: Trial; onBook: (sessionId: string) => Promise<string | undefined> }) {
  const days = new Map<string, Session[]>();
  for (const s of trial.sessions) {
    const day = dayKey(s.startsAt, s.timezone);
    days.set(day, [...(days.get(day) ?? []), s]);
  }
  return (
    <Card title={trial.bookings.length > 0 ? 'Choose another class' : `Hi ${trial.firstName}, choose a class`}>
      <p className="mb-4 text-sm text-muted">
        {trial.classesLeft === 1 ? 'You have one free class.' : `You have ${trial.classesLeft} free classes.`}
        {trial.endsAt && ` Use ${trial.classesLeft === 1 ? 'it' : 'them'} by ${formatDate(trial.endsAt, trial.gym.timezone)}.`}
      </p>
      {days.size === 0 && <EmptyState title="No classes with a free place right now">Look again later, or contact {trial.gym.name}.</EmptyState>}
      <div className="space-y-5">
        {[...days].map(([day, sessions]) => (
          <section key={day}>
            <h3 className="text-sm font-semibold">{formatCalendarDate(day)}</h3>
            <ul className="divide-y divide-border">
              {sessions.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <div>
                    <span className="font-medium">{s.name}</span>
                    <span className="block text-muted">
                      {formatTime(s.startsAt, s.timezone)}
                      {zoneNote(s.startsAt, s.timezone)} · {s.location}
                    </span>
                  </div>
                  <ActionButton variant="primary" busy="Booking…" onAction={() => onBook(s.id)}>
                    Book
                  </ActionButton>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Card>
  );
}
