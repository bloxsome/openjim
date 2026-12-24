import { newRequestId } from './api';

/**
 * The request id of a booking. Sending the same booking again without a clear
 * answer to the first try keeps the id, so that nothing is booked or charged
 * twice; a refusal, or another choice of time, makes it a new request.
 */
export class BookingRequest {
  private id = newRequestId();
  private booking = '';

  idFor(booking: { typeId: string; coachUserId: string; locationId: string; startsAt: string; personId?: string }): string {
    const { typeId, coachUserId, locationId, startsAt, personId } = booking;
    const wanted = [typeId, coachUserId, locationId, startsAt, personId].join();
    if (wanted !== this.booking) this.id = newRequestId();
    this.booking = wanted;
    return this.id;
  }

  /** `status` is that of the answer, or 0 without one. */
  answered(status: number): void {
    if (status > 0 && status < 500) this.id = newRequestId();
  }
}
