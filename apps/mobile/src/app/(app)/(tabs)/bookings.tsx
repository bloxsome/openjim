import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { myStateLabel } from '@/components/ClassState';
import { Badge, Button, Card, Empty, ErrorNotice, Loading, Notice, Screen, SectionTitle } from '@/components/ui';
import { AppointmentCard } from '@/components/AppointmentCard';
import { unwrap, type MyAppointment, type MyReservation } from '@/lib/api';
import { canCheckIn as mayCheckIn, needsGymCode, type CheckinTarget } from '@/lib/checkin';
import { classActions } from '@/lib/classActions';
import { confirm } from '@/lib/confirm';
import { dayTimeIn, whenIn, withCoaches } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';

const RECENT_CHECKINS = 10;
/** How far back to look up class names for past check-ins. */
const HISTORY_DAYS = 60;
const DAY_MS = 86_400_000;

export default function BookingsScreen() {
  const { api } = useSession();
  const { orgId, child } = useGym();
  const router = useRouter();
  const now = useNow();
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const actions = classActions(api, orgId);

  const query = useQuery(`bookings:${orgId}`, async () => {
    const path = { orgId };
    const until = Date.now() + DAY_MS;
    const [booked, types, checkins, rules, pastSessions] = await Promise.all([
      actions.visits(),
      unwrap(api.GET('/v1/my/orgs/{orgId}/appointment-types', { params: { path } })),
      unwrap(api.GET('/v1/my/orgs/{orgId}/checkins', { params: { path } })),
      actions.checkinRules(),
      // A check-in only carries the class's id; the schedule supplies its name.
      unwrap(
        api.GET('/v1/my/orgs/{orgId}/class-sessions', {
          params: { path, query: { from: new Date(until - HISTORY_DAYS * DAY_MS).toISOString(), to: new Date(until).toISOString() } },
        }),
      ),
    ]);
    return { ...booked, bookable: types.length > 0, rules, checkins: checkins.slice(0, RECENT_CHECKINS), names: new Map(pastSessions.map((s) => [s.id, s.name])) };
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

      <SectionTitle>Upcoming</SectionTitle>
      {upcoming.length === 0 ? <Empty title="No upcoming bookings">Classes and appointments booked{child ? ` for ${child.firstName}` : ''} show up here.</Empty> : null}
      {upcoming.length === 0 ? <Button label="Browse the schedule" variant="secondary" onPress={() => router.navigate('/schedule')} /> : null}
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
        return (
          <ReservationCard
            key={r.id}
            reservation={r}
            busy={busy}
            canCheckIn={rules !== undefined && mayCheckIn(r, r.session, rules, now)}
            canCancel={!(now >= new Date(r.session.startsAt).getTime()) && !r.checkedIn}
            onCheckIn={() => checkIn(r.id, r.session.name, { sessionId: r.sessionId })}
            onCancel={() => void cancel(r)}
          />
        );
      })}

      {bookable ? <Button label="Book with a coach" variant="secondary" onPress={() => router.push('/appointment/book')} /> : null}

      <SectionTitle>Recent check-ins</SectionTitle>
      {checkins.length === 0 ? <Empty title="No check-ins yet">Your visits appear here once you check in.</Empty> : null}
      {checkins.length > 0 ? (
        <Card>
          {checkins.map((c, i) => (
            <View key={c.id} style={[styles.checkin, i > 0 && styles.divider]}>
              <Text style={styles.name}>{c.sessionId ? (names?.get(c.sessionId) ?? 'Class') : c.appointmentId ? 'Appointment' : 'Open gym visit'}</Text>
              <Text style={styles.muted}>{dayTimeIn(c.checkedInAt, c.timezone)}</Text>
            </View>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

interface ReservationCardProps {
  reservation: MyReservation;
  /** The action in flight on the screen, if any. */
  busy: string | null;
  canCheckIn: boolean;
  canCancel: boolean;
  onCheckIn: () => void;
  onCancel: () => void;
}

/** A class I have booked or wait for, with what I can do about it. */
function ReservationCard({ reservation: r, busy, canCheckIn, canCancel, onCheckIn, onCancel }: ReservationCardProps) {
  const router = useRouter();
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${r.session.name}, ${dayTimeIn(r.session.startsAt, r.session.timezone)}`}
        accessibilityHint="Opens the class"
        onPress={() => router.push({ pathname: '/class/[sessionId]', params: { sessionId: r.sessionId } })}
        style={({ pressed }) => [styles.summary, pressed && styles.pressed]}
      >
        <View style={styles.summaryText}>
          <Text style={styles.name}>{r.session.name}</Text>
          <Text style={styles.muted}>{whenIn(r.session, r.session.timezone)}</Text>
          {r.session.coaches.length > 0 ? <Text style={styles.muted}>{withCoaches(r.session)}</Text> : null}
        </View>
        <Badge label={myStateLabel(r)} tone={r.checkedIn ? 'success' : r.status === 'waitlisted' ? 'neutral' : 'brand'} />
      </Pressable>
      {canCheckIn || canCancel ? (
        <View style={styles.actions}>
          {canCheckIn ? (
            <Button
              label="Check in"
              busyLabel="Checking in…"
              accessibilityLabel={`Check in to ${r.session.name}`}
              busy={busy === `checkin:${r.id}`}
              disabled={busy !== null}
              onPress={onCheckIn}
              style={styles.action}
            />
          ) : null}
          {canCancel ? (
            <Button
              label={r.status === 'waitlisted' ? 'Leave waitlist' : 'Cancel'}
              busyLabel="Canceling…"
              accessibilityLabel={`${r.status === 'waitlisted' ? 'Leave waitlist for' : 'Cancel booking for'} ${r.session.name}`}
              variant="danger"
              busy={busy === `cancel:${r.id}`}
              disabled={busy !== null}
              onPress={onCancel}
              style={styles.action}
            />
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  summary: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 },
  summaryText: { flex: 1, gap: 2 },
  pressed: { opacity: 0.75 },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  muted: { fontSize: font.size.sm, color: color.textMuted },
  actions: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
  checkin: { paddingVertical: space.sm, gap: 2 },
  divider: { borderTopWidth: 1, borderTopColor: color.border },
});
