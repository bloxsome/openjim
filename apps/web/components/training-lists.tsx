'use client';

import { api, type Benchmark, type Movement, type Program, type TrainingSettings } from '@/lib/api';
import { formatLocalTime } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';

// What the gym has set up for its workouts. Apart from workouts.tsx, so that a page with only a list to choose from does not load its dialogs.

export function usePrograms() {
  const { orgId } = useStaff();
  return useLoad<Program[]>(() => api.GET('/v1/orgs/{orgId}/programs', { params: { path: { orgId } } }), [orgId]);
}
export function useTrainingSettings() {
  const { orgId } = useStaff();
  return useLoad<TrainingSettings>(() => api.GET('/v1/orgs/{orgId}/training-settings', { params: { path: { orgId } } }), [orgId]);
}
export function useMovements() {
  const { orgId } = useStaff();
  return useLoad<Movement[]>(() => api.GET('/v1/orgs/{orgId}/movements', { params: { path: { orgId } } }), [orgId]);
}
export function useBenchmarks() {
  const { orgId } = useStaff();
  return useLoad<Benchmark[]>(() => api.GET('/v1/orgs/{orgId}/benchmarks', { params: { path: { orgId } } }), [orgId]);
}

/** Program ids that are no longer in use keep their place where one of them is already chosen. */
export const programOptions = (programs: Program[], chosen?: string | null) =>
  programs
    .filter((p) => p.active || p.id === chosen)
    .map((p) => (
      <option key={p.id} value={p.id}>
        {p.name}
      </option>
    ));

/** When the program's workouts become visible, in words. */
export function publishRule(program: Pick<Program, 'publishDaysBefore' | 'publishTime'>): string {
  const days = program.publishDaysBefore;
  const when = days === 0 ? 'On the day' : days === 1 ? 'The day before' : `${days} days before`;
  return `${when} at ${formatLocalTime(program.publishTime)}`;
}
