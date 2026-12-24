/** A code still held up after it was read is not read again until it has been out of sight for this long. */
const FORGET_AFTER_MS = 10_000;

/** Tells a camera, which sees the same code many times a second, whether what it reads now is new. */
export function newReadings(): (value: string, now?: number) => boolean {
  let last = { value: '', at: 0 };
  return (value, now = Date.now()) => {
    const isNew = value !== last.value || now - last.at > FORGET_AFTER_MS;
    last = { value, at: now };
    return isNew;
  };
}
