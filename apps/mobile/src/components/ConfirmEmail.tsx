import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { Button, Card, ErrorNotice, Muted } from '@/components/ui';
import { unwrap } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useAction } from '@/lib/useAction';

/**
 * A quiet reminder to open the link sent to the member's address. The link opens a web page, so
 * this looks again whenever the member comes back; the screen drops it once the email is confirmed.
 */
export function ConfirmEmail({ email }: { email: string }) {
  const { api, refreshMe } = useSession();
  const { busy, error, run } = useAction();
  const [sent, setSent] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void refreshMe();
    }, [refreshMe]),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshMe();
    });
    return () => subscription.remove();
  }, [refreshMe]);

  const resend = () =>
    run('resend', async () => {
      setSent(false);
      await unwrap(api.POST('/v1/auth/resend-verification'));
      setSent(true);
    });

  return (
    <Card>
      <Muted>
        {sent ? `A new link is on its way to ${email}. Open it on this phone or any other device.` : `Confirm your email: open the link we sent to ${email}.`}
      </Muted>
      <ErrorNotice error={error} />
      <Button label="Send the link again" busyLabel="Sending…" variant="link" busy={busy === 'resend'} onPress={() => void resend()} />
    </Card>
  );
}
