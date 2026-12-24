/** An iCalendar (RFC 5545) feed of a coach's classes and appointments. It names no member and gives no numbers: calendars are shared and synced to other companies. */

export interface FeedEntry {
  id: string;
  name: string;
  location: string;
  startsAt: Date;
  endsAt: Date;
  assisting: boolean;
}

const escape = (text: string) => text.replaceAll('\\', '\\\\').replaceAll(';', '\\;').replaceAll(',', '\\,').replaceAll(/\r?\n/g, '\\n');
const utc = (at: Date) => at.toISOString().replaceAll(/[-:]|\.\d{3}/g, '');

/** Lines are at most 75 octets; longer ones continue on the next, which starts with a space. Never splits a character. */
function fold(line: string): string {
  let out = '';
  let width = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (width + size > 75) {
      out += '\r\n ';
      width = 1;
    }
    out += char;
    width += size;
  }
  return out;
}

export function toCalendar(gymName: string, entries: FeedEntry[], now: Date): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//OpenJim//Coach schedule//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escape(`${gymName}: my schedule`)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    ...entries.flatMap((c) => [
      'BEGIN:VEVENT',
      `UID:${c.id}@openjim`,
      `DTSTAMP:${utc(now)}`,
      `DTSTART:${utc(c.startsAt)}`,
      `DTEND:${utc(c.endsAt)}`,
      `SUMMARY:${escape(c.assisting ? `${c.name} (assisting)` : c.name)}`,
      `LOCATION:${escape(c.location)}`,
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
