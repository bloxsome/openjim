'use client';

import { api } from '@/lib/api';
import { useStaff } from '@/lib/session';
import { RecordsView, type RecordsSource } from './records';

export function WorkoutsTab({ personId }: { personId: string }) {
  const { orgId } = useStaff();
  const path = { orgId, personId };
  const source: RecordsSource = {
    records: () => api.GET('/v1/orgs/{orgId}/people/{personId}/records', { params: { path } }),
    movement: (movementId) => api.GET('/v1/orgs/{orgId}/people/{personId}/records/movements/{movementId}', { params: { path: { ...path, movementId } } }),
    benchmark: (benchmarkId) => api.GET('/v1/orgs/{orgId}/people/{personId}/records/benchmarks/{benchmarkId}', { params: { path: { ...path, benchmarkId } } }),
    results: (limit, offset) => api.GET('/v1/orgs/{orgId}/people/{personId}/results', { params: { path, query: { limit, offset } } }),
  };
  return <RecordsView of={personId} source={source} />;
}
