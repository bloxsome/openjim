import { unwrap } from './api';
import { useGym } from './gym';
import { useSession } from './session';
import { useQuery } from './useQuery';

/** Whether the gym takes messages in the app, and has answered something not read yet. */
export function useGymMessages() {
  const { api } = useSession();
  const { orgId } = useGym();
  return useQuery(`messages-state:${orgId}`, () => unwrap(api.GET('/v1/my/orgs/{orgId}/conversation/state', { params: { path: { orgId } } })));
}
