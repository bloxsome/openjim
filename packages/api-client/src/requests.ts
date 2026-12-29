/**
 * Whether a request that failed is over, so that the next try is a new one with an id of its own. Without a clear answer
 * (status 0 when none came, or 500 and up) it may have been carried out. With `already_sent` an earlier try was, with other
 * content: a new id would do it twice.
 */
export const isOver = (status: number, code?: string): boolean => status > 0 && status < 500 && code !== 'already_sent';

/**
 * The request id of a command that must not be done twice. `idFor(what)` keeps giving the same id until `answered` hears a
 * definite answer or `what` changes: when an answer is lost, or the server could not tell how it went, sending again asks
 * about the same command instead of starting another.
 *
 * Leave `what` out of a form that can be corrected between two tries: the server compares the content, and answers
 * `already_sent` when an earlier try with other content went through. The id stays then too, so that pressing the button
 * once more cannot do it a second time. Whoever wants that closes the form, looks, and starts again.
 */
export class RequestId {
  private held: { what: string; id: string } | undefined;

  /** @param newId Makes a UUID; how depends on the platform. */
  constructor(private readonly newId: () => string) {}

  idFor = (what = ''): string => {
    if (this.held?.what !== what) this.held = { what, id: this.newId() };
    return this.held.id;
  };

  answered = (status: number, code?: string): void => {
    if (isOver(status, code)) this.held = undefined;
  };
}

/**
 * What makes two bookings the same request: the same place in the calendar, for the same person. Another way to pay, or a
 * corrected name or email, is left out on purpose: after a lost answer the time may be booked already, and with the id kept
 * the server says so (`already_sent`) instead of booking it again. Another time is another booking.
 */
export const bookingKey = (b: { typeId: string; coachUserId: string; locationId: string; startsAt: string; personId?: string }): string =>
  [b.typeId, b.coachUserId, b.locationId, b.startsAt, b.personId].join();
