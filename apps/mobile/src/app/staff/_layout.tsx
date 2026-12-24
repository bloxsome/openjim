import { Redirect, Stack } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { SignInFirst } from '@/components/SignInFirst';
import { Button, Centered, ErrorNotice, Loading } from '@/components/ui';
import { toApiError, unwrap, type ApiError, type Location, type StaffGym } from '@/lib/api';
import { useSession } from '@/lib/session';
import { StaffContext } from '@/lib/staff';
import { storage } from '@/lib/storage';
import { theme } from '@/lib/theme';
import { useWasSignedIn } from '@/lib/useWasSignedIn';

const LOCATION_KEY = 'openjim.staffLocation';

/** The staff area: only for accounts that work at a gym. */
export default function StaffLayout() {
  const { me, staffGym } = useSession();
  const signedOut = useWasSignedIn();
  if (me === undefined) return <Loading />;
  if (me === null) return <SignInFirst signedOut={signedOut} />;
  if (!staffGym) return <Redirect href="/" />;
  // Keyed by gym so switching gyms starts from a clean slate.
  return <StaffArea key={staffGym.org.id} gym={staffGym} userId={me.user.id} />;
}

function StaffArea({ gym, userId }: { gym: StaffGym; userId: string }) {
  const { api, refreshMe, signOut } = useSession();
  const orgId = gym.org.id;
  // Nothing is shown before the locations are known: checking people in needs one.
  const [locations, setLocations] = useState<Location[]>();
  const [locationId, setLocationId] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const refreshGym = useCallback(async () => {
    try {
      const [found] = await Promise.all([unwrap(api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } })), refreshMe()]);
      setLocations(found);
      setError(null);
    } catch (err) {
      setError(toApiError(err));
    }
  }, [api, orgId, refreshMe]);

  useEffect(() => {
    void storage.get(LOCATION_KEY).then(setLocationId, () => undefined);
    void refreshGym();
  }, [refreshGym]);

  const staff = useMemo(() => {
    const all = locations ?? [];
    return {
      gym,
      orgId,
      userId,
      can: (permission: string) => gym.permissions.includes(permission),
      locations: all,
      placeOf: (id: string) => (all.length > 1 ? all.find((l) => l.id === id)?.name : undefined),
      location: all.find((l) => l.id === locationId) ?? all[0],
      selectLocation: (id: string) => {
        setLocationId(id);
        void storage.set(LOCATION_KEY, id).catch(() => undefined);
      },
      refreshGym,
    };
  }, [gym, orgId, userId, locations, locationId, refreshGym]);

  if (!locations) {
    if (!error) return <Loading />;
    return (
      <Centered title={gym.org.name}>
        <ErrorNotice error={error} />
        <Button label="Try again" onPress={() => void refreshGym()} />
        <Button label="Sign out" variant="link" onPress={() => void signOut()} />
      </Centered>
    );
  }

  return (
    <StaffContext.Provider value={staff}>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.color.surface },
          headerTintColor: theme.color.text,
          headerBackTitle: 'Back',
          contentStyle: { backgroundColor: theme.color.background },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="class/[sessionId]/index" options={{ title: 'Class' }} />
        <Stack.Screen name="class/[sessionId]/add" options={{ title: 'Add someone' }} />
        <Stack.Screen name="class/[sessionId]/results" options={{ title: 'Results' }} />
        <Stack.Screen name="class/[sessionId]/result" options={{ title: 'Result' }} />
        <Stack.Screen name="person/[personId]" options={{ title: 'Person' }} />
      </Stack>
    </StaffContext.Provider>
  );
}
