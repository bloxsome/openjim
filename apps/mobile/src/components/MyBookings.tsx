import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { myStateLabel } from '@/components/ClassState';
import { Badge, Button, Card, Empty, ErrorNotice, Loading, Notice, Screen, SectionTitle, useTextStyles } from '@/components/ui';
import { AppointmentCard } from '@/components/AppointmentCard';
import { NotificationOffer } from '@/components/NotificationOffer';
import { unwrap, type MyAppointment, type MyReservation } from '@/lib/api';
import { canCheckIn as mayCheckIn, needsGymCode, type CheckinTarget } from '@/lib/checkin';
import { classActions } from '@/lib/classActions';
import { confirm } from '@/lib/confirm';
import { dayTimeIn, whenIn, withCoaches } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { spoken } from '@/lib/spoken';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';

const RECENT_CHECKINS = 10;
/** How far back to look up class names for past check-ins. */
const HISTORY_DAYS = 60;
const DAY_MS = 86_400_000;

/** What someone has booked and where they have been, as the second view of the schedule tab. */
export function MyBookings({ onBrowse }: { onBrowse: () => void }) {
  const styles = useStyles();
  const text = useTextStyles();
  const { api } = useSession();
  const { orgId, child } = useGym();
  const router = useRouter();
  const now = useNow();
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const actions = classActions(api, orgId);

  const query = useQuery(`bookings:${orgId}`, async () => {
    const path = { orgId };
    const checkinsWithNames = async () => {
      const checkins = (await unwrap(api.GET('/v1/my/orgs/{orgId}/checkins', { params: { path } }))).slice(0, RECENT_CHECKINS);
      // A check-in only carries the class's id. Each class is asked for by itself: a gym's schedule over the same time can be a megabyte.
      const since = Date.now() - HISTORY_DAYS * DAY_MS;
      const ids = new Set(checkins.flatMap((c) => (c.sessionId && Date.parse(c.checkedInAt) > since ? [c.sessionId] : [])));
      const sessions = await Promise.all(
        // The list says "Class" for one that cannot be read.
        [...ids].map((sessionId) => unwrap(api.GET('/v1/my/orgs/{orgId}/class-sessions/{sessionId}', { params: { path: { orgId, sessionId } } })).catch(() => undefined)),
      );
      return { checkins, names: new Map(sessions.flatMap((s) => (s ? [[s.id, s.name]] : []))) };
    };
    const [booked, types, visited, rules] = await Promise.all([
      actions.visits(),
      unwrap(api.GET('/v1/my/orgs/{orgId}/appointment-types', { params: { path } })),
      checkinsWithNames(),
      actions.checkinRules(),
    ]);
    return { ...booked, ...visited, bookable: types.length > 0, rules };
  });

  if (query.loading) return <Loading label="Loading your bookings…" />;
  const { reservations = [], appointments = [], bookable = false, checkins = [], names, rules } = query.data ?? {};

  const act = (name: string, action: () => Promise<string>) =>
    run(name, async () => {
      setDone(null);
      try {
        setDone(await action());
      } finally {
        await query.reload();
      }
    });

  const cancel = async (r: MyReservation) => {
    const waitlisted = r.status === 'waitlisted';
    const ok = await confirm({
      title: waitlisted ? 'Leave the waitlist?' : 'Cancel this booking?',
      message: `${r.session.name}, ${dayTimeIn(r.session.startsAt, r.session.timezone)}`,
      confirmLabel: waitlisted ? 'Leave waitlist' : 'Cancel booking',
      cancelLabel: 'Keep it',
    });
    if (!ok) return;
    void act(`cancel:${r.id}`, async () => {
      await actions.cancel(r.id);
      return waitlisted ? `You left the waitlist for ${r.session.name}.` : `Your booking for ${r.session.name} is canceled.`;
    });
  };

  const checkIn = (id: string, name: string, target: CheckinTarget) => {
    if (rules && needsGymCode(rules)) return router.push({ pathname: '/check-in-code', params: target });
    void act(`checkin:${id}`, async () => {
      await actions.checkIn(target);
      return `${child ? `${child.firstName} is` : 'You are'} checked in to ${name}.`;
    });
  };

  const cancelAppointment = async (a: MyAppointment) => {
    const ok = await confirm({ title: 'Cancel this appointment?', message: `${a.type.name}, ${whenIn(a, a.location.timezone)}. ${a.cancelNow}`, confirmLabel: 'Cancel appointment', cancelLabel: 'Keep it' });
    if (!ok) return;
    void act(`cancel:${a.id}`, async () => {
      await actions.cancelAppointment(a.id);
      return `Your ${a.type.name} is canceled.`;
    });
  };

  const upcoming = [
    ...reservations.map((r) => ({ kind: 'class' as const, startsAt: r.session.startsAt, r })),
    ...appointments.map((a) => ({ kind: 'appointment' as const, startsAt: a.startsAt, a })),
  ].sort((x, y) => Date.parse(x.startsAt) - Date.parse(y.startsAt));

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} />
      {done && !error ? <Notice tone="success">{done}</Notice> : null}
      <ErrorNotice error={error} />

      {upcoming.length > 0 ? (
        <NotificationOffer title="Do not miss a change">
          Your phone can remind you the day before, and tell you at once when something is moved or canceled or a place opens up.
        </NotificationOffer>
      ) : null}

      <SectionTitle>Upcoming</SectionTitle>
      {upcoming.length === 0 ? (
        <Empty title="No upcoming bookings" action={<Button label="Browse the schedule" variant="secondary" onPress={onBrowse} />}>
          Classes and appointments booked{child ? ` for ${child.firstName}` : ''} show up here.
        </Empty>
      ) : null}
      {upcoming.map((item) => {
        if (item.kind === 'appointment') {
          const { a } = item;
          return (
            <AppointmentCard
              key={a.id}
              appointment={a}
              busy={busy}
              canCheckIn={rules !== undefined && mayCheckIn(a, a, rules, now)}
              onCheckIn={() => checkIn(a.id, a.type.name, { appointmentId: a.appointmentId })}
              onMove={() => router.push({ pathname: '/appointment/book', params: { moving: a.id } })}
              onCancel={() => void cancelAppointment(a)}
            />
          );
        }
        const { r } = item;
        const started = now >= new Date(r.session.startsAt).getTime();
        const canCheckIn = rules !== undefined && mayCheckIn(r, r.session, rules, now);
        return (
          <Card key={r.id}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={spoken(r.session.name, whenIn(r.session, r.session.timezone), withCoaches(r.session), myStateLabel(r))}
              accessibilityHint="Opens the class"
              onPress={() => router.push({ pathname: '/class/[sessionId]', params: { sessionId: r.sessionId } })}
              style={({ pressed }) => [styles.summary, pressed && styles.pressed]}
            >
              <View style={styles.summaryText}>
                <Text style={text.name}>{r.session.name}</Text>
                <Text style={text.muted}>{whenIn(r.session, r.session.timezone)}</Text>
                {r.session.coaches.length > 0 ? <Text style={text.muted}>{withCoaches(r.session)}</Text> : null}
              </View>
              <Badge label={myStateLabel(r)} tone={r.checkedIn ? 'success' : r.status === 'waitlisted' ? 'neutral' : 'brand'} />
            </Pressable>
            {canCheckIn || (!started && !r.checkedIn) ? (
              <View style={styles.actions}>
                {canCheckIn ? (
                  <Button
                    label="Check in"
                    busyLabel="Checking in…"
                    accessibilityLabel={`Check in to ${r.session.name}`}
                    busy={busy === `checkin:${r.id}`}
                    disabled={busy !== null}
                    onPress={() => checkIn(r.id, r.session.name, { sessionId: r.sessionId })}
                    style={styles.action}
                  />
                ) : null}
                {!started && !r.checkedIn ? (
                  <Button
                    label={r.status === 'waitlisted' ? 'Leave waitlist' : 'Cancel'}
                    busyLabel="Canceling…"
                    accessibilityLabel={`${r.status === 'waitlisted' ? 'Leave waitlist for' : 'Cancel booking for'} ${r.session.name}`}
                    variant="danger"
                    busy={busy === `cancel:${r.id}`}
                    disabled={busy !== null}
                    onPress={() => void cancel(r)}
                    style={styles.action}
                  />
                ) : null}
              </View>
            ) : null}
          </Card>
        );
      })}

      {bookable ? <Button label="Book with a coach" variant="secondary" onPress={() => router.push('/appointment/book')} /> : null}

      <SectionTitle>Recent check-ins</SectionTitle>
      {checkins.length === 0 ? <Empty title="No check-ins yet">{child ? `${child.firstName}’s` : 'Your'} visits appear here after checking in at the gym or from the Check in tab.</Empty> : null}
      {checkins.length > 0 ? (
        <Card>
          {checkins.map((c, i) => (
            <View key={c.id} style={[styles.checkin, i > 0 && styles.divider]}>
              <Text style={text.name}>{c.sessionId ? (names?.get(c.sessionId) ?? 'Class') : c.appointmentId ? 'Appointment' : 'Open gym visit'}</Text>
              <Text style={text.muted}>{dayTimeIn(c.checkedInAt, c.timezone)}</Text>
            </View>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

const useStyles = makeStyles(({ color, space, touch }) => ({
  summary: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: touch },
  summaryText: { flex: 1, gap: 2 },
  pressed: { opacity: 0.75 },
  actions: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
  checkin: { paddingVertical: space.sm, gap: 2 },
  divider: { borderTopWidth: 1, borderTopColor: color.border },
}));
