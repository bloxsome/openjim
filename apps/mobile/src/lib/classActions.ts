import type { ApiClient } from '@openjim/api-client';
import { unwrap } from './api';
import type { CheckinTarget } from './checkin';

/** The member's own booking calls, shared by the screens that show bookings. */
export function classActions(api: ApiClient, orgId: string) {
  const path = { orgId };
  return {
    /** Books a spot, or a waitlist place when the class is full. */
    book: (sessionId: string) => unwrap(api.POST('/v1/my/orgs/{orgId}/reservations', { params: { path }, body: { sessionId } })),
    cancel: (reservationId: string) =>
      unwrap(api.DELETE('/v1/my/orgs/{orgId}/reservations/{reservationId}', { params: { path: { orgId, reservationId } } })),
    visits: async () => {
      const [reservations, appointments] = await Promise.all([
        unwrap(api.GET('/v1/my/orgs/{orgId}/reservations', { params: { path } })),
        unwrap(api.GET('/v1/my/orgs/{orgId}/appointments', { params: { path } })),
      ]);
      return { reservations, appointments };
    },
    cancelAppointment: (bookingId: string) => unwrap(api.DELETE('/v1/my/orgs/{orgId}/appointments/{bookingId}', { params: { path: { orgId, bookingId } } })),
    checkinRules: () => unwrap(api.GET('/v1/my/orgs/{orgId}/checkin-settings', { params: { path } })),
    /** `gymCode` is the code shown at the gym, for gyms that ask for it. */
    checkIn: (target: CheckinTarget, gymCode?: string) =>
      unwrap(api.POST('/v1/my/orgs/{orgId}/checkins', { params: { path }, body: { ...target, ...(gymCode ? { gymCode } : {}) } })),
  };
}
