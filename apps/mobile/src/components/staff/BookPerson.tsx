import { useState } from 'react';
import { View } from 'react-native';
import { Button, Notice } from '@/components/ui';
import { toApiError, unwrap, type ApiError } from '@/lib/api';
import { canBookAnyway } from '@/lib/refusals';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';

/** Books someone into a class. When the rules refuse, or only the waitlist is left, offers to give them a spot regardless. */
export function BookPerson({
  sessionId,
  person,
  full,
  onBooked,
  onRefused,
}: {
  sessionId: string;
  person: { id: string; firstName: string };
  full: boolean;
  onBooked: (news: string) => void;
  /** The class may have changed since it was loaded. */
  onRefused?: () => void;
}) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useStaff();
  const { busy, run } = useAction();
  const [refusal, setRefusal] = useState<ApiError | null>(null);

  const book = (override: boolean) =>
    run(override ? 'anyway' : 'book', async () => {
      setRefusal(null);
      try {
        const made = await unwrap(
          api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/reservations', { params: { path: { orgId, sessionId } }, body: { personId: person.id, override } }),
        );
        if (made.status === 'waitlisted') onBooked(`${person.firstName} is on the waitlist${made.waitlistPosition ? ` at #${made.waitlistPosition}` : ''}.`);
        else onBooked(override ? `${person.firstName} is booked. No credit was taken.` : `${person.firstName} is booked.`);
      } catch (err) {
        setRefusal(toApiError(err));
        onRefused?.();
      }
    });
  const anyway = (
    <Button label={full ? 'Give a spot anyway' : 'Book anyway'} accessibilityLabel={`${full ? 'Give a spot anyway to' : 'Book anyway:'} ${person.firstName}`} variant="secondary" busy={busy === 'anyway'} disabled={busy !== null} onPress={() => void book(true)} />
  );

  return (
    <View style={styles.actions}>
      <Button
        label={full ? 'Add to waitlist' : 'Book'}
        accessibilityLabel={`${full ? 'Add to waitlist:' : 'Book'} ${person.firstName}`}
        busyLabel="Booking…"
        busy={busy === 'book'}
        disabled={busy !== null}
        onPress={() => void book(false)}
      />
      {refusal ? (
        <Notice tone="danger" action={canBookAnyway(refusal.code) ? anyway : undefined}>
          {refusal.message}
          {canBookAnyway(refusal.code) ? '\nYou can book them anyway. No credit is taken then.' : ''}
        </Notice>
      ) : full ? (
        anyway
      ) : null}
    </View>
  );
}

const useStyles = makeStyles(({ space }) => ({ actions: { gap: space.sm } }));
