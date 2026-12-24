import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ClassState } from '@/components/ClassState';
import { WorkoutLink } from '@/components/WorkoutLink';
import { Button, Empty, ErrorNotice, Loading, Screen } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { calendarLong, calendarNumber, calendarWeekday, dayIn, timeRangeIn, withCoaches } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { scheduleDays, scheduleRange } from '@/lib/schedule';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';

export default function ScheduleScreen() {
  const { api } = useSession();
  const { orgId, gym } = useGym();
  const router = useRouter();
  const now = useNow();
  const today = dayIn(now, gym.timezone);
  /** The day they picked. Until then, and once that day is gone, today. */
  const [picked, setPicked] = useState<string>();

  const query = useQuery(`schedule:${orgId}:${today}`, async () => {
    const path = { orgId };
    const [sessions, reservations] = await Promise.all([
      unwrap(api.GET('/v1/my/orgs/{orgId}/class-sessions', { params: { path, query: scheduleRange(today) } })),
      unwrap(api.GET('/v1/my/orgs/{orgId}/reservations', { params: { path } })),
    ]);
    return { sessions, mine: new Map(reservations.map((r) => [r.sessionId, r])) };
  });

  // An extra: the schedule does not wait for it, and says nothing if it fails.
  const workouts = useQuery(`today:${orgId}:${today}`, async () => {
    const training = await unwrap(api.GET('/v1/my/orgs/{orgId}/training', { params: { path: { orgId } } }));
    return unwrap(api.GET('/v1/my/orgs/{orgId}/workouts', { params: { path: { orgId }, query: { from: training.today, to: training.today } } }));
  });

  const coaching = useQuery(`coaching:${orgId}`, () => unwrap(api.GET('/v1/my/orgs/{orgId}/appointment-types', { params: { path: { orgId } } })));

  const days = useMemo(() => scheduleDays(query.data?.sessions ?? [], today, now), [query.data, today, now]);

  if (query.loading) return <Loading label="Loading the schedule…" />;
  const { day, sessions } = days.find((d) => d.day === picked) ?? days.find((d) => d.day === today)!;

  return (
    <View style={styles.flex}>
      <View style={styles.dayBar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.days} accessibilityRole="tablist">
          {days.map((d) => {
            const active = d.day === day;
            const count = d.sessions.length;
            return (
              <Pressable
                key={d.day}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${d.day === today ? 'Today, ' : ''}${calendarLong(d.day)}, ${count} ${count === 1 ? 'class' : 'classes'}`}
                onPress={() => setPicked(d.day)}
                style={({ pressed }) => [styles.day, active && styles.dayActive, pressed && styles.pressed]}
              >
                <Text style={[styles.dayName, active && styles.dayTextActive]}>{d.day === today ? 'Today' : calendarWeekday(d.day)}</Text>
                <Text style={[styles.dayNumber, active && styles.dayTextActive]}>{calendarNumber(d.day)}</Text>
                <View style={[styles.dot, count > 0 && (active ? styles.dotActive : styles.dotOn)]} />
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <Screen refreshing={query.refreshing} onRefresh={() => void Promise.all([query.refresh(), workouts.reload()])}>
        <Text accessibilityRole="header" style={styles.heading}>
          {calendarLong(day)}
        </Text>
        <ErrorNotice error={query.error} />
        {day === today ? workouts.data?.map((w) => <WorkoutLink key={w.id} workout={w} onPress={() => router.navigate('/workouts')} />) : null}
        {sessions.length === 0 && !query.error ? (
          <Empty title={day === today ? 'No more classes today' : 'No classes this day'}>Pick another day to see what {gym.orgName} has on.</Empty>
        ) : null}
        {sessions.map((session) => {
          const mine = query.data?.mine.get(session.id);
          return (
            <Pressable
              key={session.id}
              accessibilityRole="button"
              accessibilityLabel={[session.name, timeRangeIn(session, session.timezone), withCoaches(session)].filter(Boolean).join(', ')}
              accessibilityHint="Opens the class"
              onPress={() => router.push({ pathname: '/class/[sessionId]', params: { sessionId: session.id } })}
              style={({ pressed }) => [styles.card, pressed && styles.pressed]}
            >
              <View style={styles.cardMain}>
                <Text style={styles.name}>{session.name}</Text>
                <Text style={styles.time}>{timeRangeIn(session, session.timezone)}</Text>
                {session.coaches.length > 0 ? <Text style={styles.time}>{withCoaches(session)}</Text> : null}
                {!mine && session.access.refusal?.reason === 'not_covered' ? <Text style={styles.time}>Not included in what you have</Text> : null}
              </View>
              <ClassState session={session} reservation={mine} />
            </Pressable>
          );
        })}
        {coaching.data?.length ? <Button label="Book with a coach" variant="secondary" onPress={() => router.push('/appointment/book')} /> : null}
      </Screen>
    </View>
  );
}

const { color, radius, space, font } = theme;
const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: color.background },
  dayBar: { backgroundColor: color.surface, borderBottomWidth: 1, borderBottomColor: color.border },
  days: { paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.sm },
  day: {
    minWidth: 56,
    minHeight: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.border,
    paddingHorizontal: space.sm,
    paddingVertical: space.sm,
    gap: 2,
  },
  dayActive: { backgroundColor: color.brand, borderColor: color.brand },
  dayName: { fontSize: font.size.sm, color: color.textMuted, fontWeight: '600' },
  dayNumber: { fontSize: font.size.lg, color: color.text, fontWeight: '700' },
  dayTextActive: { color: color.brandText },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dotOn: { backgroundColor: color.brand },
  dotActive: { backgroundColor: color.brandText },
  pressed: { opacity: 0.75 },
  heading: { fontSize: font.size.lg, fontWeight: '700', color: color.text },
  card: {
    minHeight: 64,
    backgroundColor: color.surface,
    borderColor: color.border,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  cardMain: { flex: 1, gap: 2 },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  time: { fontSize: font.size.sm, color: color.textMuted },
});
