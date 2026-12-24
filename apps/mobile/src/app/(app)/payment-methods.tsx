import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Loading } from '@/components/ui';
import { useGym } from '@/lib/gym';
import { finishHostedSetup, loadHostedSetup, takeRestoredSetup, useHostedSetupState, type SetupOrigin } from '@/lib/hostedSetup';
import { useSession } from '@/lib/session';

const hrefFor = (origin: SetupOrigin | undefined): Href =>
  origin?.screen === 'plan'
    ? { pathname: '/plan/[planId]', params: { planId: origin.planId } }
    : origin?.screen === 'appointment'
      ? { pathname: '/appointment/book', params: { typeId: origin.typeId } }
      : '/membership';

/**
 * Where the payment provider's hosted form sends the member back to in the installed app
 * (openjim://payment-methods?setup=done or …?setup=canceled). It picks up the saved method
 * and returns to the screen the member left; that screen shows the result.
 */
export default function PaymentMethodsReturnScreen() {
  const { setup } = useLocalSearchParams<{ setup?: string }>();
  const { api, me } = useSession();
  const { orgId } = useGym();
  const router = useRouter();
  const state = useHostedSetupState();
  const latest = useRef(state);
  latest.current = state;
  const userId = me?.user.id;
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current || !userId) return;
    handled.current = true;
    void (async () => {
      await loadHostedSetup();
      takeRestoredSetup();
      // Read where to go before the setup is closed. If it already was (the app noticed it
      // coming to the foreground first), the result it left behind says where.
      const origin = latest.current.pending?.origin ?? latest.current.outcome?.origin;
      // Without a recognizable answer, just look for a new method and keep waiting if there is none.
      await finishHostedSetup(api, { userId, orgId }, setup === 'done' || setup === 'canceled' ? setup : 'foreground');
      // Opened over a running app, the screen the member left is right underneath; after a cold start it is not.
      if (router.canGoBack()) router.back();
      else router.replace(hrefFor(origin));
    })();
  }, [api, orgId, router, setup, userId]);

  return <Loading label="Checking with the payment provider…" />;
}
