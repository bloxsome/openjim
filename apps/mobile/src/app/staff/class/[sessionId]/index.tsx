import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CheckIn, type CheckinResult } from '@/components/staff/CheckIn';
import { ClassGone } from '@/components/staff/ClassGone';
import { PartView } from '@/components/WorkoutParts';
import { Badge, Button, Capacity, Card, Empty, ErrorNotice, Loading, Muted, Notice, Screen, SectionTitle } from '@/components/ui';
import { calendarLong, dayIn, fullName, timeRangeIn } from '@/lib/format';
import { checkinNews } from '@/lib/refusals';
import { useStaff } from '@/lib/staff';
import { coachLine, partsToLog } from '@/lib/staffClasses';
import { theme } from '@/lib/theme';
import { useNow } from '@/lib/useNow';
import { useClassWorkout, useStaffClass, type OnRoster } from '@/lib/useStaffClass';

export default function StaffClassScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const { can, placeOf } = useStaff();
  const router = useRouter();
  const now = useNow();
  const [news, setNews] = useState<{ tone: 'success' | 'neutral'; text: string } | null>(null);
  const query = useStaffClass(sessionId);
  const workout = useClassWorkout(sessionId);

  if (query.loading) return <Loading />;
  if (!query.data) return <ClassGone query={query} />;
  const { session: s, roster } = query.data;
  const zone = s.timezone;
  const canceled = s.status === 'canceled';
  const booked = roster?.filter((r) => r.status === 'booked') ?? [];
  const waiting = roster?.filter((r) => r.status === 'waitlisted') ?? [];
  const here = booked.filter((r) => r.checkedIn).length;
  const mayCheckIn = can('attendance.manage') && !canceled;
  const mayLog = can('result.manage') && !canceled && roster !== null && partsToLog(workout.data, s, now).length > 0;

  const checkedIn = (r: OnRoster) => (result: CheckinResult) => {
    setNews({ tone: result.checkin.problems.length > 0 ? 'neutral' : 'success', text: checkinNews(r.person.firstName, s.name, result) });
    void query.reload();
  };
  const line = (r: OnRoster) => {
    const about = (
      <>
        <Text style={styles.person}>{fullName(r.person)}</Text>
        {r.isNew || r.trial || r.waitlistPosition ? (
          <View style={styles.badges}>
            {r.waitlistPosition ? <Badge label={`Waitlist #${r.waitlistPosition}`} /> : null}
            {r.isNew ? <Badge label="New here" tone="brand" /> : null}
            {r.trial ? <Badge label="Free trial" /> : null}
          </View>
        ) : null}
        {r.unsigned?.length ? <Text style={styles.unsigned}>Not signed: {r.unsigned.join(', ')}</Text> : null}
      </>
    );
    return (
      <Card key={r.id}>
        {mayCheckIn ? (
          <CheckIn target={{ personId: r.personId, sessionId }} name={fullName(r.person)} what={s.name} done={r.checkedIn} onDone={checkedIn(r)}>
            {about}
          </CheckIn>
        ) : (
          <View style={styles.line}>
            <View style={styles.about}>{about}</View>
            {r.checkedIn ? <Badge label="Checked in" tone="success" /> : null}
          </View>
        )}
      </Card>
    );
  };

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void Promise.all([query.refresh(), workout.reload()])}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          {s.name}
        </Text>
        <Text style={styles.when}>{calendarLong(dayIn(s.startsAt, zone))}</Text>
        <Text style={styles.when}>{timeRangeIn(s, zone)}</Text>
        <Text style={styles.when}>{[placeOf(s.locationId), coachLine(s.coaches)].filter(Boolean).join(' · ')}</Text>
        {canceled ? <Badge label="Canceled" tone="danger" /> : s.cover ? <Badge label="Looking for cover" tone="brand" /> : null}
      </View>
      <ErrorNotice error={query.error} />
      {news ? <Notice tone={news.tone}>{news.text}</Notice> : null}
      {mayLog ? <Button label="Enter results" onPress={() => router.push({ pathname: '/staff/class/[sessionId]/results', params: { sessionId } })} /> : null}
      {mayCheckIn && can('people.read') ? (
        <Button label="Add someone" variant="secondary" onPress={() => router.push({ pathname: '/staff/class/[sessionId]/add', params: { sessionId } })} />
      ) : null}

      {roster ? (
        <>
          <SectionTitle>{canceled ? 'Roster' : `${here} of ${booked.length} here`}</SectionTitle>
          {canceled ? (
            <Muted>
              {s.bookedCount} of {s.capacity} spots booked
            </Muted>
          ) : (
            <View style={styles.booked}>
              <Muted>Booked</Muted>
              <Capacity booked={s.bookedCount} capacity={s.capacity} waitlist={waiting.length} />
            </View>
          )}
          {booked.length === 0 ? <Empty title={canceled ? 'This class was canceled' : 'Nobody is booked yet'}>{canceled ? 'Its bookings were canceled.' : 'People appear here as they book.'}</Empty> : null}
          {booked.map(line)}
          {waiting.length > 0 ? <SectionTitle>Waitlist</SectionTitle> : null}
          {waiting.map(line)}
        </>
      ) : (
        <Muted>
          {s.bookedCount} of {s.capacity} spots booked. Your role does not show you who is booked.
        </Muted>
      )}

      <ErrorNotice error={workout.error} />
      {workout.data ? (
        <>
          <SectionTitle>{`Workout: ${workout.data.title}`}</SectionTitle>
          {workout.data.visible ? null : <Muted>Members cannot see this workout yet.</Muted>}
          {workout.data.coachNotes ? <Notice title="Coach notes">{workout.data.coachNotes}</Notice> : null}
          {workout.data.description ? <Text style={styles.description}>{workout.data.description}</Text> : null}
          {workout.data.parts.map((part) => (
            <PartView key={part.id} part={part} />
          ))}
        </>
      ) : null}
    </Screen>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  header: { gap: space.xs },
  booked: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  title: { ...theme.type.title, color: color.text },
  when: { fontSize: font.size.md, color: color.textMuted },
  person: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  unsigned: { fontSize: font.size.sm, color: color.danger },
  line: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  about: { flex: 1, gap: 2 },
  description: { fontSize: font.size.md, color: color.text, lineHeight: 22 },
});
