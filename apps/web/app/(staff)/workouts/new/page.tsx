'use client';

import { useEffect, useState } from 'react';
import { WorkoutForm } from '@/components/workout-form';
import { useBenchmarks, useMovements, usePrograms, useTrainingSettings } from '@/components/training-lists';
import { todayIn } from '@/lib/format';
import { ErrorNote, Loading, PageHeader } from '../../../ui';

export default function NewWorkoutPage() {
  const [programs, movements, benchmarks, settings] = [usePrograms(), useMovements(), useBenchmarks(), useTrainingSettings()];
  const [wanted, setWanted] = useState<URLSearchParams>();
  useEffect(() => setWanted(new URLSearchParams(window.location.search)), []);
  const error = programs.error ?? movements.error ?? benchmarks.error ?? settings.error;
  const ready = wanted && programs.data && movements.data && benchmarks.data && settings.data;
  const program = programs.data?.find((p) => p.id === wanted?.get('program')) ?? programs.data?.find((p) => p.active);
  return (
    <>
      <PageHeader title="New workout" subtitle="Saved as a draft. Members see it once you publish it." />
      <ErrorNote>{error}</ErrorNote>
      {!ready && !error && <Loading />}
      {ready && !program && <ErrorNote>Every program is out of use. Turn one on under Programs first.</ErrorNote>}
      {ready && program && (
        <WorkoutForm
          programs={programs.data!}
          movements={movements.data!}
          benchmarks={benchmarks.data!}
          settings={settings.data!}
          start={{ programId: program.id, date: wanted.get('date') ?? todayIn(program.timezone) }}
        />
      )}
    </>
  );
}
