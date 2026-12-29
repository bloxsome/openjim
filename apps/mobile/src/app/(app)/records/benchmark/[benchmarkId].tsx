import { benchmarkChart, formatScore } from '@openjim/training';
import { useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { ProgressChart } from '@/components/ProgressChart';
import { RecordHero } from '@/components/RecordHero';
import { Badge, Button, Card, Empty, ErrorNotice, Loading, Muted, Screen, SectionTitle } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { calendarDate } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useQuery } from '@/lib/useQuery';

export default function BenchmarkScreen() {
  const styles = useStyles();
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
          <RecordHero name={data.benchmark.name} best={formatScore(best.score)} detail={['Best', best.level?.name, calendarDate(best.on)].filter(Boolean).join(' · ')} />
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

const useStyles = makeStyles(({ color, space, font }) => ({
  attempt: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  score: { fontSize: font.size.md, fontWeight: '700', color: color.text },
  note: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
}));
