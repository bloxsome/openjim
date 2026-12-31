const formats = new Map<string, Intl.DateTimeFormat>();

/**
 * `new Intl.DateTimeFormat`, made once for the same question: making one takes many times as long as using it, and a page of
 * classes asks thousands of times. Without a zone it is made anew, as the device's own can change while the app is open.
 */
export function dateFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  if (options.timeZone === undefined) return new Intl.DateTimeFormat(locale, options);
  const key = JSON.stringify([locale, options]);
  let format = formats.get(key);
  if (!format) formats.set(key, (format = new Intl.DateTimeFormat(locale, options)));
  return format;
}

/** The zone, or UTC on a device without its data, which `zoneNote` then says. Undefined stands for the device's own. */
export function knownZone(timeZone: string | undefined): string | undefined {
  if (timeZone === undefined) return undefined;
  try {
    dateFormat('en', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/** What the zone's clocks are called at that time, such as EST or GMT+1. */
export const zoneName = (iso: string | Date, timeZone: string | undefined): string =>
  dateFormat('en', { timeZone: knownZone(timeZone), timeZoneName: 'short' }).formatToParts(new Date(iso)).find((p) => p.type === 'timeZoneName')?.value ?? '';

/** " EST", to put after a time, when the device's own clock or calendar shows another; otherwise nothing. */
export function zoneNote(iso: string | Date, timeZone: string | undefined): string {
  const clock = (zone: string | undefined) => dateFormat('en', { timeZone: knownZone(zone), dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  return clock(timeZone) === clock(undefined) ? '' : ` ${zoneName(iso, timeZone)}`;
}
