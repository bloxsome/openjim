'use client';

import { useParams } from 'next/navigation';
import { WorkoutForm } from '@/components/workout-form';
import { useBenchmarks, useMovements, usePrograms, useTrainingSettings } from '@/components/training-lists';
import { api, type Workout } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ErrorNote, Loading, PageHeader } from '../../../../ui';

export default function EditWorkoutPage() {
  const { workoutId } = useParams<{ workoutId: string }>();
  const { orgId } = useStaff();
  const workout = useLoad<Workout>(() => api.GET('/v1/orgs/{orgId}/workouts/{workoutId}', { params: { path: { orgId, workoutId } } }), [orgId, workoutId]);
  const [programs, movements, benchmarks, settings] = [usePrograms(), useMovements(), useBenchmarks(), useTrainingSettings()];
  const error = workout.error ?? programs.error ?? movements.error ?? benchmarks.error ?? settings.error;
  const ready = workout.data && programs.data && movements.data && benchmarks.data && settings.data;
  return (
    <>
      <PageHeader title="Edit workout" />
      <ErrorNote>{error}</ErrorNote>
      {!ready && !error && <Loading />}
      {ready && (
        <WorkoutForm
          workout={workout.data}
          programs={programs.data!}
          movements={movements.data!}
          benchmarks={benchmarks.data!}
          settings={settings.data!}
          start={{ programId: workout.data!.program.id, date: workout.data!.date }}
        />
      )}
    </>
  );
}
