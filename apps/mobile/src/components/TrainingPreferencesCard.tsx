import { LOAD_UNITS } from '@openjim/training';
import { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { Segments } from '@/components/Segments';
import { Card, ErrorNotice, Muted, SwitchRow } from '@/components/ui';
import { unwrap, type MyTraining } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useTheme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import type { Query } from '@/lib/useQuery';

type Change = { loadUnit?: MyTraining['loadUnit']; showOnLeaderboards?: boolean; divisionIds?: string[] };

/** Units and who sees the member's results. Each choice saves by itself and goes back if that fails. */
export function TrainingPreferencesCard({ query, orgId }: { query: Query<MyTraining>; orgId: string }) {
  const { color } = useTheme();
  const { api } = useSession();
  const { busy, error, run } = useAction();
  /** The choice being saved, shown right away. */
  const [pending, setPending] = useState<Partial<MyTraining>>({});
  const data = query.data && { ...query.data, ...pending };

  const save = (body: Change, shown: Partial<MyTraining>) => {
    setPending(shown);
    void run('save', async () => {
      const saved = await unwrap(api.PATCH('/v1/my/orgs/{orgId}/training', { params: { path: { orgId } }, body }));
      query.update(() => saved);
    }).finally(() => setPending({}));
  };

  return (
    <Card>
      <ErrorNotice error={query.error} />
      {!data && query.loading ? <ActivityIndicator accessibilityLabel="Loading your workout settings…" color={color.brandInk} /> : null}
      {data ? (
        <>
          <Muted>Weights in</Muted>
          <Segments label="Weights in" options={LOAD_UNITS.map((id) => ({ id, name: id }))} value={data.loadUnit} onChange={(loadUnit) => save({ loadUnit }, { loadUnit })} />
          <SwitchRow
            label="Show me on leaderboards"
            hint="Others see your first name, the initial of your last name and your result. Private results are never shown."
            value={data.showOnLeaderboards}
            disabled={busy !== null}
            onChange={(showOnLeaderboards) => save({ showOnLeaderboards }, { showOnLeaderboards })}
          />
          {data.divisions.length > 0 ? <Muted>Leaderboard groups are optional. You are listed when somebody filters by a group you are in.</Muted> : null}
          {data.divisions.map((d) => (
            <SwitchRow
              key={d.id}
              label={d.name}
              value={d.mine}
              disabled={busy !== null}
              onChange={(mine) => {
                const divisions = data.divisions.map((x) => (x.id === d.id ? { ...x, mine } : x));
                save({ divisionIds: divisions.filter((x) => x.mine).map((x) => x.id) }, { divisions });
              }}
            />
          ))}
        </>
      ) : null}
      <ErrorNotice error={error} />
    </Card>
  );
}
