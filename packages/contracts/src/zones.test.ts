import { afterEach, expect, it } from 'vitest';
import { dateFormat, knownZone, zoneNote } from './zones.js';

const before = process.env.TZ;
afterEach(() => {
  if (before === undefined) delete process.env.TZ;
  else process.env.TZ = before;
});

const at = new Date('2026-12-23T23:30:00Z');
const clock = { hour: 'numeric', minute: '2-digit' } as const;

it('keeps formats apart by locale, zone and options', () => {
  const newYork = dateFormat('en-US', { ...clock, timeZone: 'America/New_York' });
  expect(dateFormat('en-US', { ...clock, timeZone: 'America/New_York' })).toBe(newYork);
  expect(newYork.format(at)).toMatch(/^6:30\sPM$/);
  expect(dateFormat('en-US', { ...clock, timeZone: 'Asia/Tokyo' }).format(at)).toMatch(/^8:30\sAM$/);
  expect(dateFormat('de-DE', { ...clock, timeZone: 'America/New_York' }).format(at)).toBe('18:30');
  expect(dateFormat('en-US', { hour: 'numeric', timeZone: 'America/New_York' }).format(at)).toMatch(/^6\sPM$/);
});

it('follows the device when its zone changes', () => {
  process.env.TZ = 'America/New_York';
  expect(zoneNote(at, 'America/New_York')).toBe('');
  process.env.TZ = 'Asia/Tokyo';
  expect(zoneNote(at, 'America/New_York')).toBe(' EST');
});

it('takes UTC for a zone the device does not know, each time', () => {
  expect([knownZone('Mars/Base'), knownZone('Mars/Base'), knownZone('Asia/Tokyo'), knownZone(undefined)]).toEqual(['UTC', 'UTC', 'Asia/Tokyo', undefined]);
});
