import { useLocalSearchParams } from 'expo-router';
import { ResultForm } from '@/components/ResultForm';
import { Button, Empty, ErrorNotice, Loading, Screen } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { useQuery } from '@/lib/useQuery';

export default function LogScreen() {
  const { partId, date } = useLocalSearchParams<{ partId: string; date: string }>();
  const { api } = useSession();
  const { orgId } = useGym();
  const query = useQuery(`log:${orgId}:${partId}`, async () => {
    const params = { path: { orgId } };
    const [training, workouts] = await Promise.all([
      unwrap(api.GET('/v1/my/orgs/{orgId}/training', { params })),
      unwrap(api.GET('/v1/my/orgs/{orgId}/workouts', { params: { ...params, query: { from: date, to: date } } })),
    ]);
    return { loadUnit: training.loadUnit, part: workouts.flatMap((w) => w.parts).find((p) => p.id === partId) };
  });

  if (query.loading) return <Loading />;
  if (!query.data?.part) {
    return (
      <Screen>
        <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
        {query.error ? null : <Empty title="This workout is no longer available">Your gym may have changed or hidden it.</Empty>}
      </Screen>
    );
  }
  const { part, loadUnit } = query.data;
  return (
    <ResultForm
      part={part}
      loadUnit={loadUnit}
      stored={part.myResult}
      onSave={async (body, result, requestId) => {
        const { records } = await unwrap(
          result
            ? api.PATCH('/v1/my/orgs/{orgId}/results/{resultId}', { params: { path: { orgId, resultId: result.id } }, body })
            : api.POST('/v1/my/orgs/{orgId}/workout-parts/{partId}/results', { params: { path: { orgId, partId: part.id } }, body: { ...body, requestId } }),
        );
        return records;
      }}
      onDelete={(result) => unwrap(api.DELETE('/v1/my/orgs/{orgId}/results/{resultId}', { params: { path: { orgId, resultId: result.id } } }))}
    />
  );
}
