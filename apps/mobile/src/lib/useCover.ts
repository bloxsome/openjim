import { unwrap, type CoverRequest } from './api';
import { useSession } from './session';
import { useStaff } from './staff';
import { useQuery } from './useQuery';

/** Colleagues' classes this coach was asked to take and has not answered for. */
export function useCover() {
  const { api } = useSession();
  const { orgId, gym, userId } = useStaff();
  return useQuery<CoverRequest[]>(`cover:${orgId}`, async () => {
    if (!gym.coach) return [];
    const open = await unwrap(api.GET('/v1/orgs/{orgId}/cover-requests', { params: { path: { orgId }, query: { status: 'open', mine: 'true' } } }));
    return open.filter((c) => c.coach.userId !== userId && c.asked.some((a) => a.userId === userId && !a.answer));
  });
}
