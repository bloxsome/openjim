import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { CheckIn, type CheckinResult } from '@/components/staff/CheckIn';
import { ClassGone } from '@/components/staff/ClassGone';
import { ClassHeader } from '@/components/ClassHeader';
import { PartView } from '@/components/WorkoutParts';
import { Badge, Button, Capacity, Card, Empty, ErrorNotice, Loading, Muted, Notice, Screen, SectionTitle } from '@/components/ui';
import type { StaffWorkout } from '@/lib/api';
import { fullName } from '@/lib/format';
import { checkinNews } from '@/lib/refusals';
import { useStaff } from '@/lib/staff';
import { coachLine, partsToLog } from '@/lib/staffClasses';
import { makeStyles } from '@/lib/theme';
import { useNow } from '@/lib/useNow';
import { useClassWorkout, useStaffClass, type OnRoster } from '@/lib/useStaffClass';

export default function StaffClassScreen() {
  const styles = useStyles();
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
  const line = (r: OnRoster) => <RosterLine key={r.id} entry={r} checkIn={mayCheckIn ? { sessionId, what: s.name, onDone: checkedIn(r) } : undefined} />;

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void Promise.all([query.refresh(), workout.reload()])}>
      <ClassHeader session={s} detail={[placeOf(s.locationId), coachLine(s.coaches)].filter(Boolean).join(' · ')}>
        {canceled ? <Badge label="Canceled" tone="danger" /> : s.cover ? <Badge label="Looking for cover" tone="brand" /> : null}
      </ClassHeader>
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
      {workout.data ? <Workout workout={workout.data} /> : null}
    </Screen>
  );
}

function Workout({ workout }: { workout: StaffWorkout }) {
  const styles = useStyles();
  return (
    <>
      <SectionTitle>{`Workout: ${workout.title}`}</SectionTitle>
      {workout.visible ? null : <Muted>Members cannot see this workout yet.</Muted>}
      {workout.coachNotes ? <Notice title="Coach notes">{workout.coachNotes}</Notice> : null}
      {workout.description ? <Text style={styles.description}>{workout.description}</Text> : null}
      {workout.parts.map((part) => (
        <PartView key={part.id} part={part} />
      ))}
    </>
  );
}

/** Someone on the roster or the waitlist. With `checkIn`, the line has the button that checks them in. */
function RosterLine({ entry: r, checkIn }: { entry: OnRoster; checkIn: { sessionId: string; what: string; onDone: (result: CheckinResult) => void } | undefined }) {
  const styles = useStyles();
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
    <Card>
      {checkIn ? (
        <CheckIn target={{ personId: r.personId, sessionId: checkIn.sessionId }} name={fullName(r.person)} what={checkIn.what} done={r.checkedIn} onDone={checkIn.onDone}>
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
}

const useStyles = makeStyles(({ color, space, font }) => ({
  booked: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  person: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  unsigned: { fontSize: font.size.sm, color: color.danger },
  line: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  about: { flex: 1, gap: 2 },
  description: { fontSize: font.size.md, color: color.text, lineHeight: 22 },
}));
