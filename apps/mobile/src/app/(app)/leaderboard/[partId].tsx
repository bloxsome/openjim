import { formatScore } from '@openjim/training';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Segments } from '@/components/Segments';
import { Button, Card, Empty, ErrorNotice, Loading, Muted, Notice, Screen } from '@/components/ui';
import { unwrap, type Leaderboard } from '@/lib/api';
import { timeIn } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useQuery } from '@/lib/useQuery';

const ALL = 'all';

export default function LeaderboardScreen() {
  const styles = useStyles();
  const { partId } = useLocalSearchParams<{ partId: string }>();
  const { api } = useSession();
  const { orgId } = useGym();
  const [filters, setFilters] = useState({ levelId: ALL, sessionId: ALL, divisionId: ALL });
  /** Kept while another filter loads, so that the filters do not disappear under the finger. */
  const [known, setKnown] = useState<Leaderboard['filters']>();
  const query = useQuery(`leaderboard:${orgId}:${partId}:${Object.values(filters).join()}`, async () => {
    const chosen = Object.fromEntries(Object.entries(filters).filter(([, id]) => id !== ALL));
    const board = await unwrap(api.GET('/v1/my/orgs/{orgId}/workout-parts/{partId}/leaderboard', { params: { path: { orgId, partId }, query: chosen } }));
    setKnown(board.filters);
    return board;
  });
  const board = query.data;
  if (query.loading && !known) return <Loading />;

  const filter = (key: keyof typeof filters, label: string, all: string, options: Array<{ id: string; name: string }>, atLeast: number) =>
    options.length >= atLeast ? (
      <Segments label={label} options={[{ id: ALL, name: all }, ...options]} value={filters[key]} onChange={(id) => setFilters({ ...filters, [key]: id })} />
    ) : null;

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      {board ? (
        <Text accessibilityRole="header" style={styles.title}>
          {board.part.title}
        </Text>
      ) : null}
      {known ? (
        <>
          {filter('levelId', 'Level', 'All levels', known.levels, 2)}
          {filter('sessionId', 'Class', 'All classes', known.sessions.map((s) => ({ id: s.id, name: `${timeIn(s.startsAt, s.timezone)} ${s.name}` })), 1)}
          {filter('divisionId', 'Group', 'Everyone', known.divisions, 1)}
        </>
      ) : null}
      <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
      {query.loading ? <Loading /> : null}
      {board?.hidden ? (
        <Notice>
          {`Your result, ${formatScore(board.hidden.score)}${board.hidden.level ? ` (${board.hidden.level.name})` : ''}, is not listed because ${
            board.hidden.reason === 'private' ? 'you marked it private' : 'you are not shown on leaderboards'
          }.`}
        </Notice>
      ) : null}
      {board && board.entries.length === 0 ? <Empty title="No results to show yet">Log your result from the workout and it appears here.</Empty> : null}
      {board && board.entries.length > 0 ? (
        <Card style={styles.list}>
          {board.entries.map((e) => (
            <View key={e.resultId} style={[styles.entry, e.isMe && styles.me]}>
              <Text style={styles.rank}>{e.rank}</Text>
              <View style={styles.name}>
                <Text style={[styles.text, e.isMe && styles.strong]}>{e.isMe ? `${e.name} (you)` : e.name}</Text>
                {e.level ? <Muted>{e.level.name}</Muted> : null}
              </View>
              <Text style={[styles.text, styles.strong]}>{formatScore(e.score)}</Text>
            </View>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

const useStyles = makeStyles(({ color, radius, space, type, font }) => ({
  title: { ...type.title, color: color.text },
  list: { padding: space.sm, gap: 0 },
  entry: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48, paddingHorizontal: space.sm, paddingVertical: space.xs, borderRadius: radius.sm },
  me: { backgroundColor: color.brandSoft },
  rank: { width: 28, textAlign: 'right', fontSize: font.size.md, color: color.textMuted, fontVariant: ['tabular-nums'] },
  name: { flex: 1 },
  text: { fontSize: font.size.md, color: color.text },
  strong: { fontWeight: '700' },
}));
