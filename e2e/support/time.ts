/**
 * The zone where it is about noon right now. Browsers and gyms in the tests live there,
 * so that "in ten minutes" is always today and the tests do not fail around midnight.
 * (In Etc names the sign is reversed: Etc/GMT+5 is five hours behind UTC.)
 */
export const ZONE = (() => {
  const ahead = 12 - new Date().getUTCHours();
  return ahead === 0 ? 'Etc/GMT' : `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
})();

export const inMinutes = (n: number) => new Date(Date.now() + n * 60_000);
export const inDays = (n: number) => inMinutes(n * 24 * 60);

/** The date (YYYY-MM-DD) and time (HH:MM) clocks in a zone show at an instant, as form fields take them. */
export function wallClock(at: Date, timeZone = ZONE): { date: string; time: string } {
  const [date, time] = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(at).split(' ');
  return { date: date!, time: time! };
}

/** The date (YYYY-MM-DD) in the tests' zone, `days` from today. */
export const dateIn = (days: number) => wallClock(inDays(days)).date;

/** When clocks in the tests' zone show `time` (HH:MM) on the day that is `days` from today, whatever hour the run starts or ends in. */
export function dayAt(days: number, time: string): Date {
  const asUtc = new Date(`${dateIn(days)}T${time}:00Z`);
  const shown = wallClock(asUtc);
  // The zone is a whole number of hours from UTC all year, so how far its clocks are off is the same at any moment.
  return new Date(2 * asUtc.getTime() - new Date(`${shown.date}T${shown.time}:00Z`).getTime());
}

/** The next time clocks in a zone show `time` (HH:MM), at least a day from now. */
export function nextTime(time: string, timeZone: string): Date {
  const at = inDays(1);
  at.setUTCSeconds(0, 0);
  while (wallClock(at, timeZone).time !== time) at.setUTCMinutes(at.getUTCMinutes() + 1);
  return at;
}

/** The time as people read it on screen, e.g. "6:30 PM". */
export const clockTime = (at: Date, timeZone = ZONE) => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(at);
/** The day as people read it on screen, e.g. "Wednesday, December 23". */
export const dayName = (at: Date, timeZone = ZONE) => new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(at);
