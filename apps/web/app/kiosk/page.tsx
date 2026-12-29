'use client';

import { ChevronRight, CircleCheck, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode } from 'react';
import { BrandMark } from '@/components/auth-frame';
import { GymTheme } from '@/components/gym-theme';
import { QrCode } from '@/components/qr';
import { CameraReader, useKeyboardReader } from '@/components/readers';
import { api, errorMessage, newRequestId, type ApiResult, type CheckinOption, type KioskCheckin, type KioskStatus, type KioskVisit } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { ErrorNote, Field } from '../ui';

/** What is on the screen. Everything about a person is in here, so going back to `idle` leaves nothing of them behind. */
type Screen =
  | { name: 'idle' }
  | { name: 'lookup' }
  | { name: 'busy' }
  | { name: 'choose'; visit: KioskVisit }
  | { name: 'done'; result: KioskCheckin }
  | { name: 'refused'; message: string };
type Connection = 'connecting' | 'unpaired' | 'online' | 'offline';

/** How long each screen waits for a touch before the next person's turn. */
const RESET_AFTER_MS: Record<Screen['name'], number | undefined> = { idle: undefined, busy: undefined, lookup: 45_000, choose: 25_000, done: 5_000, refused: 8_000 };
/** The member code on the screen changes every minute and is accepted for up to three. */
const STATUS_EVERY_MS = 20_000;
const RETRY_EVERY_MS = 4_000;
const TIMEOUT_MS = 8_000;

const IDLE: Screen = { name: 'idle' };

/** Undefined when there was no usable answer: no connection, too slow, or the server is down. */
async function reach<T>(request: (signal: AbortSignal) => Promise<ApiResult<T>>, tries = 1): Promise<ApiResult<T> | undefined> {
  for (let i = 0; i < tries; i++) {
    try {
      const result = await request(AbortSignal.timeout(TIMEOUT_MS));
      if (result.response.status < 500) return result;
    } catch {
      // No answer is one more failed try.
    }
  }
  return undefined;
}

type Heard = <T>(result: ApiResult<T> | undefined) => ApiResult<T> | undefined;

/** Asks how the kiosk is set up, at once while connecting and from then on now and then, sooner after a try without an answer. */
function useStatus(connection: Connection, heard: Heard, setStatus: (status: KioskStatus) => void) {
  useEffect(() => {
    if (connection === 'unpaired') return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const result = await reach<KioskStatus>((signal) => api.GET('/v1/kiosk', { signal }), 2);
      if (stopped) return;
      const data = heard(result)?.data;
      if (data) setStatus(data);
      timer = setTimeout(() => void ask(), result ? STATUS_EVERY_MS : RETRY_EVERY_MS);
    };
    if (connection === 'online') timer = setTimeout(() => void ask(), STATUS_EVERY_MS);
    else if (connection === 'offline') timer = setTimeout(() => void ask(), RETRY_EVERY_MS);
    else void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [connection, heard, setStatus]);
}

/** Keeps the tablet's screen on while `active`. Where the browser cannot, the tablet's own settings decide. */
function useStayAwake(active: boolean) {
  useEffect(() => {
    if (!active) return;
    // Browsers let go of the lock whenever the page is hidden.
    const stayAwake = () => {
      if (document.visibilityState === 'visible' && 'wakeLock' in navigator) navigator.wakeLock.request('screen').catch(() => {});
    };
    stayAwake();
    document.addEventListener('visibilitychange', stayAwake);
    return () => document.removeEventListener('visibilitychange', stayAwake);
  }, [active]);
}

/** Goes back to `idle` when a screen has waited its time. Returns what to call on any touch or key, which starts the wait again. */
function useReturnToIdle(screen: Screen, setScreen: (screen: Screen) => void): () => void {
  const [touched, setTouched] = useState(0);
  useEffect(() => {
    const ms = RESET_AFTER_MS[screen.name];
    if (!ms) return;
    const timer = setTimeout(() => setScreen(IDLE), ms);
    return () => clearTimeout(timer);
  }, [screen, setScreen, touched]);
  return useCallback(() => setTouched((n) => n + 1), []);
}

