import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { AppState, Platform, View } from 'react-native';
import type { PaymentMethod } from '@/lib/api';
import { methodLabel } from '@/lib/format';
import { useGym } from '@/lib/gym';
import {
  abandonHostedSetup,
  finishHostedSetup,
  loadHostedSetup,
  takeRestoredSetup,
  useHostedSetupState,
  type ReturnHint,
} from '@/lib/hostedSetup';
import { useSession } from '@/lib/session';
import { Button, Notice } from './ui';

/** True while this member has a provider-hosted form open for this gym. */
export function useHostedSetupPending(): boolean {
  const { me } = useSession();
  const { orgId } = useGym();
  const { pending } = useHostedSetupState();
  return !!pending && pending.orgId === orgId && pending.userId === me?.user.id;
}

/**
 * The other half of adding a payment method on the provider's page: waits for the member
 * to come back, picks up the method, and says what happened. Put it on every screen
 * that offers "Add payment method".
 */
export function HostedSetupReturn({ onSaved }: { onSaved: (method: PaymentMethod) => void }) {
  const { api, me } = useSession();
  const { orgId } = useGym();
  const router = useRouter();
  const { setup } = useLocalSearchParams<{ setup?: string }>();
  const { outcome, syncing } = useHostedSetupState();
  const pending = useHostedSetupPending();
  const userId = me?.user.id;
  const [focused, setFocused] = useState(false);
  const box = useRef<ComponentRef<typeof View>>(null);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  const check = useCallback(
    (hint: ReturnHint) => (userId ? finishHostedSetup(api, { userId, orgId }, hint) : Promise.resolve(null)),
    [api, orgId, userId],
  );

  useEffect(() => {
    void loadHostedSetup();
  }, []);

  // Web: the provider sends the browser back to this very page with `setup` in the address.
  useEffect(() => {
    if (!focused || (setup !== 'done' && setup !== 'canceled')) return;
    takeRestoredSetup();
    router.setParams({ setup: undefined });
    void check(setup).then(() => {
      // The page was loaded afresh, so bring the result into view.
      if (Platform.OS === 'web') (box.current as unknown as { scrollIntoView?: (o: object) => void } | null)?.scrollIntoView?.({ block: 'center' });
    });
  }, [focused, setup, check, router]);

  // The app was closed and reopened while the provider's page was open.
  useEffect(() => {
    if (focused && pending && !setup && takeRestoredSetup()) void check('foreground');
  }, [focused, pending, setup, check]);

  // Some browsers do not hand control back, so the member switches back by hand.
  useEffect(() => {
    if (!focused || !pending) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void check('foreground');
    });
    return () => sub.remove();
  }, [focused, pending, check]);

  // Tell the screen about a saved method once, however many times it renders.
  const told = useRef(0);
  const saved = useRef(onSaved);
  saved.current = onSaved;
  useEffect(() => {
    if (outcome?.kind === 'saved' && outcome.orgId === orgId && outcome.id !== told.current) {
      told.current = outcome.id;
      saved.current(outcome.method);
    }
  }, [outcome, orgId]);

  const result = outcome && outcome.orgId === orgId ? outcome : null;
  if (!pending && !result) return null;

  return (
    <View ref={box} style={{ gap: 12 }}>
      {pending ? (
        <Notice
          title="Finish adding your card in the browser"
          action={
            <View style={{ gap: 4 }}>
              <Button label="I've finished — refresh" busyLabel="Checking…" busy={syncing} onPress={() => void check('refresh')} />
              <Button label="Stop waiting" variant="link" disabled={syncing} onPress={() => void abandonHostedSetup(true)} />
            </View>
          }
        >
          The page for adding your card opened in your browser. Save your card there, then come back to this app.
        </Notice>
      ) : null}
      {result?.kind === 'saved' ? (
        <Notice tone="success" title="Payment method saved">
          {methodLabel(result.method)} is ready to use.
        </Notice>
      ) : result?.kind === 'none' ? (
        <Notice title="No new payment method was saved">The payment provider did not save a new method. You can try again.</Notice>
      ) : result?.kind === 'canceled' ? (
        <Notice title="Canceled">No payment method was added.</Notice>
      ) : result?.kind === 'not_yet' ? (
        <Notice title="Nothing new yet">The payment provider has not saved a new method so far. Finish the form in your browser, then refresh again.</Notice>
      ) : result?.kind === 'error' ? (
        <Notice tone="danger" title="Could not check with the payment provider">
          {result.message}
        </Notice>
      ) : null}
    </View>
  );
}
