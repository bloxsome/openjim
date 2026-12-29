import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { SignInFirst } from '@/components/SignInFirst';
import { Button, Centered, ErrorNotice, Loading, useTextStyles } from '@/components/ui';
import { toApiError, unwrap, type ApiError } from '@/lib/api';
import { showPerson } from '@/lib/family';
import { placeOf, readLink } from '@/lib/notificationLink';
import { openOnTop } from '@/lib/onTop';
import { useSession } from '@/lib/session';

/** Where notifications lead: checks the link, turns the app to its gym, person and mode, and opens the screen. */
export default function OpenScreen() {
  const text = useTextStyles();
  const params = useLocalSearchParams();
  const link = readLink(params);
  const { api, me, refreshMe, selectGym, selectStaffGym, selectMode } = useSession();
  const router = useRouter();
  const [outcome, setOutcome] = useState<{ key: string; problem?: string; error?: ApiError }>();
  const [attempt, setAttempt] = useState(0);
  const userId = me?.user.id;
  const key = JSON.stringify([link, userId, attempt]);

  useEffect(() => {
    if (!link || !me) return;
    let left = false;
    const settle = (result: { problem?: string; error?: ApiError }) => {
      if (!left) setOutcome({ key, ...result });
    };
    const open = async () => {
      if (link.for !== me.user.id) return settle({ problem: 'This notification was for another account.' });
      // Asked now: the app may have been open since before they came to this gym, or left it.
      const now = await unwrap(api.GET('/v1/me'));
      if (left) return;
      if (link.as === 'staff') {
        if (!now.memberships.some((m) => m.org.id === link.org)) return settle({ problem: 'You no longer work at this gym.' });
        await selectStaffGym(link.org);
      } else {
        const gym = now.memberOf.find((g) => g.orgId === link.org);
        if (!gym) return settle({ problem: 'You are no longer a member of this gym.' });
        const { children } = await unwrap(api.GET('/v1/my/orgs/{orgId}/family', { params: { path: { orgId: link.org } } }));
        if (link.person && !children.some((c) => c.personId === link.person)) return settle({ problem: `You no longer look after this person at ${gym.orgName}.` });
        if (left) return;
        await showPerson(link.org, children, link.person);
        await selectGym(link.org);
      }
      await selectMode(link.as);
      await refreshMe();
      openOnTop(link.for, placeOf(link).screen);
      settle({});
    };
    open().catch((err: unknown) => settle({ error: toApiError(err) }));
    return () => {
      left = true;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the link, the account and the attempt
  }, [key]);

  if (me === undefined) return <Loading />;
  // Also after a session has ended here: whoever signs in next is let through only if the link is for them.
  if (me === null) return <SignInFirst signedOut={false} />;
  if (!link) return <Redirect href="/" />;
  if (outcome?.key !== key) return <Loading />;
  if (!outcome.error && !outcome.problem) return <Redirect href={placeOf(link).tab} />;
  return (
    <Centered title="This could not be opened">
      <ErrorNotice error={outcome.error} />
      {outcome.problem ? <Text style={text.body}>{outcome.problem}</Text> : null}
      {outcome.error ? <Button label="Try again" onPress={() => setAttempt((n) => n + 1)} /> : null}
      <Button label="Go to the app" variant={outcome.error ? 'secondary' : 'primary'} onPress={() => router.replace('/')} />
    </Centered>
  );
}
