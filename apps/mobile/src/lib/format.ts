import type { ClassSession, PaymentMethod, Plan } from './api';

/** Formats an amount held in the currency's minor unit (cents for USD, whole yen for JPY). */
export function money(minor: number, currency: string): string {
  try {
    const format = new Intl.NumberFormat(undefined, { style: 'currency', currency });
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
    return format.format(minor / 10 ** digits);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

type Times = Pick<ClassSession, 'startsAt' | 'endsAt'>;

// People read the clock and calendar of the gym, wherever their phone is: the zone of a class's or appointment's location, or the
// gym's own for everything else.

/** The zone, or UTC on a device without its data, which `zoneName` then says. What an older app remembers of a gym has no zone: the phone's then. */
const known = (timeZone: string | undefined) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
};
const zoned = (options: Intl.DateTimeFormatOptions) => (iso: string | Date, timeZone: string | undefined) =>
  new Intl.DateTimeFormat(undefined, { ...options, timeZone: known(timeZone) }).format(new Date(iso));

/** "6:30 PM" */
export const timeIn = zoned({ hour: 'numeric', minute: '2-digit' });
/** "Dec 23, 2026" */
export const dateIn = zoned({ year: 'numeric', month: 'short', day: 'numeric' });
const weekdayIn = zoned({ weekday: 'short', month: 'short', day: 'numeric' });
const dayAndTime = zoned({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const part = (at: Date, options: Intl.DateTimeFormatOptions, type: Intl.DateTimeFormatPartTypes) =>
  new Intl.DateTimeFormat('en-US', options).formatToParts(at).find((p) => p.type === type)?.value ?? '';
/** What the zone's clocks are called at that time, such as EST or GMT+1. */
export const zoneName = (iso: string | Date, timeZone: string) => part(new Date(iso), { timeZone: known(timeZone), timeZoneName: 'short' }, 'timeZoneName');
/** " EST", to put after a time, when the phone's own clock or calendar shows another; otherwise nothing. */
export const zoneNote = (iso: string | Date, timeZone: string) =>
  dayAndTime(iso, timeZone) === dayAndTime(iso, undefined) ? '' : ` ${zoneName(iso, timeZone)}`;

/** The calendar date (YYYY-MM-DD) in a zone. */
export function dayIn(at: string | Date | number, timeZone: string): string {
  const options = { timeZone: known(timeZone), year: 'numeric', month: '2-digit', day: '2-digit' } as const;
  return (['year', 'month', 'day'] as const).map((type) => part(new Date(at), options, type)).join('-');
}

// These name the zone themselves when it is not the phone's.

/** "Wed, Dec 23, 6:30 PM" */
export const dayTimeIn = (iso: string, timeZone: string) => `${dayAndTime(iso, timeZone)}${zoneNote(iso, timeZone)}`;
/** "6:30 PM – 7:30 PM" */
export const timeRangeIn = ({ startsAt, endsAt }: Times, timeZone: string) => `${timeIn(startsAt, timeZone)} – ${timeIn(endsAt, timeZone)}${zoneNote(startsAt, timeZone)}`;
/** "Wed, Dec 23, 6:30 PM – 7:30 PM" */
export const whenIn = (at: Times, timeZone: string) => `${weekdayIn(at.startsAt, timeZone)}, ${timeRangeIn(at, timeZone)}`;

// Calendar dates (YYYY-MM-DD) name a day at the gym, whatever time zone the phone is in.
const calendar = (options: Intl.DateTimeFormatOptions) => {
  const format = zoned(options);
  return (day: string) => format(`${day}T12:00:00Z`, 'UTC');
};
export const calendarLong = calendar({ weekday: 'long', month: 'long', day: 'numeric' });
export const calendarShort = calendar({ weekday: 'short', month: 'short', day: 'numeric' });
export const calendarDate = calendar({ year: 'numeric', month: 'short', day: 'numeric' });
export const calendarWeekday = calendar({ weekday: 'short' });
export const calendarNumber = calendar({ day: 'numeric' });
export function shiftDay(day: string, by: number): string {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + by);
  return at.toISOString().slice(0, 10);
}

export function spotsLeft(session: Pick<ClassSession, 'capacity' | 'bookedCount'>): number {
  return Math.max(0, session.capacity - session.bookedCount);
}

/** What a plan costs, tax included. */
export function planTerms(plan: Plan): string {
  const price = money(plan.totalAmount, plan.currency);
  if (plan.kind === 'recurring' && plan.intervalUnit) {
    const n = plan.intervalCount ?? 1;
    return n === 1 ? `${price} per ${plan.intervalUnit}` : `${price} every ${n} ${plan.intervalUnit}s`;
  }
  return price;
}

/** "With Alex Doe", or null while nobody is assigned. A substitute shows as soon as there is one. */
export const withCoaches = (session: { coaches: Array<{ name: string }> }): string | null =>
  session.coaches.length ? `With ${session.coaches.map((c) => c.name).join(' and ')}` : null;

export function planCredits(plan: Plan): string {
  const [one, many] = !plan.appointmentTypes?.length ? ['class', 'classes'] : plan.classTypes?.length === 0 ? ['session', 'sessions'] : ['visit', 'visits'];
  const classes = (n: number) => `${n} ${n === 1 ? one : many}`;
  if (plan.classCredits === null) return `Unlimited ${many}`;
  if (plan.kind === 'recurring') return `${classes(plan.classCredits)} per ${plan.intervalCount && plan.intervalCount > 1 ? 'period' : (plan.intervalUnit ?? 'period')}`;
  const expiry = plan.expiresAfterDays ? `, use within ${plan.expiresAfterDays} days` : '';
  return `${classes(plan.classCredits)}${expiry}`;
}

/** What a plan admits to, or null for one that admits to every class and open gym. */
export function planLimits(plan: Plan): string | null {
  const appointments = plan.appointmentTypes.map((t) => t.name);
  if (!plan.classTypes) {
    const all = ['All classes', ...appointments].join(', ');
    return plan.openGym ? (appointments.length ? `${all} and open gym` : null) : `${all}, no open gym`;
  }
  return `Only ${[...plan.classTypes.map((t) => t.name), ...appointments].join(', ')}${plan.openGym ? ' and open gym' : ''}`;
}

export const taxLabel = (tax: { name: string; percentage: number }): string => `${tax.name} (${tax.percentage}%)`;

/** "Includes $13.31 Sales tax (8.875%)", or null when the plan is not taxed. */
export const planTax = (plan: Plan): string | null => (plan.tax ? `Includes ${money(plan.taxAmount, plan.currency)} ${taxLabel(plan.tax)}` : null);

const title = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export function methodLabel(method: PaymentMethod): string {
  const name = method.brand ? title(method.brand) : title(method.kind);
  return method.last4 ? `${name} ending ${method.last4}` : name;
}

export const statusLabel = (status: string) => title(status);
export const invoiceTone = { paid: 'success', open: 'brand', void: 'neutral', uncollectible: 'danger' } as const;
export const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`.trim();
