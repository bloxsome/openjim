/** Amounts, dates and times as people read them in messages, in US English. */

// Newer ICU data puts non-breaking and narrow spaces in "6:00 PM" and "CHF 50.00"; one of those makes a text message cost double.
const plainSpaces = (text: string): string => text.replace(/[\u00a0\u202f]/g, ' ');

/** Minor units to an amount such as "$49.00" or "¥4,900". */
export function formatAmount(minor: number, currency: string): string {
  try {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    return plainSpaces(format.format(minor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2)));
  } catch {
    // Any three characters are accepted as a currency when a plan is created.
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

/** "Tuesday, March 4" on the calendar in `zone`. */
export const formatDay = (instant: Date, zone: string): string =>
  plainSpaces(new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'long', month: 'long', day: 'numeric' }).format(instant));

/** "6:00 PM" on a clock in `zone`. */
export const formatClock = (instant: Date, zone: string): string =>
  plainSpaces(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(instant));

/** "Dec 24" for a calendar date. */
export const formatDate = (date: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));

/** "Dec 24", or "Dec 24 to Dec 26". */
export const formatDates = (from: string, to: string): string => (from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`);
