'use client';

import { RecordsView, type RecordsSource } from '@/components/records';
import { api, type MyTraining } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { LoadError, Loading } from '../../ui';

export default function MemberRecordsPage() {
  const { orgId } = useMembership();
  const training = useLoad<MyTraining>(() => api.GET('/v1/my/orgs/{orgId}/training', { params: { path: { orgId } } }), [orgId]);
  if (!training.data) return training.error ? <LoadError error={training.error} onRetry={training.reload} /> : <Loading />;
  const source: RecordsSource = {
    records: () => api.GET('/v1/my/orgs/{orgId}/records', { params: { path: { orgId } } }),
    movement: (movementId) => api.GET('/v1/my/orgs/{orgId}/records/movements/{movementId}', { params: { path: { orgId, movementId } } }),
    benchmark: (benchmarkId) => api.GET('/v1/my/orgs/{orgId}/records/benchmarks/{benchmarkId}', { params: { path: { orgId, benchmarkId } } }),
    results: (limit, offset) => api.GET('/v1/my/orgs/{orgId}/results', { params: { path: { orgId }, query: { limit, offset } } }),
    own: { orgId, today: training.data.today, loadUnit: training.data.loadUnit },
  };
  return (
    <div className="mx-auto max-w-3xl">
      <RecordsView of={orgId} source={source} />
    </div>
  );
}