export default function KioskPage() {
  const [connection, setConnection] = useState<Connection>('connecting');
  const [status, setStatus] = useState<KioskStatus>();
  const [screen, setScreen] = useState<Screen>(IDLE);
  const [lostAccess, setLostAccess] = useState(false);

  /** Takes note of what an answer says about the connection, and returns it unless the kiosk cannot go on. */
  const heard: Heard = useCallback(<T,>(result: ApiResult<T> | undefined): ApiResult<T> | undefined => {
    if (!result) {
      setConnection('offline');
      setScreen(IDLE);
      return undefined;
    }
    if (result.response.status === 401) {
      setConnection((was) => {
        if (was === 'online' || was === 'offline') setLostAccess(true);
        return 'unpaired';
      });
      setStatus(undefined);
      setScreen(IDLE);
      return undefined;
    }
    setConnection('online');
    return result;
  }, []);

  useStatus(connection, heard, setStatus);

  const touch = useReturnToIdle(screen, setScreen);
  useStayAwake(connection === 'online');

  const checkIn = useCallback(
    async (visitId: string, option: CheckinOption | null) => {
      setScreen({ name: 'busy' });
      const result = heard(await reach<KioskCheckin>((signal) => api.POST('/v1/kiosk/checkins', { body: { visitId, sessionId: option?.sessionId ?? null, appointmentId: option?.appointmentId ?? null }, signal }), 2));
      if (!result) return;
      setScreen(result.data ? { name: 'done', result: result.data } : { name: 'refused', message: errorMessage(result.error, 'Please see the front desk') });
    },
    [heard],
  );

  const identify = useCallback(
    async (request: (requestId: string, signal: AbortSignal) => Promise<ApiResult<KioskVisit>>) => {
      setScreen({ name: 'busy' });
      // A member's code works once, so a second try has to be recognizable as the same request.
      const requestId = newRequestId();
      const result = heard(await reach<KioskVisit>((signal) => request(requestId, signal), 2));
      if (!result) return;
      const visit = result.data;
      if (!visit) return setScreen({ name: 'refused', message: errorMessage(result.error, 'Please see the front desk') });
      const booked = visit.options.filter((o) => o.booked);
      if (booked.length === 1 && !booked[0]!.checkedIn) return checkIn(visit.visitId, booked[0]!);
      setScreen({ name: 'choose', visit });
    },
    [heard, checkIn],
  );

  const online = connection === 'online' && status !== undefined;
  const scan = useCallback((value: string) => void identify((requestId, signal) => api.POST('/v1/kiosk/scan', { body: { value, requestId }, signal })), [identify]);
  // The next person in line may scan while the last result is still up.
  useKeyboardReader(scan, online && (screen.name === 'idle' || screen.name === 'done' || screen.name === 'refused'));

  if (connection === 'unpaired') {
    return (
      <PairScreen
        lostAccess={lostAccess}
        onPaired={(data) => {
          setLostAccess(false);
          setStatus(data);
          setConnection('online');
        }}
      />
    );
  }
  if (!status) {
    return (
      <Message title={connection === 'offline' ? 'No connection' : 'Starting…'}>{connection === 'offline' ? 'This kiosk cannot reach OpenJim. It keeps trying.' : undefined}</Message>
    );
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- only notes that someone is there, to put off the reset
    <main className="flex min-h-dvh flex-col select-none" onPointerDown={touch} onKeyDown={touch}>
      <GymTheme color={status.brandColor} />
      <header className="flex items-center gap-4 border-b border-border bg-surface px-6 py-3.5">
        <BrandMark size="lg" />
        <p className="font-display min-w-0 flex-1 text-2xl break-words">{status.gymName}</p>
        <p className="text-right text-lg text-muted">{status.locationName}</p>
      </header>
      {connection === 'offline' ? (
        <Message title="No connection">Check-in is not working here right now. Please check in at the front desk. This screen comes back by itself.</Message>
      ) : (
        <>
          {/* Stays in place behind the other screens, because a camera takes seconds to start. */}
          <div className={screen.name === 'idle' ? 'flex flex-1' : 'hidden'}>
            <Idle status={status} active={screen.name === 'idle'} onRead={scan} onLookup={() => setScreen({ name: 'lookup' })} />
          </div>
          {screen.name === 'busy' && <Message title="One moment…" />}
          {screen.name === 'lookup' && (
            <Lookup
              onCancel={() => setScreen(IDLE)}
              onFind={(name, phoneDigits) => void identify((requestId, signal) => api.POST('/v1/kiosk/lookup', { body: { name, phoneDigits, requestId }, signal }))}
            />
          )}
          {screen.name === 'choose' && (
            <Choose visit={screen.visit} timezone={status.timezone} onChoose={(option) => void checkIn(screen.visit.visitId, option)} onCancel={() => setScreen(IDLE)} />
          )}
          {screen.name === 'done' && <Done result={screen.result} timezone={status.timezone} onClose={() => setScreen(IDLE)} />}
          {screen.name === 'refused' && (
            <Message title="Not checked in" tone="bad" onClose={() => setScreen(IDLE)}>
              {screen.message}
            </Message>
          )}
        </>
      )}
    </main>
  );
}

