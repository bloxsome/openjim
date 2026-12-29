/** The zone, or UTC on a device without its data, which `zoneNote` then says. Undefined stands for the device's own. */
export function knownZone(timeZone: string | undefined): string | undefined {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/** What the zone's clocks are called at that time, such as EST or GMT+1. */
export const zoneName = (iso: string | Date, timeZone: string | undefined): string =>
  new Intl.DateTimeFormat('en', { timeZone: knownZone(timeZone), timeZoneName: 'short' }).formatToParts(new Date(iso)).find((p) => p.type === 'timeZoneName')?.value ?? '';

/** " EST", to put after a time, when the device's own clock or calendar shows another; otherwise nothing. */
export function zoneNote(iso: string | Date, timeZone: string | undefined): string {
  const clock = (zone: string | undefined) => new Intl.DateTimeFormat('en', { timeZone: knownZone(zone), dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  return clock(timeZone) === clock(undefined) ? '' : ` ${zoneName(iso, timeZone)}`;
}
