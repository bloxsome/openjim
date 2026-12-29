/** No word on how it went: nothing arrived (0), it took too long, or the server or something before it failed. */
const isLost = (status: number): boolean => status === 0 || status === 408 || status >= 500;

/** Given before the server looks at the request id, so it says nothing about an earlier try: not signed in, not allowed, too often, or malformed. */
const isAtTheDoor = (status: number, code?: string): boolean => [401, 403, 425, 429].includes(status) || code === 'validation_failed';

/**
 * The request id of a command that must not be done twice. `idFor(what)` gives the same id until `answered` hears how the
 * command went or `what` changes: when an answer is lost, or the server could not tell how it went, sending again asks
 * about the same command instead of starting another.
 *
 * Leave `what` out of a form that can be corrected between two tries: the server compares the content, and answers
 * `already_sent` when an earlier try with other content went through. The id stays then too, so that pressing the button
 * once more cannot do it a second time. Whoever wants that closes the form, or calls `startOver`, looks, and starts again.
 */
export class RequestId {
  /** `open` while the last try has no answer, `doubt` once a try may have been carried out without anyone hearing of it. */
  private held: { what: string; id: string; open: boolean; doubt: boolean } | undefined;

  /** @param newId Makes a UUID; how depends on the platform. */
  constructor(private readonly newId: () => string) {}

  /** Call it once for every try, as it is sent: a try that `answered` never hears about counts as lost. */
  idFor = (what = ''): string => {
    if (this.held?.what !== what) this.held = { what, id: this.newId(), open: false, doubt: false };
    if (this.held.open) this.held.doubt = true;
    this.held.open = true;
    return this.held.id;
  };

  /** Returns whether it is now known how every try went. If not, only sending the same again can tell. */
  answered = (status: number, code?: string): boolean => {
    if (!this.held) return !isLost(status);
    if (isLost(status)) {
      this.held.doubt = true;
      return false;
    }
    this.held.open = false;
    if (code === 'already_sent') return true;
    if (isAtTheDoor(status, code)) return !this.held.doubt;
    this.held = undefined;
    return true;
  };

  /** The person begins anew, knowing what became of the last one. */
  startOver = (): void => {
    this.held = undefined;
  };
}

/**
 * What makes two bookings the same request: the same place in the calendar, for the same person. Another way to pay, or a
 * corrected name or email, is left out on purpose: after a lost answer the time may be booked already, and with the id kept
 * the server says so (`already_sent`) instead of booking it again. Another time is another booking.
 */
export const bookingKey = (b: { typeId: string; coachUserId: string; locationId: string; startsAt: string; personId?: string }): string =>
  [b.typeId, b.coachUserId, b.locationId, b.startsAt, b.personId].join();
