import { formatLoad, formatOneRepMax, liftChart, parseDecimal, roundToPlates, type LoadUnit } from '@openjim/training';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ProgressChart } from '@/components/ProgressChart';
import { Segments } from '@/components/Segments';
import { Button, Card, Empty, ErrorNotice, Field, Loading, Muted, Row, Screen, SectionTitle } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { confirm } from '@/lib/confirm';
import { calendarDate } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';

export default function MovementScreen() {
  const { movementId } = useLocalSearchParams<{ movementId: string }>();
  const { api } = useSession();
  const { orgId } = useGym();
  const [reps, setReps] = useState(1);
  const { busy, error, run } = useAction();
  const query = useQuery(`movement:${orgId}:${movementId}`, () =>
    unwrap(api.GET('/v1/my/orgs/{orgId}/records/movements/{movementId}', { params: { path: { orgId, movementId } } })),
  );
  if (query.loading) return <Loading />;
  const { data } = query;
  const max = data?.oneRepMax;

  const remove = async (lift: { manualLiftId: string | null; grams: number; unit: LoadUnit; reps: number }) => {
    const ok = await confirm({ title: 'Delete this lift?', message: `${formatLoad(lift)} × ${lift.reps} no longer counts towards your records.`, confirmLabel: 'Delete lift' });
    if (!ok) return;
    void run(lift.manualLiftId!, async () => {
      await unwrap(api.DELETE('/v1/my/orgs/{orgId}/lifts/{liftId}', { params: { path: { orgId, liftId: lift.manualLiftId! } } }));
      setReps(1);
      await query.reload();
    });
  };

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
      {data && !max ? <Empty title={`No ${data.movement.name} logged`}>Log a weight in a workout, or add a lift from My records, and it shows up here.</Empty> : null}
      {data && max ? (
        <>
          <View>
            <Text accessibilityRole="header" style={styles.title}>
              {data.movement.name}
            </Text>
            <Text style={styles.hero}>{formatOneRepMax(max)}</Text>
            <Muted>{max.estimatedFrom ? `1-rep max, estimated from ${formatLoad(max.estimatedFrom)} × ${max.estimatedFrom.reps}` : '1-rep max'}</Muted>
          </View>
          <Card>
            {data.maxes.length > 1 ? (
              <>
                <Muted>Reps, at least</Muted>
                <Segments
                  label="Reps, at least"
                  options={[...new Set([1, ...data.maxes.map((m) => m.reps)])].map((r) => ({ id: String(r), name: String(r) }))}
                  value={String(reps)}
                  onChange={(id) => setReps(Number(id))}
                />
              </>
            ) : null}
            <ProgressChart key={reps} chart={liftChart(data.lifts, reps)} title="Heaviest set per day" />
          </Card>
          <SectionTitle>Best weights</SectionTitle>
          <Card>
            {data.maxes.map((m) => (
              <Row key={m.reps} label={m.reps === 1 ? '1 rep' : `${m.reps} reps`} value={`${formatLoad(m.lift)}, ${calendarDate(m.lift.on)}`} />
            ))}
          </Card>
          <SectionTitle>Percentages</SectionTitle>
          <Percentages max={max} />
          <SectionTitle>Every set</SectionTitle>
          <ErrorNotice error={error} />
          <Card>
            {data.lifts.map((lift, i) => (
              <View key={i} style={styles.lift}>
                <View style={styles.grow}>
                  <Text style={styles.text}>
                    {formatLoad(lift)} × {lift.reps}
                  </Text>
                  <Muted>
                    {calendarDate(lift.on)} · {lift.workoutTitle ?? 'Added by you'}
                  </Muted>
                </View>
                {lift.manualLiftId ? (
                  <Button
                    label="Delete"
                    accessibilityLabel={`Delete ${formatLoad(lift)} × ${lift.reps}`}
                    variant="link"
                    busy={busy === lift.manualLiftId}
                    disabled={busy !== null}
                    onPress={() => void remove(lift)}
                  />
                ) : null}
              </View>
            ))}
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

function Percentages({ max }: { max: { grams: number; unit: LoadUnit } }) {
  const [custom, setCustom] = useState('');
  const load = (percent: number) => formatLoad({ grams: roundToPlates((max.grams * percent) / 100, max.unit), unit: max.unit });
  const typed = parseDecimal(custom, 1);
  return (
    <Card>
      <Muted>Rounded to weights a barbell can be loaded to.</Muted>
      <View style={styles.table}>
        {[95, 90, 85, 80, 75, 70, 65, 60, 55, 50].map((p) => (
          <View key={p} style={styles.percent}>
            <Muted>{p}%</Muted>
            <Text style={styles.text}>{load(p)}</Text>
          </View>
        ))}
      </View>
      <View style={styles.custom}>
        <View style={styles.grow}>
          <Field label="Another percentage" keyboardType="decimal-pad" value={custom} onChangeText={setCustom} />
        </View>
        <Text style={[styles.text, styles.answer]}>{typed !== null && typed > 0 && typed <= 200 ? load(typed) : ''}</Text>
      </View>
    </Card>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  title: { ...theme.type.heading, color: color.text },
  hero: { fontSize: 34, lineHeight: 38, fontWeight: '800', letterSpacing: -1, fontVariant: ['tabular-nums'], color: color.text },
  text: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  grow: { flex: 1 },
  lift: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: space.md },
  table: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  percent: { width: '46%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.border },
  custom: { flexDirection: 'row', alignItems: 'flex-end', gap: space.md },
  answer: { flex: 1, paddingBottom: 14 },
});
