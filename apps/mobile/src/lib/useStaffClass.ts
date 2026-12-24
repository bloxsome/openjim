import { toApiError, unwrap, type CoachClass, type RosterEntry, type StaffClass } from './api';
import { useSession } from './session';
import { useStaff } from './staff';
import { useQuery } from './useQuery';

/** Someone on the roster. What a coach should know before class comes with their own classes only. */
export type OnRoster = RosterEntry & { isNew?: boolean; unsigned?: string[] };

/** A class with its roster: null for a class that is gone, and no roster for those who may not see it. */
export function useStaffClass(sessionId: string) {
  const { api } = useSession();
  const { orgId, userId, can } = useStaff();
  return useQuery<{ session: StaffClass | CoachClass; roster: OnRoster[] | null } | null>(`staff-class:${orgId}:${sessionId}`, async () => {
    const params = { path: { orgId, sessionId } };
    try {
      const session = await unwrap(api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}', { params }));
      if (session.coaches.some((c) => c.userId === userId)) {
        const { roster, ...mine } = await unwrap(api.GET('/v1/orgs/{orgId}/coaching/classes/{sessionId}', { params }));
        return { session: mine, roster };
      }
      if (!can('attendance.manage') && !can('people.read')) return { session, roster: null };
      return { session, roster: await unwrap(api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/roster', { params })) };
    } catch (err) {
      if (toApiError(err).status === 404) return null;
      throw err;
    }
  });
}

/** The workout the class does, or null. */
export function useClassWorkout(sessionId: string) {
  const { api } = useSession();
  const { orgId } = useStaff();
  return useQuery(`staff-class-workout:${orgId}:${sessionId}`, async () => {
    const { workout } = await unwrap(api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/workout', { params: { path: { orgId, sessionId } } }));
    return workout;
  });
}
