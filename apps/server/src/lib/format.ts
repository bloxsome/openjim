import { formatMoney } from '@openjim/contracts';

/** Amounts, dates and times as people read them in messages, in US English. */

// Newer ICU data puts non-breaking and narrow spaces in "6:00 PM" and "CHF 50.00"; one of those makes a text message cost double.
const plainSpaces = (text: string): string => text.replace(/[\u00a0\u202f]/g, ' ');

/** Making a formatter costs some fifty times what using it does, and a schedule or report writes hundreds of dates. */
function remembered(options: Intl.DateTimeFormatOptions): (zone: string) => Intl.DateTimeFormat {
  const formatters = new Map<string, Intl.DateTimeFormat>();
  return (zone) => {
    let formatter = formatters.get(zone);
    if (!formatter) formatters.set(zone, (formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone })));
    return formatter;
  };
}

const dayIn = remembered({ weekday: 'long', month: 'long', day: 'numeric' });
const clockIn = remembered({ hour: 'numeric', minute: '2-digit' });
const dateIn = remembered({ month: 'short', day: 'numeric' });

/** Minor units to an amount such as "$49.00" or "¥4,900". */
export const formatAmount = (minor: number, currency: string): string => plainSpaces(formatMoney(minor, currency, 'en-US'));

/** "Tuesday, March 4" on the calendar in `zone`. */
export const formatDay = (instant: Date, zone: string): string => plainSpaces(dayIn(zone).format(instant));

/** "6:00 PM" on a clock in `zone`. */
export const formatClock = (instant: Date, zone: string): string => plainSpaces(clockIn(zone).format(instant));

/** "Dec 24" for a calendar date. */
export const formatDate = (date: string): string => dateIn('UTC').format(new Date(`${date}T12:00:00Z`));

/** "Dec 24", or "Dec 24 to Dec 26". */
export const formatDates = (from: string, to: string): string => (from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`);
