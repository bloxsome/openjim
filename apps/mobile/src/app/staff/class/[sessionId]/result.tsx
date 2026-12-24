import { useLocalSearchParams } from 'expo-router';
import { ResultForm } from '@/components/ResultForm';
import { Button, Empty, ErrorNotice, Loading, Screen } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { fullName } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { useQuery } from '@/lib/useQuery';
import { useStaffClass } from '@/lib/useStaffClass';

/** One person's result for one part of the class's workout, entered by their coach. */
export default function PersonResultScreen() {
  const { sessionId, partId, personId } = useLocalSearchParams<{ sessionId: string; partId: string; personId: string }>();
  const { api } = useSession();
  const { orgId } = useStaff();
  const found = useStaffClass(sessionId);
  const query = useQuery(`class-result:${orgId}:${partId}:${personId}`, async () => {
    const params = { path: { orgId, sessionId } };
    const [settings, { workout }] = await Promise.all([
      unwrap(api.GET('/v1/orgs/{orgId}/training-settings', { params: { path: { orgId } } })),
      unwrap(api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/workout', { params })),
    ]);
    const part = workout?.parts.find((p) => p.id === partId);
    if (!workout || !part) return null;
    const results = await unwrap(api.GET('/v1/orgs/{orgId}/workouts/{workoutId}/results', { params: { path: { orgId, workoutId: workout.id } } }));
    return { loadUnit: settings.loadUnit, part, result: results.find((r) => r.partId === partId && r.person.id === personId) ?? null };
  });

  if (found.loading || query.loading) return <Loading />;
  const person = found.data?.roster?.find((r) => r.personId === personId)?.person;
  if (!query.data || !person) {
    const error = query.error ?? found.error;
    return (
      <Screen>
        <ErrorNotice error={error} action={<Button label="Try again" variant="secondary" onPress={() => void Promise.all([query.reload(), found.reload()])} />} />
        {error ? null : <Empty title="This result can no longer be entered">The workout or the roster has changed. Go back to the class to see it as it is now.</Empty>}
      </Screen>
    );
  }
  const { part, loadUnit, result: stored } = query.data;
  return (
    <ResultForm
      part={part}
      loadUnit={loadUnit}
      stored={stored}
      forPerson={fullName(person)}
      onSave={async (body, result, requestId) => {
        const { records } = await unwrap(
          result
            ? api.PATCH('/v1/orgs/{orgId}/results/{resultId}', { params: { path: { orgId, resultId: result.id } }, body })
            : api.POST('/v1/orgs/{orgId}/workout-parts/{partId}/results', { params: { path: { orgId, partId } }, body: { ...body, requestId, personId, sessionId } }),
        );
        return records;
      }}
      onDelete={(result) => unwrap(api.DELETE('/v1/orgs/{orgId}/results/{resultId}', { params: { path: { orgId, resultId: result.id } } }))}
    />
  );
}
