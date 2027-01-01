import { toApiError, unwrap, type CoachClass, type RosterEntry, type StaffClass } from './api';
import { useSession } from './session';
import { useStaff } from './staff';
import { useQuery } from './useQuery';

/** Someone on the roster. What a coach should know before class comes with their own classes only. */
export type OnRoster = RosterEntry & { isNew?: boolean; unsigned?: string[] };

/** A class with its roster: null for a class that is gone, and no roster for those who may not see it. */
export function useStaffClass(sessionId: string) {
  const { api } = useSession();
  const { orgId, gym, can } = useStaff();
  return useQuery<{ session: StaffClass | CoachClass; roster: OnRoster[] | null } | null>(`staff-class:${orgId}:${sessionId}`, async () => {
    const params = { path: { orgId, sessionId } };
    // For a coach first as a class of their own, which most they open are. That answer has everything.
    const own = gym.coach ? await unlessGone(unwrap(api.GET('/v1/orgs/{orgId}/coaching/classes/{sessionId}', { params }))) : null;
    if (own) {
      const { roster, ...session } = own;
      return { session, roster };
    }
    const mayRead = can('attendance.manage') || can('people.read');
    const [session, roster] = await Promise.all([
      unlessGone(unwrap(api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}', { params }))),
      mayRead ? unlessGone(unwrap(api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/roster', { params }))) : null,
    ]);
    return session && { session, roster };
  });
}

/** The answer, or null where the server says there is no such thing. */
const unlessGone = <T>(answer: Promise<T>): Promise<T | null> =>
  answer.catch((err: unknown) => {
    if (toApiError(err).status === 404) return null;
    throw err;
  });

/** The workout the class does, or null. */
export function useClassWorkout(sessionId: string) {
  const { api } = useSession();
  const { orgId } = useStaff();
  return useQuery(`staff-class-workout:${orgId}:${sessionId}`, async () => {
    const { workout } = await unwrap(api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/workout', { params: { path: { orgId, sessionId } } }));
    return workout;
  });
}
