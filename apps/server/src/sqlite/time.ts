/** A time as the database keeps it. */
export const isoMicros = (at: Date | string): string => {
  const [, seconds, decimals = '', zone] = /^(.*?)(?:\.(\d+))?(Z?)$/.exec(typeof at === 'string' && /Z$/.test(at) ? at : new Date(at).toISOString())!;
  return `${seconds}.${decimals.padEnd(6, '0').slice(0, 6)}${zone}`;
};

let last = 0;
/**
 * The time now, later than any it has given before. Queues are ordered by when people joined, and a clock of
 * milliseconds, which on Cloudflare also stands still while code runs, gives several of them the same one.
 */
export function clock(): string {
  last = Math.max(Date.now() * 1000, last + 1);
  return `${new Date(Math.floor(last / 1000)).toISOString().slice(0, -1)}${String(last % 1000).padStart(3, '0')}Z`;
}
