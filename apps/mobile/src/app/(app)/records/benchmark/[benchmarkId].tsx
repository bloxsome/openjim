import { benchmarkChart, formatScore } from '@openjim/training';
import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { ProgressChart } from '@/components/ProgressChart';
import { Badge, Button, Card, Empty, ErrorNotice, Loading, Muted, Screen, SectionTitle } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { calendarDate } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useQuery } from '@/lib/useQuery';

export default function BenchmarkScreen() {
  const { benchmarkId } = useLocalSearchParams<{ benchmarkId: string }>();
  const { api } = useSession();
  const { orgId } = useGym();
  const query = useQuery(`benchmark:${orgId}:${benchmarkId}`, () =>
    unwrap(api.GET('/v1/my/orgs/{orgId}/records/benchmarks/{benchmarkId}', { params: { path: { orgId, benchmarkId } } })),
  );
  if (query.loading) return <Loading />;
  const { data } = query;
  const best = data?.best;
  const chart = data && benchmarkChart(data.attempts, data.repsPerRound);
  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
      {data && !best ? <Empty title={`No ${data.benchmark.name} logged`}>Log your result the next time it is the workout of the day.</Empty> : null}
      {data && best ? (
        <>
          <View>
            <Text accessibilityRole="header" style={styles.title}>
              {data.benchmark.name}
            </Text>
            <Text style={styles.hero}>{formatScore(best.score)}</Text>
            <Muted>{['Best', best.level?.name, calendarDate(best.on)].filter(Boolean).join(' · ')}</Muted>
          </View>
          {chart && chart.points.length > 0 ? (
            <Card>
              <ProgressChart chart={chart} title={chart.kind === 'time' ? 'Finishing time, lower is better' : 'Every attempt'} />
            </Card>
          ) : null}
          <SectionTitle>Every attempt</SectionTitle>
          {data.attempts.map((a) => (
            <Card key={a.resultId}>
              <View style={styles.attempt}>
                <Text style={styles.score}>{formatScore(a.score)}</Text>
                {a.level ? <Badge label={a.level.name} /> : null}
                {a.resultId === best.resultId ? <Badge label="Best" tone="success" /> : null}
              </View>
              <Muted>{calendarDate(a.on)}</Muted>
              {a.note ? <Text style={styles.note}>{a.note}</Text> : null}
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  title: { ...theme.type.heading, color: color.text },
  hero: { fontSize: 34, lineHeight: 38, fontWeight: '800', letterSpacing: -1, fontVariant: ['tabular-nums'], color: color.text },
  attempt: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  score: { fontSize: font.size.md, fontWeight: '700', color: color.text },
  note: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
});