function BigButton({ quiet = false, ...props }: { quiet?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`min-h-18 rounded-xl px-6 py-4 text-xl font-semibold transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 disabled:opacity-50 ${
        quiet ? 'border-2 border-border-strong bg-surface active:bg-sunken' : 'bg-brand text-brand-text active:bg-brand/85'
      }`}
    />
  );
}

function Message({ title, tone, children, onClose }: { title: string; tone?: 'good' | 'bad'; children?: ReactNode; onClose?: () => void }) {
  // The whole screen takes the color of the answer, so it reads from the back of the line. The text on it is the surface color, which is the far end of the scale in either theme.
  const colors = { good: 'bg-success text-surface', bad: 'bg-warning text-surface' };
  const Icon = tone === 'good' ? CircleCheck : tone === 'bad' ? TriangleAlert : undefined;
  return (
    <div className={`flex min-h-80 flex-1 flex-col items-center justify-center gap-8 px-6 py-10 text-center ${tone ? `oj-fade ${colors[tone]}` : ''}`}>
      <div role="status" className="space-y-4">
        {Icon && <Icon aria-hidden size={88} strokeWidth={1.5} className="mx-auto" />}
        <h1 className="font-display text-5xl break-words sm:text-7xl">{title}</h1>
        {children && <div className="mx-auto max-w-2xl text-xl sm:text-2xl">{children}</div>}
      </div>
      {onClose && (
        <button type="button" onClick={onClose} className="min-h-18 min-w-48 rounded-xl border-2 border-current px-6 py-4 text-xl font-semibold focus-visible:outline-current">
          Done
        </button>
      )}
    </div>
  );
}

