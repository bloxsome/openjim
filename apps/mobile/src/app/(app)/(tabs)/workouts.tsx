import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Segments } from '@/components/Segments';
import { Button, Empty, ErrorNotice, Loading, Muted, Screen } from '@/components/ui';
import { WorkoutParts } from '@/components/WorkoutParts';
import { unwrap } from '@/lib/api';
import { calendarLong, calendarShort, dayIn, shiftDay } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useQuery } from '@/lib/useQuery';

const ALL = 'all';

export default function WorkoutsScreen() {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId, gym } = useGym();
  const router = useRouter();
  /** Null follows the gym's today, also when the app stays open past midnight. */
  const [chosen, setChosen] = useState<string | null>(null);
  const [programId, setProgramId] = useState(ALL);

  const query = useQuery(`workouts:${orgId}:${chosen ?? 'today'}`, async () => {
    const on = (day: string) => unwrap(api.GET('/v1/my/orgs/{orgId}/workouts', { params: { path: { orgId }, query: { from: day, to: day } } }));
    // The server says which day it is, but the phone almost always knows too, so the workouts do not wait for that.
    const expected = chosen ?? dayIn(Date.now(), gym.timezone);
    const [training, found] = await Promise.all([unwrap(api.GET('/v1/my/orgs/{orgId}/training', { params: { path: { orgId } } })), on(expected)]);
    const day = chosen ?? training.today;
    return { training, day, workouts: day === expected ? found : await on(day) };
  });

  if (!query.data) {
    if (query.loading) return <Loading label="Loading the workout…" />;
    return (
      <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
        <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
      </Screen>
    );
  }
  const { training, day, workouts } = query.data;
  const { today, programs } = training;
  const go = (next: string) => setChosen(next === today ? null : next);
  const shown = workouts.filter((w) => programId === ALL || w.program.id === programId);

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <View style={styles.days}>
        <Button label="←" accessibilityLabel="Previous day" variant="secondary" style={styles.arrow} onPress={() => go(shiftDay(day, -1))} />
        <View style={styles.day}>
          <Text accessibilityRole="header" style={[styles.title, styles.centered]}>
            {day === today ? 'Today' : calendarShort(day)}
          </Text>
          {day === today ? <Muted>{calendarLong(day)}</Muted> : null}
        </View>
        <Button label="→" accessibilityLabel="Next day" variant="secondary" style={styles.arrow} onPress={() => go(shiftDay(day, 1))} />
      </View>
      {day !== today ? <Button label="Back to today" variant="link" onPress={() => setChosen(null)} /> : null}
      {programs.length > 1 ? (
        <Segments label="Program" options={[{ id: ALL, name: 'All' }, ...programs]} value={programId} onChange={setProgramId} />
      ) : null}
      <ErrorNotice error={query.error} />
      {shown.length === 0 ? (
        <Empty title="No workout for this day">{day >= today ? `${gym.orgName} may not have published it yet.` : 'Look at another day with the arrows above.'}</Empty>
      ) : null}
      {shown.map((w) => (
        <View key={w.id} style={styles.workout}>
          <View>
            <Text accessibilityRole="header" style={styles.title}>
              {w.title}
            </Text>
            {programs.length > 1 ? <Muted>{w.program.name}</Muted> : null}
          </View>
          <WorkoutParts workout={w} today={today} />
        </View>
      ))}
      <Button label="My records" variant="secondary" onPress={() => router.push('/records')} />
    </Screen>
  );
}

const useStyles = makeStyles(({ color, space, type }) => ({
  days: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  arrow: { minWidth: 52, paddingHorizontal: space.md },
  day: { flex: 1, alignItems: 'center' },
  title: { ...type.heading, color: color.text },
  centered: { textAlign: 'center' },
  workout: { gap: space.md },
}));
