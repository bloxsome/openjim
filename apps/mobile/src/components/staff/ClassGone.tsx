import { useRouter } from 'expo-router';
import { Button, Empty, ErrorNotice, Screen } from '@/components/ui';
import type { Query } from '@/lib/useQuery';

/** In place of a class that could not be loaded, or is no longer there. */
export function ClassGone({ query }: { query: Query<unknown> }) {
  const router = useRouter();
  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
      {query.error ? null : <Empty title="This class is no longer on the schedule">It may have been moved.</Empty>}
      <Button label="Back to today" variant="secondary" onPress={() => router.navigate('/staff')} />
    </Screen>
  );
}
