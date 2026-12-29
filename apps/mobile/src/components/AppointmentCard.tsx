import { Text, View } from 'react-native';
import { Badge, Button, Card, Muted } from '@/components/ui';
import type { MyAppointment } from '@/lib/api';
import { dayTimeIn, whenIn } from '@/lib/format';
import { makeStyles } from '@/lib/theme';

const PAYMENT: Record<MyAppointment['payment']['kind'], (planName: string | null, charged: string) => string> = {
  credit: (plan) => `One credit from ${plan}`,
  membership: (plan) => `Covered by ${plan}`,
  paid: () => 'Paid',
  unpaid: () => 'Not paid yet',
  pending: () => 'Payment being confirmed',
  refunded: () => 'Money returned',
  free: () => 'Free',
  planned: (plan, charged) => (plan ? `Covered by ${plan} once it has renewed` : `To be charged ${charged}`),
  uncovered: () => 'No membership or pack covers it yet',
};

interface Props {
  appointment: MyAppointment;
  /** The action in flight on the screen, if any. */
  busy: string | null;
  canCheckIn: boolean;
  onCheckIn: () => void;
  onMove: () => void;
  onCancel: () => void;
}

/** One of my upcoming appointments, with what I can do about it. */
export function AppointmentCard({ appointment: a, busy, canCheckIn, onCheckIn, onMove, onCancel }: Props) {
  const styles = useStyles();
  return (
    <Card>
      <View style={styles.summary}>
        <View style={styles.text}>
          <Text style={styles.name}>{a.type.name}</Text>
          <Text style={styles.muted}>{whenIn(a, a.location.timezone)}</Text>
          <Text style={styles.muted}>
            With {a.coach.name}, {a.location.name}
          </Text>
          <Text style={styles.muted}>{PAYMENT[a.payment.kind](a.payment.planName, a.payment.chargeAt ? dayTimeIn(a.payment.chargeAt, a.location.timezone) : '')}</Text>
          {a.series ? <Text style={styles.muted}>{a.series.everyWeeks === 1 ? 'Repeats every week' : `Repeats every ${a.series.everyWeeks} weeks`}</Text> : null}
        </View>
        <Badge label={a.checkedIn ? 'Checked in' : 'Booked'} tone={a.checkedIn ? 'success' : 'brand'} />
      </View>
      {canCheckIn ? (
        <Button label="Check in" busyLabel="Checking in…" accessibilityLabel={`Check in to ${a.type.name}`} busy={busy === `checkin:${a.id}`} disabled={busy !== null} onPress={onCheckIn} />
      ) : null}
      {a.canCancel ? (
        <View style={styles.actions}>
          {a.canReschedule ? (
            <Button label="Change time" accessibilityLabel={`Change the time of ${a.type.name}`} variant="secondary" disabled={busy !== null} onPress={onMove} style={styles.action} />
          ) : null}
          <Button
            label="Cancel"
            busyLabel="Canceling…"
            accessibilityLabel={`Cancel ${a.type.name}`}
            variant="danger"
            busy={busy === `cancel:${a.id}`}
            disabled={busy !== null}
            onPress={onCancel}
            style={styles.action}
          />
        </View>
      ) : null}
      {a.canCancel && !a.canReschedule ? <Muted>It is too late to change the time here. Call the gym if you need another one.</Muted> : null}
    </Card>
  );
}

const useStyles = makeStyles(({ color, space, font }) => ({
  summary: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  text: { flex: 1, gap: 2 },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  muted: { fontSize: font.size.sm, color: color.textMuted },
  actions: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
}));
