import { formatOneRepMax, formatScore } from '@openjim/training';
import { useRouter } from 'expo-router';
import { RecordRow } from '@/components/RecordRow';
import { Button, Empty, ErrorNotice, Loading, Screen, SectionTitle } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { useQuery } from '@/lib/useQuery';

export default function RecordsScreen() {
  const { api } = useSession();
  const { orgId } = useGym();
  const router = useRouter();
  const query = useQuery(`records:${orgId}`, () => unwrap(api.GET('/v1/my/orgs/{orgId}/records', { params: { path: { orgId } } })));
  if (query.loading) return <Loading />;
  const { data } = query;
  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
      {data ? (
        <>
          <SectionTitle>Lifts</SectionTitle>
          {data.movements.length === 0 ? <Empty title="No lifts yet">Weights you log in a workout count here, and so do lifts you add yourself.</Empty> : null}
          {data.movements.map(({ movement, oneRepMax }) => (
            <RecordRow
              key={movement.id}
              name={movement.name}
              value={formatOneRepMax(oneRepMax)}
              detail={oneRepMax.estimatedFrom ? 'Estimated 1-rep max' : '1-rep max'}
              onPress={() => router.push({ pathname: '/records/movement/[movementId]', params: { movementId: movement.id } })}
            />
          ))}
          <Button label="Add a lift" variant="secondary" onPress={() => router.push('/records/add')} />
          <SectionTitle>Benchmarks</SectionTitle>
          {data.benchmarks.length === 0 ? <Empty title="No benchmarks yet">Workouts your gym repeats to measure progress show up here once you log them.</Empty> : null}
          {data.benchmarks.map(({ benchmark, best, attempts }) => (
            <RecordRow
              key={benchmark.id}
              name={benchmark.name}
              value={formatScore(best.score)}
              detail={[best.level?.name, `${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`].filter(Boolean).join(' · ')}
              onPress={() => router.push({ pathname: '/records/benchmark/[benchmarkId]', params: { benchmarkId: benchmark.id } })}
            />
          ))}
        </>
      ) : null}
    </Screen>
  );
}
