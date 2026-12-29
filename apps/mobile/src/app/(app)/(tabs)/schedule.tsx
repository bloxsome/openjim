import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { availabilityLabel, myStateLabel } from '@/components/ClassState';
import { MyBookings } from '@/components/MyBookings';
import { WorkoutLink } from '@/components/WorkoutLink';
import { Badge, Button, Capacity, Empty, ErrorNotice, Loading, Screen, useTextStyles } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { calendarLong, calendarNumber, calendarWeekday, dayIn, timeRangeIn, withCoaches } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { scheduleDays, scheduleRange } from '@/lib/schedule';
import { useSession } from '@/lib/session';
import { spoken } from '@/lib/spoken';
import { makeStyles } from '@/lib/theme';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';

const VIEWS = [
  { id: 'classes', name: 'Classes' },
  { id: 'bookings', name: 'My bookings' },
] as const;

/** The gym's classes, and beside them what you have booked: two views of one tab. */
export default function ScheduleScreen() {
  const styles = useStyles();
  const router = useRouter();
  // In the address, so that a link or another screen can open either view.
  const view = useLocalSearchParams<{ view?: string }>().view === 'bookings' ? 'bookings' : 'classes';
  const show = (next: (typeof VIEWS)[number]['id']) => router.setParams({ view: next });
  return (
    <View style={styles.flex}>
      <View style={styles.viewBar}>
        <View accessibilityRole="tablist" style={styles.views}>
          {VIEWS.map((v) => {
            const selected = v.id === view;
            return (
              <Pressable
                key={v.id}
                accessibilityRole="tab"
                accessibilityLabel={v.name}
                accessibilityState={{ selected }}
                // The web build does not turn accessibilityState into ARIA, so say it this way too.
                aria-selected={selected}
                onPress={() => show(v.id)}
                style={({ pressed }) => [styles.view, selected && styles.viewSelected, pressed && styles.pressed]}
              >
                <Text style={[styles.viewText, selected && styles.viewTextSelected]}>{v.name}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {view === 'bookings' ? <MyBookings onBrowse={() => show('classes')} /> : <Classes />}
    </View>
  );
}

function Classes() {
  const styles = useStyles();
  const text = useTextStyles();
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
    <>
      <View style={styles.dayBar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.days} accessibilityRole="tablist">
          {days.map((d) => {
            const active = d.day === day;
            const count = d.sessions.length;
            const weekday = d.day === today ? 'Today' : calendarWeekday(d.day);
            return (
              <Pressable
                key={d.day}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                aria-selected={active}
                accessibilityLabel={spoken(`${weekday} ${calendarNumber(d.day)}`, calendarLong(d.day), `${count} ${count === 1 ? 'class' : 'classes'}`)}
                onPress={() => setPicked(d.day)}
                style={({ pressed }) => [styles.day, active && styles.dayActive, pressed && styles.pressed]}
              >
                <Text style={[styles.dayName, active && styles.dayTextActive]}>{weekday}</Text>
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
          <Empty title={day === today ? 'No more classes today' : 'No classes this day'}>Days with a dot have classes. Pick one above to see what {gym.orgName} has on.</Empty>
        ) : null}
        {sessions.length > 0 ? (
          <View style={styles.list}>
            {sessions.map((session, i) => {
              const mine = query.data?.mine.get(session.id);
              const state = mine && myStateLabel(mine);
              const notIncluded = !mine && session.access.refusal?.reason === 'not_covered' && 'Not included in what you have';
              const availability = mine && session.bookedCount >= session.capacity ? 'Full' : availabilityLabel(session);
              return (
                <Pressable
                  key={session.id}
                  accessibilityRole="button"
                  accessibilityLabel={spoken(session.name, state, timeRangeIn(session, session.timezone), withCoaches(session), notIncluded, availability)}
                  accessibilityHint="Opens the class"
                  onPress={() => router.push({ pathname: '/class/[sessionId]', params: { sessionId: session.id } })}
                  style={({ pressed }) => [styles.item, i > 0 && styles.divider, pressed && styles.pressed]}
                >
                  <View style={styles.itemHead}>
                    <Text style={[text.heading, styles.itemName]}>{session.name}</Text>
                    {state ? <Badge label={state} tone={mine.checkedIn ? 'success' : mine.status === 'waitlisted' ? 'neutral' : 'brand'} /> : null}
                  </View>
                  <Text style={[text.body, styles.figures]}>{timeRangeIn(session, session.timezone)}</Text>
                  {session.coaches.length > 0 ? <Text style={text.muted}>{withCoaches(session)}</Text> : null}
                  {notIncluded ? <Text style={text.muted}>{notIncluded}</Text> : null}
                  <Capacity booked={session.bookedCount} capacity={session.capacity} caption={availability} style={styles.capacity} />
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {coaching.data?.length ? <Button label="Book with a coach" variant="secondary" onPress={() => router.push('/appointment/book')} /> : null}
      </Screen>
    </>
  );
}

const useStyles = makeStyles(({ color, radius, space, type }) => ({
  figures: type.figures,
  flex: { flex: 1, backgroundColor: color.background },
  viewBar: { backgroundColor: color.surface, paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: space.sm },
  views: { flexDirection: 'row', width: '100%', maxWidth: 640, alignSelf: 'center', padding: 2, gap: 2, borderRadius: radius.md, backgroundColor: color.surfaceSunken },
  view: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md - 2, borderWidth: 1, borderColor: 'transparent' },
  viewSelected: { backgroundColor: color.surface, borderColor: color.borderStrong },
  viewText: { ...type.strong, color: color.textMuted },
  viewTextSelected: { fontWeight: '700', color: color.text },
  dayBar: { backgroundColor: color.surface, borderBottomWidth: 1, borderBottomColor: color.border },
  days: { paddingHorizontal: space.md, paddingBottom: space.sm, gap: space.xs },
  day: {
    minWidth: 56,
    minHeight: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    paddingHorizontal: space.sm,
    paddingVertical: space.sm,
    gap: 2,
  },
  dayActive: { backgroundColor: color.brand },
  dayName: { ...type.small, color: color.textMuted, fontWeight: '600' },
  dayNumber: { ...type.title, ...type.figures, color: color.text },
  dayTextActive: { color: color.brandText },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dotOn: { backgroundColor: color.brand },
  dotActive: { backgroundColor: color.brandText },
  pressed: { opacity: 0.7 },
  heading: { ...type.title, color: color.text },
  list: { backgroundColor: color.surface, borderColor: color.border, borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  item: { minHeight: 64, paddingHorizontal: space.lg, paddingVertical: space.md, gap: 2 },
  divider: { borderTopWidth: 1, borderTopColor: color.border },
  itemHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  itemName: { flex: 1 },
  capacity: { marginTop: space.xs },
}));