function Idle({ status, active, onRead, onLookup }: { status: KioskStatus; active: boolean; onRead: (value: string) => void; onLookup: () => void }) {
  return (
    <div className="grid w-full flex-1 content-center items-center gap-8 p-6 lg:grid-cols-2 lg:p-12">
      <CameraReader
        facing="user"
        active={active}
        onRead={onRead}
        frame="mx-auto aspect-square w-full max-w-md rounded-xl border-4 border-brand-ink bg-sunken lg:max-w-xl"
      />
      <div className="mx-auto w-full max-w-xl space-y-6 text-center lg:text-left">
        <h1 className="font-display text-5xl sm:text-7xl">Scan to check in</h1>
        <p className="text-xl text-muted sm:text-2xl">Hold up the check-in code in your app, or your card.</p>
        {status.lookup && (
          <BigButton quiet onClick={onLookup} style={{ width: '100%' }}>
            Check in with my name
          </BigButton>
        )}
        {status.gymCode && (
          <div className="flex items-center gap-5 rounded-xl border border-border bg-surface p-4 text-left">
            <div className="w-32 shrink-0">
              <QrCode text={status.gymCode.url} label="Code to check in with your own phone" />
            </div>
            <p className="text-lg">
              Or check in on your phone: scan this, or enter{' '}
              <strong data-testid="gym-code" className="font-display tabular-nums block text-4xl tracking-widest">
                {status.gymCode.code.slice(0, 3)} {status.gymCode.code.slice(3)}
              </strong>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

const bigInput = 'mt-2 block w-full rounded-xl border-2 border-border-strong bg-surface px-4 py-4 text-2xl font-normal text-text outline-none focus:border-brand-ink focus:ring-4 focus:ring-brand-ink/25';

function Lookup({ onFind, onCancel }: { onFind: (name: string, phoneDigits: string) => void; onCancel: () => void }) {
  return (
    <form
      className="mx-auto w-full max-w-xl flex-1 space-y-6 p-6 sm:pt-12"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        onFind(String(form.get('name')).trim(), String(form.get('digits')));
      }}
    >
      <h1 className="font-display text-5xl">Find me by name</h1>
      <label className="block text-xl font-semibold">
        First and last name
        <input name="name" required maxLength={160} pattern=".*\S.*" autoFocus autoComplete="off" autoCorrect="off" spellCheck={false} className={bigInput} />
      </label>
      <label className="block text-xl font-semibold">
        Last 4 digits of your phone number
        <input name="digits" required inputMode="numeric" pattern="\d{4}" title="4 digits" maxLength={4} autoComplete="off" className={bigInput} />
      </label>
      <div className="grid grid-cols-2 gap-4">
        <BigButton quiet onClick={onCancel}>
          Back
        </BigButton>
        <BigButton type="submit">Find me</BigButton>
      </div>
    </form>
  );
}

function Choose({ visit, timezone, onChoose, onCancel }: { visit: KioskVisit; timezone: string; onChoose: (option: CheckinOption | null) => void; onCancel: () => void }) {
  const nothing = visit.options.length === 0 && !visit.openGym;
  return (
    <div className="mx-auto w-full max-w-2xl flex-1 space-y-6 p-6 sm:pt-12">
      <h1 className="font-display text-5xl break-words">Hi {visit.firstName}</h1>
      <p className="text-xl text-muted">{nothing ? 'Nothing is open for check-in right now. Please see the front desk.' : 'What are you here for?'}</p>
      <ul className="space-y-4">
        {visit.options.map((o) => (
          <li key={o.sessionId ?? o.appointmentId}>
            <button
              type="button"
              disabled={o.checkedIn}
              onClick={() => onChoose(o)}
              className={`flex min-h-24 w-full items-center gap-5 rounded-xl border-2 bg-surface px-6 py-4 text-left transition-colors active:bg-sunken disabled:opacity-60 ${o.booked && !o.checkedIn ? 'border-brand-ink' : 'border-border-strong'}`}
            >
              <span className="font-display tabular-nums shrink-0 text-2xl">{formatTime(o.startsAt, timezone)}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-2xl font-semibold break-words">{o.name}</span>
                <span className={`text-lg ${o.checkedIn ? 'text-success' : o.booked ? 'text-brand-ink' : 'text-muted'}`}>{o.checkedIn ? 'Checked in' : o.booked ? 'Booked' : 'Not booked yet'}</span>
              </span>
              {!o.checkedIn && <ChevronRight aria-hidden size={28} strokeWidth={1.75} className="shrink-0 text-muted" />}
            </button>
          </li>
        ))}
        {visit.openGym && (
          <li>
            <button
              type="button"
              onClick={() => onChoose(null)}
              className="flex min-h-24 w-full items-center gap-5 rounded-xl border-2 border-border-strong bg-surface px-6 py-4 text-left text-2xl font-semibold transition-colors active:bg-sunken"
            >
              <span className="flex-1">Open gym</span>
              <ChevronRight aria-hidden size={28} strokeWidth={1.75} className="shrink-0 text-muted" />
            </button>
          </li>
        )}
      </ul>
      <BigButton quiet onClick={onCancel}>
        Cancel
      </BigButton>
    </div>
  );
}

function Done({ result, timezone, onClose }: { result: KioskCheckin; timezone: string; onClose: () => void }) {
  return (
    <Message tone="good" title={`${result.alreadyCheckedIn ? 'Already checked in' : 'Checked in'}, ${result.firstName}`} onClose={onClose}>
      <p>
        {result.className ?? 'Open gym'}
        {result.startsAt && `, ${formatTime(result.startsAt, timezone)}`}
      </p>
      {result.seeFrontDesk && <p className="mt-4 font-semibold">Please stop by the front desk.</p>}
    </Message>
  );
}

function PairScreen({ lostAccess, onPaired }: { lostAccess: boolean; onPaired: (status: KioskStatus) => void }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code'));
    setBusy(true);
    setError(undefined);
    const result = await reach<KioskStatus>((signal) => api.POST('/v1/kiosk/pair', { body: { code }, signal }));
    setBusy(false);
    if (result?.data) return onPaired(result.data);
    setError(result ? errorMessage(result.error, 'Could not pair this device') : 'Could not reach the server. Check the connection and try again.');
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-6 p-6">
      <div className="space-y-3">
        <BrandMark size="lg" />
        <h1 className="font-display pt-2 text-4xl">Set up this kiosk</h1>
        {lostAccess && <ErrorNote>This device no longer has access: it was removed, or its kiosk was paired with another tablet.</ErrorNote>}
        <p className="text-lg text-muted">
          In the OpenJim console, open Settings, add a kiosk and enter its pairing code here. If someone is signed in to OpenJim in this browser, they are signed out.
        </p>
      </div>
      <form onSubmit={(event) => void pair(event)} className="space-y-4" autoComplete="off">
        <Field label="Pairing code" name="code" required maxLength={20} autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX" />
        <ErrorNote>{error}</ErrorNote>
        <BigButton type="submit" disabled={busy} style={{ width: '100%' }}>
          {busy ? 'Pairing…' : 'Pair this device'}
        </BigButton>
      </form>
    </main>
  );
}
