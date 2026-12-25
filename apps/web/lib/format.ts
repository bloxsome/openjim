/** Number of decimal places the currency uses (2 for USD, 0 for JPY, 3 for KWD). */
export function currencyDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** Minor units (cents) to a localized amount such as $49.00. */
export function formatMoney(minor: number, currency: string): string {
  const digits = currencyDigits(currency);
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(minor / 10 ** digits);
  } catch {
    return `${minorToInput(minor, currency)} ${currency}`;
  }
}

/** Minor units to a plain decimal string for an input, e.g. 4900 -> "49.00". Uses no floating point. */
export function minorToInput(minor: number, currency: string): string {
  const digits = currencyDigits(currency);
  const sign = minor < 0 ? '-' : '';
  const whole = String(Math.abs(Math.trunc(minor)));
  if (digits === 0) return sign + whole;
  const padded = whole.padStart(digits + 1, '0');
  return `${sign}${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}

/**
 * A typed amount in major units ("49", "49.5", "1,234.56") to minor units, exactly.
 * Works on the digits, never on a float. Returns null if it is not a valid amount for the currency.
 * A comma may only set off thousands: whoever writes 49,50 means 49.50, and must not be taken to mean 4950.
 */
export function parseMoney(input: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  const match = /^(\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d*))?$/.exec(input.trim());
  if (!match) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > digits) return null;
  const minor = Number(match[1]!.replaceAll(',', '') + fraction.padEnd(digits, '0'));
  return Number.isSafeInteger(minor) ? minor : null;
}

export function moneyHint(currency: string): string {
  const digits = currencyDigits(currency);
  return digits === 0 ? `Whole ${currency} only` : `In ${currency}, up to ${digits} decimal places`;
}

export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The zone, or UTC in a browser that does not have it, which `zoneNote` then says. Undefined stands for the browser's own. */
function known(timeZone: string | undefined): string | undefined {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

const fmt = (iso: string | Date, options: Intl.DateTimeFormatOptions, timeZone?: string): string =>
  new Intl.DateTimeFormat(undefined, { ...options, timeZone: known(timeZone) }).format(new Date(iso));

// People read the clock and calendar of the gym, wherever they are, so each of these asks for a zone: that of the class's or
// appointment's location, or the gym's own for everything else. Undefined, the browser's, is for while neither is loaded.

/** 6:30 PM */
export const formatTime = (iso: string | Date, timeZone: string | undefined) => fmt(iso, { hour: 'numeric', minute: '2-digit' }, timeZone);
/** Dec 23, 2026 */
export const formatDate = (iso: string | Date, timeZone: string | undefined) => fmt(iso, { year: 'numeric', month: 'short', day: 'numeric' }, timeZone);
const DATE_TIME = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const;
const DAY_TIME = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const;

/** What the zone's clocks are called at that time, such as EST or GMT+1. */
export const zoneAbbreviation = (iso: string | Date, timeZone: string | undefined): string =>
  new Intl.DateTimeFormat('en', { timeZone: known(timeZone), timeZoneName: 'short' }).formatToParts(new Date(iso)).find((p) => p.type === 'timeZoneName')?.value ?? '';

/** " EST", to put after a time, when the browser's own clock or calendar shows another; otherwise nothing. */
export const zoneNote = (iso: string | Date, timeZone: string | undefined): string =>
  fmt(iso, DATE_TIME, timeZone) === fmt(iso, DATE_TIME) ? '' : ` ${zoneAbbreviation(iso, timeZone)}`;

// These name the zone themselves when it is not the browser's.

/** Dec 23, 2026, 6:30 PM */
export const formatDateTime = (iso: string | Date, timeZone: string | undefined) => fmt(iso, DATE_TIME, timeZone) + zoneNote(iso, timeZone);
/** Wed, Dec 23, 6:30 PM */
export const formatDayTime = (iso: string | Date, timeZone: string | undefined) => fmt(iso, DAY_TIME, timeZone) + zoneNote(iso, timeZone);
/** 6:30 PM to 7:30 PM */
export const formatTimeRange = (at: { startsAt: string; endsAt: string }, timeZone: string | undefined) =>
  `${formatTime(at.startsAt, timeZone)} to ${formatTime(at.endsAt, timeZone)}${zoneNote(at.startsAt, timeZone)}`;
/** Wed, Dec 23, 6:30 PM to 7:30 PM */
export const formatDayTimeRange = (at: { startsAt: string; endsAt: string }, timeZone: string | undefined) =>
  `${fmt(at.startsAt, DAY_TIME, timeZone)} to ${formatTime(at.endsAt, timeZone)}${zoneNote(at.startsAt, timeZone)}`;

function zonedParts(date: Date, timeZone: string | undefined) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: known(timeZone),
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return { year: part('year'), month: part('month'), day: part('day'), hour: part('hour'), minute: part('minute'), second: part('second') };
}

/** The numbers in "2026-12-23" or "18:30". One that is missing is NaN, as is one that is not a number. */
const numbers = (value: string, separator: '-' | ':'): number[] => value.split(separator).map(Number);

/** Midnight UTC of a YYYY-MM-DD date, or of the day so many days after it. */
function utcDay(date: string, days = 0): number {
  const [y = NaN, m = NaN, d = NaN] = numbers(date, '-');
  return Date.UTC(y, m - 1, d + days);
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const pad = (n: number) => String(n).padStart(2, '0');

/** The calendar date (YYYY-MM-DD) an instant falls on in a zone. */
export function dayKey(iso: string | Date, timeZone: string | undefined): string {
  const p = zonedParts(typeof iso === 'string' ? new Date(iso) : iso, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export const todayIn = (timeZone: string | undefined): string => dayKey(new Date(), timeZone);

/** Wall-clock HH:MM an instant shows in a zone. */
export function timeKey(iso: string | Date, timeZone: string | undefined): string {
  const p = zonedParts(typeof iso === 'string' ? new Date(iso) : iso, timeZone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * The instant at which a zone's clocks show the given date and time, by the same rules as the
 * API uses for class series: a time shown twice is the first of the two, and a time the clocks
 * skip is the moment they skip to.
 */
export function zonedToInstant(date: string, time: string, timeZone: string): Date {
  const [hh = NaN, mm = NaN] = numbers(time, ':');
  const wall = utcDay(date) + hh * 60 * MINUTE_MS + mm * MINUTE_MS;
  const offsetAt = (instant: number) => {
    const p = zonedParts(new Date(instant), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - instant;
  };
  // A day to either side is past any clock change that could affect this reading.
  const guesses = [wall - offsetAt(wall - DAY_MS), wall - offsetAt(wall + DAY_MS)];
  let before = Math.min(...guesses);
  let after = Math.max(...guesses);
  const match = [before, after].find((instant) => instant + offsetAt(instant) === wall);
  if (match !== undefined) return new Date(match);
  // Skipped: the change lies between the two guesses. Clocks change on a whole minute.
  const old = offsetAt(before);
  while (after - before > MINUTE_MS) {
    const middle = before + Math.floor((after - before) / (2 * MINUTE_MS)) * MINUTE_MS;
    if (offsetAt(middle) === old) before = middle;
    else after = middle;
  }
  return new Date(after);
}

/** Calendar arithmetic on YYYY-MM-DD strings. */
export function addDays(date: string, days: number): string {
  return new Date(utcDay(date, days)).toISOString().slice(0, 10);
}

/** The Monday on or before a date. */
export function weekStart(date: string): string {
  const weekday = new Date(utcDay(date)).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

/** A calendar date (no time, no zone) such as a series start date: "Wed, Dec 23, 2026". */
export function formatCalendarDate(date: string): string {
  return fmt(`${date}T12:00:00Z`, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }, 'UTC');
}

/** "Wed, Dec 23, 2026", or "Wed, Dec 23, 2026 to Fri, Dec 25, 2026". */
export const formatDateRange = (from: string, to: string): string => (from === to ? formatCalendarDate(from) : `${formatCalendarDate(from)} to ${formatCalendarDate(to)}`);

/** 90 -> "1.5 h", as pay is worked out in hours. */
export const formatHours = (minutes: number): string => `${Number((minutes / 60).toFixed(2))} h`;

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
export const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** "18:30" -> "6:30 PM" */
export function formatLocalTime(hhmm: string): string {
  const [h = NaN, m = NaN] = numbers(hhmm, ':');
  return fmt(new Date(Date.UTC(2000, 0, 1, h, m)), { hour: 'numeric', minute: '2-digit' }, 'UTC');
}

export const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`.trim();

/** A trimmed form value, or undefined when the field was left empty. */
export function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** A whole number from a form field; null when empty, NaN when not a whole number. */
export function wholeNumber(form: FormData, name: string): number | null {
  const value = text(form, name);
  if (value === undefined) return null;
  return /^\d+$/.test(value) ? Number(value) : NaN;
}

export function planTerms(plan: {
  kind: 'recurring' | 'pack' | 'drop_in';
  intervalUnit: 'week' | 'month' | 'year' | null;
  intervalCount: number | null;
  classCredits: number | null;
  expiresAfterDays: number | null;
  classTypes?: unknown[] | null;
  appointmentTypes?: unknown[];
}): string {
  const [one, many] = !plan.appointmentTypes?.length ? ['class', 'classes'] : plan.classTypes?.length === 0 ? ['session', 'sessions'] : ['visit', 'visits'];
  const credits = plan.classCredits === null ? `unlimited ${many}` : `${plan.classCredits} ${plan.classCredits === 1 ? one : many}`;
  if (plan.kind === 'recurring') {
    const n = plan.intervalCount ?? 1;
    const every = n === 1 ? `every ${plan.intervalUnit}` : `every ${n} ${plan.intervalUnit}s`;
    return `Billed ${every} · ${credits}${plan.classCredits === null ? '' : ' per period'}`;
  }
  const expiry = plan.expiresAfterDays === null ? 'never expires' : `expires after ${plan.expiresAfterDays} days`;
  return `${plan.kind === 'pack' ? (many === 'classes' ? 'Class pack' : 'Pack') : 'Drop-in'} · ${credits} · ${expiry}`;
}

/** What a plan admits to, or undefined for one that admits to every class and open gym. */
export function planLimits(plan: { classTypes: Array<{ name: string }> | null; appointmentTypes: Array<{ name: string }>; openGym: boolean }): string | undefined {
  const appointments = plan.appointmentTypes.map((t) => t.name);
  if (!plan.classTypes) {
    const all = ['All classes', ...appointments].join(', ');
    return plan.openGym ? (appointments.length ? `${all} and open gym` : undefined) : `${all}, no open gym`;
  }
  return `Only ${[...plan.classTypes.map((t) => t.name), ...appointments].join(', ')}${plan.openGym ? ' and open gym' : ''}`;
}

/** "Sales tax (8.875%)" */
export const taxLabel = (tax: { name: string; percentage: number }): string => `${tax.name} (${tax.percentage}%)`;

/** How tax changes, or does not change, what a buyer pays for a plan; undefined when it is not taxed. */
export function taxTerms(plan: {
  currency: string;
  taxAmount: number;
  totalAmount: number;
  tax: { name: string; percentage: number; inclusive: boolean } | null;
}): string | undefined {
  if (!plan.tax) return undefined;
  const tax = `${formatMoney(plan.taxAmount, plan.currency)} ${taxLabel(plan.tax)}`;
  return plan.tax.inclusive ? `Includes ${tax}` : `${formatMoney(plan.totalAmount, plan.currency)} with ${tax}`;
}

/** Everything a buyer should know about a plan besides its price. */
export const planHint = (plan: Parameters<typeof planTerms>[0] & Parameters<typeof planLimits>[0] & Parameters<typeof taxTerms>[0]): string =>
  [planTerms(plan), planLimits(plan), taxTerms(plan)].filter(Boolean).join(' · ');
