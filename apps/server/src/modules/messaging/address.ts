import { isE164 } from '@openjim/provider-kit';
import { addDays, localDate, localTime, zonedTimeToUtc } from '../../lib/time.js';

/**
 * A phone number as people write it, in the international form providers need.
 * Undefined when it cannot be a phone number.
 */
export function toE164(raw: string, countryCode: string): string | undefined {
  const trimmed = raw.trim();
  if (/[^\d\s().+/-]/.test(trimmed)) return undefined;
  let digits = trimmed.replace(/\D/g, '');
  let value: string;
  if (trimmed.startsWith('+')) value = `+${digits}`;
  else if (digits.startsWith('00')) value = `+${digits.slice(2)}`;
  else {
    // National form. North America writes an optional leading 1, most others a trunk 0.
    if (countryCode === '1') {
      if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
      if (digits.length !== 10) return undefined;
    } else digits = digits.replace(/^0/, '');
    value = `+${countryCode}${digits}`;
  }
  return isE164(value) ? value : undefined;
}

/** `now`, or when quiet hours end if they are running. Equal start and end means none. */
export function afterQuietHours(now: Date, zone: string, start: string, end: string): Date {
  if (start === end) return now;
  const time = localTime(now, zone);
  const overnight = start > end;
  const quiet = overnight ? time >= start || time < end : time >= start && time < end;
  if (!quiet) return now;
  const today = localDate(now, zone);
  return zonedTimeToUtc(overnight && time >= start ? addDays(today, 1) : today, end, zone);
}
