import { Redirect, Stack } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { View } from 'react-native';
import { CheckinCode } from '@/components/CheckinCode';
import { ForWhom } from '@/components/ForWhom';
import { PersonSwitch } from '@/components/PersonSwitch';
import { SignInFirst } from '@/components/SignInFirst';
import { Button, ErrorNotice, Loading } from '@/components/ui';
import { WaiverStep } from '@/components/WaiverStep';
import { toApiError, unwrap, type ApiError, type Child, type Gym, type MyDocument } from '@/lib/api';
import { useCheckinCredential } from '@/lib/checkinCredential';
import { useFamilyAtGym, type FamilyAtGym } from '@/lib/family';
import { GymContext } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { BrandProvider, makeStyles, useStackOptions } from '@/lib/theme';
import { useWasSignedIn } from '@/lib/useWasSignedIn';

const forWhom = () => <ForWhom />;

/** The members' area: only for accounts that belong to a gym, and only once the gym's required documents are signed. */
export default function AppLayout() {
  const { me, gym } = useSession();
  const signedOut = useWasSignedIn();
  if (me === undefined) return <Loading />;
  if (me === null) return <SignInFirst signedOut={signedOut} />;
  if (!gym) return <Redirect href="/" />;
  // Keyed by gym so switching gyms starts from a clean slate.
  return (
    <BrandProvider key={gym.orgId} brand={gym.brandColor}>
      <GymArea gym={gym} />
    </BrandProvider>
  );
}

/** Documents asked for before it is certain whom the app is about. */
interface Early {
  childId: string | undefined;
  documents: Promise<MyDocument[]>;
}

function GymArea({ gym }: { gym: Gym }) {
  const { api } = useSession();
  const early = useRef<Early>(undefined);
  // Nothing is shown before both the family and the documents are known, so the second does not wait for the first.
  const askEarly = useCallback(
    (childId: string | undefined) => {
      const params = { path: { orgId: gym.orgId }, ...(childId ? { header: { 'x-person-id': childId } } : {}) };
      const documents = unwrap(api.GET('/v1/my/orgs/{orgId}/documents', { params }));
      // Whoever takes the answer deals with a failure; nobody does if the app turns out to be about someone else.
      documents.catch(() => {});
      early.current = { childId, documents };
    },
    [api, gym.orgId],
  );
  const family = useFamilyAtGym(api, gym, askEarly);
  if (!family) return <Loading />;
  // Keyed by person for the same reason.
  return <PersonArea key={family.child?.personId ?? 'me'} gym={gym} family={family} earlyRef={early} />;
}

function PersonArea({ gym, family, earlyRef }: { gym: Gym; family: FamilyAtGym; earlyRef: RefObject<Early | undefined> }) {
  const stackOptions = useStackOptions();
  const styles = useStyles();
  const { api, actFor, signOut, refreshMe } = useSession();
  const { child } = family;
  const childId = child?.personId;
  // A layout effect of the parent runs before the screens below make their first request.
  useLayoutEffect(() => {
    actFor(childId ? { orgId: gym.orgId, personId: childId } : undefined);
    return () => actFor(undefined);
  }, [actFor, gym.orgId, childId]);
  const [documents, setDocuments] = useState<MyDocument[]>();
  const [error, setError] = useState<ApiError | null>(null);
  const [retrying, setRetrying] = useState(false);

  const show = useCallback(async (answer: Promise<MyDocument[]>) => {
    try {
      setDocuments(await answer);
      setError(null);
    } catch (err) {
      setError(toApiError(err));
    }
  }, []);
  const recheckDocuments = useCallback(() => show(unwrap(api.GET('/v1/my/orgs/{orgId}/documents', { params: { path: { orgId: gym.orgId } } }))), [api, gym.orgId, show]);

  useEffect(() => {
    const asked = earlyRef.current;
    earlyRef.current = undefined;
    void (asked && asked.childId === childId ? show(asked.documents) : recheckDocuments());
  }, [earlyRef, childId, show, recheckDocuments]);

  const context = useMemo(
    () => ({ gym, orgId: gym.orgId, family, child: family.child, mayPay: !family.child || !!family.payer?.isMe, recheckDocuments }),
    [gym, family, recheckDocuments],
  );

  if (!documents) {
    if (!error) return <Loading />;
    return (
      <View style={styles.problem}>
        <PersonSwitch family={family} />
        <OfflineCode gym={gym} child={child} />
        <ErrorNotice error={error} />
        <Button
          label="Try again"
          busy={retrying}
          onPress={async () => {
            setRetrying(true);
            await Promise.all([recheckDocuments(), refreshMe(), family.refresh()]);
            setRetrying(false);
          }}
        />
        <Button label="Sign out" variant="link" onPress={() => void signOut()} />
      </View>
    );
  }

  const pending = documents.filter((d) => d.required && !d.signed);
  if (pending.length > 0) return <WaiverStep gym={gym} family={family} pending={pending} onChanged={recheckDocuments} />;

  return (
    <GymContext.Provider value={context}>
      <Stack
        screenOptions={{
          ...stackOptions,
          headerBackTitle: 'Back',
          headerRight: forWhom,
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="bookings" options={{ headerShown: false }} />
        <Stack.Screen name="person" options={{ title: 'Show and book for', headerRight: undefined }} />
        <Stack.Screen name="class/[sessionId]" options={{ title: 'Class' }} />
        <Stack.Screen name="appointment/book" options={{ title: 'Book with a coach' }} />
        <Stack.Screen name="check-in-code" options={{ title: 'Check in' }} />
        <Stack.Screen name="log/[partId]" options={{ title: 'My result' }} />
        <Stack.Screen name="leaderboard/[partId]" options={{ title: 'Leaderboard' }} />
        <Stack.Screen name="records/index" options={{ title: 'My records' }} />
        <Stack.Screen name="records/add" options={{ title: 'Add a lift' }} />
        <Stack.Screen name="records/movement/[movementId]" options={{ title: 'Lift' }} />
        <Stack.Screen name="records/benchmark/[benchmarkId]" options={{ title: 'Benchmark' }} />
        <Stack.Screen name="plan/[planId]" options={{ title: 'Buy a plan' }} />
        <Stack.Screen name="hold/[subscriptionId]" options={{ title: 'Membership on hold' }} />
        <Stack.Screen name="change-plan/[subscriptionId]" options={{ title: 'Change plan' }} />
        <Stack.Screen name="invoice/[invoiceId]" options={{ title: 'Invoice' }} />
        <Stack.Screen name="document/[documentId]" options={{ title: 'Document' }} />
        <Stack.Screen name="messages" options={{ title: 'Messages' }} />
        <Stack.Screen name="payment-methods" options={{ title: 'Payment method', headerBackVisible: false }} />
      </Stack>
    </GymContext.Provider>
  );
}

/** Without a connection the app cannot start, but a code kept on this device still opens the door. */
function OfflineCode({ gym, child }: { gym: Gym; child: Child | undefined }) {
  const { api } = useSession();
  const { credential } = useCheckinCredential(api, gym, child);
  return credential ? <CheckinCode credential={credential} name={child?.firstName} /> : null;
}

const useStyles = makeStyles(({ color, space }) => ({
  problem: { flex: 1, justifyContent: 'center', padding: space.xl, gap: space.md, backgroundColor: color.background },
}));
