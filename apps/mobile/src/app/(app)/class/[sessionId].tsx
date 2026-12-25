import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { availabilityLabel, myStateLabel } from '@/components/ClassState';
import { WorkoutParts } from '@/components/WorkoutParts';
import { Badge, Button, Capacity, Card, Empty, ErrorNotice, Loading, Muted, Notice, Row, Screen, SectionTitle } from '@/components/ui';
import { toApiError, unwrap } from '@/lib/api';
import { canCheckIn as mayCheckIn, checkinOpensLabel, needsGymCode } from '@/lib/checkin';
import { classActions } from '@/lib/classActions';
import { confirm } from '@/lib/confirm';
import { calendarLong, dayIn, spotsLeft, timeRangeIn, withCoaches } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';

const REFUSAL_TITLES = {
  no_membership: 'You need a membership or class pack',
  not_covered: 'Not included in what you have',
  no_credits: 'No classes left',
  period_ends: 'After your membership period',
  past_due: 'Payment overdue',
  on_hold: 'Your membership is on hold',
  not_started: 'Before your membership starts',
} as const;

export default function ClassScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const { api } = useSession();
  const { orgId, recheckDocuments } = useGym();
  const router = useRouter();
  const now = useNow(15_000);
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const actions = classActions(api, orgId);

  const query = useQuery(`class:${orgId}:${sessionId}`, async () => {
    const path = { orgId };
    const [session, reservations, rules] = await Promise.all([
      // A class that was deleted answers 404; that is shown as "no longer on the schedule", not as an error.
      unwrap(api.GET('/v1/my/orgs/{orgId}/class-sessions/{sessionId}', { params: { path: { orgId, sessionId } } })).catch((err: unknown) => {
        if (toApiError(err).status === 404) return null;
        throw err;
      }),
      unwrap(api.GET('/v1/my/orgs/{orgId}/reservations', { params: { path } })),
      actions.checkinRules(),
    ]);
    return { session, rules, reservation: reservations.find((r) => r.sessionId === sessionId) };
  });

  const workout = useQuery(`class-workout:${orgId}:${sessionId}`, async () => {
    const path = { orgId, sessionId };
    const [found, training] = await Promise.all([
      unwrap(api.GET('/v1/my/orgs/{orgId}/class-sessions/{sessionId}/workout', { params: { path } })),
      unwrap(api.GET('/v1/my/orgs/{orgId}/training', { params: { path: { orgId } } })),
    ]);
    return { workout: found.workout, today: training.today };
  });

  if (query.loading) return <Loading />;
  const { session, rules } = query.data ?? {};
  if (!session || !rules) {
    return (
      <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
        <ErrorNotice error={query.error} />
        {query.error ? null : <Empty title="This class is no longer on the schedule">It may have been canceled or moved.</Empty>}
        <Button label="Back to schedule" variant="secondary" onPress={() => router.navigate('/schedule')} />
      </Screen>
    );
  }

  const reservation = query.data?.reservation;
  const started = now >= new Date(session.startsAt).getTime();
  const ended = now >= new Date(session.endsAt).getTime();
  const full = spotsLeft(session) === 0;
  const canCheckIn = reservation !== undefined && mayCheckIn(reservation, session, rules, now);

  const act = (name: string, action: () => Promise<string>) =>
    run(name, async () => {
      setDone(null);
      try {
        setDone(await action());
      } finally {
        await query.reload();
      }
    });

  const book = () =>
    act('book', async () => {
      const made = await actions.book(session.id);
      return made.status === 'waitlisted'
        ? `You are on the waitlist${made.waitlistPosition ? ` at #${made.waitlistPosition}` : ''}. You get a spot automatically if one opens up.`
        : 'You are booked. See you there!';
    });

  const cancel = async () => {
    if (!reservation) return;
    const waitlisted = reservation.status === 'waitlisted';
    const ok = await confirm({
      title: waitlisted ? 'Leave the waitlist?' : 'Cancel this booking?',
      message: waitlisted ? `You will lose your place in the queue for ${session.name}.` : `Your spot in ${session.name} will be given to someone else.`,
      confirmLabel: waitlisted ? 'Leave waitlist' : 'Cancel booking',
      cancelLabel: 'Keep it',
    });
    if (!ok) return;
    void act('cancel', async () => {
      await actions.cancel(reservation.id);
      return waitlisted ? 'You left the waitlist.' : 'Your booking is canceled.';
    });
  };

  const checkIn = () => {
    if (needsGymCode(rules)) return router.push({ pathname: '/check-in-code', params: { sessionId: session.id } });
    void act('checkin', async () => {
      await actions.checkIn({ sessionId: session.id });
      return 'You are checked in. Have a great class!';
    });
  };

  const { covered, coveredBy, refusal } = session.access;
  // Some refusals have an obvious next step; offer it right next to the message.
  const errorAction =
    error?.code === 'waiver_required' ? (
      <Button label="Sign the waiver" onPress={() => void recheckDocuments()} />
    ) : undefined;

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void Promise.all([query.refresh(), workout.reload()])}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          {session.name}
        </Text>
        <Text style={styles.when}>{calendarLong(dayIn(session.startsAt, session.timezone))}</Text>
        <Text style={styles.when}>{timeRangeIn(session, session.timezone)}</Text>
        {session.coaches.length > 0 ? <Text style={styles.when}>{withCoaches(session)}</Text> : null}
        {reservation ? <Badge label={myStateLabel(reservation)} tone={reservation.checkedIn ? 'success' : reservation.status === 'waitlisted' ? 'neutral' : 'brand'} /> : null}
      </View>

      <Card>
        <View style={styles.spots}>
          <Muted>{full ? 'Spots' : `${spotsLeft(session)} of ${session.capacity} spots left`}</Muted>
          <Capacity booked={session.bookedCount} capacity={session.capacity} waitlist={session.waitlistCount} />
        </View>
        {session.waitlistCount > 0 ? <Row label="Waitlist" value={`${session.waitlistCount} waiting`} /> : null}
      </Card>

      <ErrorNotice error={query.error} />
      {done && !error ? <Notice tone="success">{done}</Notice> : null}
      {/* Every action reloads the class, so a refusal over membership is already shown below in place of the button. */}
      {error && ['no_membership', 'no_credits', 'past_due'].includes(error.code) && refusal && !reservation ? null : <ErrorNotice error={error} action={errorAction} />}

      {ended ? (
        <Muted>This class has ended.</Muted>
      ) : reservation ? (
        <>
          {reservation.status === 'booked' && !reservation.checkedIn && rules.appCheckin !== 'off' ? (
            <>
              <Button label="Check in" busyLabel="Checking in…" busy={busy === 'checkin'} disabled={!canCheckIn || busy !== null} onPress={checkIn} />
              {!canCheckIn ? (
                <Muted>
                  Check-in opens at {checkinOpensLabel(session, rules)}, {rules.opensMinutesBefore} minutes before the class starts.
                </Muted>
              ) : null}
            </>
          ) : null}
          {!started && !reservation.checkedIn ? (
            <Button
              label={reservation.status === 'waitlisted' ? 'Leave waitlist' : 'Cancel booking'}
              busyLabel="Canceling…"
              variant="danger"
              busy={busy === 'cancel'}
              disabled={busy !== null}
              onPress={() => void cancel()}
            />
          ) : null}
        </>
      ) : started ? (
        <Muted>This class has already started, so it can no longer be booked.</Muted>
      ) : !covered && refusal ? (
        <Notice
          title={REFUSAL_TITLES[refusal.reason]}
          action={
            refusal.reason === 'past_due' ? (
              <Button label="Go to membership" onPress={() => router.navigate('/membership')} />
            ) : refusal.plans.length > 0 ? (
              <Button label="See plans" onPress={() => router.navigate('/membership')} />
            ) : undefined
          }
        >
          {refusal.message}
        </Notice>
      ) : (
        <>
          <Button
            label={full ? 'Join waitlist' : 'Book'}
            busyLabel={full ? 'Joining…' : 'Booking…'}
            busy={busy === 'book'}
            disabled={busy !== null}
            onPress={() => void book()}
          />
          <Muted>{full ? 'This class is full. Join the waitlist and you get a spot automatically if one opens up.' : availabilityLabel(session)}</Muted>
          {coveredBy?.usesCredit ? <Muted>Uses one class from {coveredBy.planName}.</Muted> : null}
        </>
      )}

      {workout.data?.workout ? (
        <>
          <SectionTitle>{workout.data.workout.title}</SectionTitle>
          <WorkoutParts workout={workout.data.workout} today={workout.data.today} />
        </>
      ) : null}
    </Screen>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  header: { gap: space.xs },
  spots: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, paddingVertical: space.xs },
  title: { ...theme.type.title, color: color.text },
  when: { fontSize: font.size.md, color: color.textMuted },
});
