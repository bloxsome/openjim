import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { Badge, Button, Field, Muted, Notice } from '@/components/ui';
import { answered, toApiError, type ApiError, type StaffCheckin } from '@/lib/api';
import { canCheckInAnyway } from '@/lib/refusals';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';

export type CheckinResult = { checkin: StaffCheckin; repeated: boolean };

/**
 * A line of a list with a button that checks someone in. When the gym's rules
 * refuse, the reason appears below it, with a way to set them aside.
 */
export function CheckIn({
  target,
  name,
  what,
  done,
  onDone,
  children,
}: {
  target: { personId: string; sessionId: string } | { personId: string; appointmentId: string } | { personId: string; locationId: string };
  name: string;
  /** What they check in to, for screen readers. */
  what: string;
  /** Whether they are in already. */
  done: boolean;
  onDone: (result: CheckinResult) => void;
  /** What the line is about. */
  children: ReactNode;
}) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useStaff();
  const { busy, run } = useAction();
  const [refusal, setRefusal] = useState<ApiError | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const reasonGiven = (reason ?? '').trim();

  const checkIn = (override: boolean) =>
    run(override ? 'override' : 'check-in', async () => {
      setFailure(null);
      try {
        const { data, status } = await answered(
          api.POST('/v1/orgs/{orgId}/checkins', {
            params: { path: { orgId } },
            body: { ...target, method: 'staff', override, ...(override ? { reason: reasonGiven } : {}) },
          }),
        );
        setRefusal(null);
        setReason(null);
        onDone({ checkin: data, repeated: status === 200 });
      } catch (err) {
        (override ? setFailure : setRefusal)(toApiError(err));
      }
    });

  return (
    <View style={styles.item}>
      <View style={styles.line}>
        <View style={styles.about}>{children}</View>
        {done ? (
          <Badge label="Checked in" tone="success" />
        ) : (
          <Button
            label="Check in"
            busyLabel="Checking in…"
            accessibilityLabel={`Check in ${name} to ${what}`}
            busy={busy === 'check-in'}
            disabled={busy !== null}
            onPress={() => {
              setReason(null);
              setRefusal(null);
              void checkIn(false);
            }}
          />
        )}
      </View>
      {refusal && !done ? (
        <Notice
          tone="danger"
          action={canCheckInAnyway(refusal.code) && reason === null ? <Button label="Check in anyway" variant="secondary" onPress={() => setReason('')} /> : undefined}
        >
          {refusal.message}
        </Notice>
      ) : null}
      {refusal && !done && reason !== null ? (
        <View style={styles.anyway}>
          {refusal.code === 'not_booked' ? <Muted>They get a spot even if the class is full or has started, and no credit is taken.</Muted> : null}
          <Field label="Reason" value={reason} onChangeText={setReason} maxLength={200} autoFocus autoComplete="off" hint="Kept with the check-in, for staff to see." />
          {failure ? <Notice tone="danger">{failure.message}</Notice> : null}
          <Button label="Check in anyway" busyLabel="Checking in…" busy={busy === 'override'} disabled={busy !== null || reasonGiven.length < 3} onPress={() => void checkIn(true)} />
          <Button label="Cancel" variant="link" disabled={busy !== null} onPress={() => setReason(null)} />
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles(({ space }) => ({
  item: { gap: space.sm },
  line: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  about: { flex: 1, gap: 2 },
  anyway: { gap: space.sm },
}));
