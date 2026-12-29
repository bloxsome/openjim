import { createApiClient, type ApiClient } from '@openjim/api-client';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { unwrap, type Gym, type Me, type SessionResponse, type StaffGym } from './api';
import { forgetFamily } from './family';
import type { Mode } from './mode';
import { abandonHostedSetup } from './hostedSetup';
import { forgetAnswer } from './notificationAnswer';
import { STAFF_LOCATION_KEY } from './staff';
import { storage } from './storage';

const TOKEN_KEY = 'openjim.session';
const GYM_KEY = 'openjim.gym';
const STAFF_GYM_KEY = 'openjim.staffGym';
const MODE_KEY = 'openjim.mode';
const ME_KEY = 'openjim.me';
/** The session of someone who signed out while the server could not be reached. */
const ENDING_KEY = 'openjim.ending';
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000';

/**
 * Who was signed in last, for a start without a connection. Kept small, because the keychain takes about 2 KB per entry.
 * Staff memberships are left out: everything staff do needs the server.
 */
async function remember({ user, memberOf }: Me): Promise<void> {
  await storage.set(ME_KEY, JSON.stringify({ user, memberships: [], memberOf: memberOf.slice(0, 5) })).catch(() => {});
}
async function remembered(): Promise<Me | null> {
  try {
    return JSON.parse((await storage.get(ME_KEY)) ?? 'null') as Me | null;
  } catch {
    return null;
  }
}

/** Leave nothing of whoever was signed in on this device. */
async function forget(memberOf: Gym[]): Promise<void> {
  const gyms = new Set([...memberOf, ...((await remembered())?.memberOf ?? [])].map((g) => g.orgId));
  await Promise.all([...[TOKEN_KEY, ME_KEY].map((key) => storage.remove(key).catch(() => {})), ...[...gyms].map(forgetFamily)]);
}

/** Ends a session on the server, and with it its notifications. Says whether it is over. */
async function endOnServer(token: string): Promise<boolean> {
  const { response } = await createApiClient({ baseUrl: API_URL, getToken: () => token }).POST('/v1/auth/logout').catch(() => ({ response: undefined }));
  return response !== undefined && (response.ok || response.status === 401);
}
async function endLeftOver(): Promise<void> {
  const token = await storage.get(ENDING_KEY).catch(() => null);
  if (token && (await endOnServer(token))) await storage.remove(ENDING_KEY).catch(() => {});
}

export interface JoinInput {
  slug: string;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  inviteCode?: string;
  /** The member asked for news and offers. Left out unless they did. */
  marketingOptIn?: boolean;
}

type Acting = { orgId: string; personId: string } | undefined;

interface Session {
  api: ApiClient;
  /** From now on the member routes of that gym are asked about this child. */
  actFor(child: Acting): void;
  /** undefined while the stored session is being restored. */
  me: Me | null | undefined;
  /** The gym the member is looking at: the remembered choice, else the first one. */
  gym: Gym | undefined;
  selectGym(orgId: string): Promise<void>;
  /** The gym they work at that is shown in staff mode: the remembered choice, else the first one. */
  staffGym: StaffGym | undefined;
  selectStaffGym(orgId: string): Promise<void>;
  /** The side of the app chosen on this device; see `openingMode` for what it means for this account. */
  mode: Mode | null;
  selectMode(mode: Mode): Promise<void>;
  /** The server could not be asked at the start, so `me` is what this device remembers. */
  offline: boolean;
  /** Both throw an ApiError with the server's message when refused. */
  signIn(email: string, password: string): Promise<void>;
  join(input: JoinInput): Promise<void>;
  signOut(): Promise<void>;
  /** Delete the account for good, and everything this device remembers. `onDone` runs just before the session ends here. Throws as signing in does. */
  deleteAccount(password: string, onDone: () => void): Promise<void>;
  /** Look again at who is signed in, e.g. whether the email was confirmed meanwhile. Keeps what is known if that fails. */
  refreshMe(): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const token = useRef<string | null>(null);
  const [me, setMe] = useState<Me | null>();
  const [gymId, setGymId] = useState<string | null>(null);
  const [staffGymId, setStaffGymId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [offline, setOffline] = useState(false);
  const acting = useRef<Acting>(undefined);
  const api = useMemo(
    () => createApiClient({ baseUrl: API_URL, getToken: () => token.current, actingFor: (orgId) => (acting.current?.orgId === orgId ? acting.current.personId : undefined) }),
    [],
  );
  const actFor = useCallback((child: Acting) => {
    acting.current = child;
  }, []);

  /** The gyms whose codes and family may be kept on this device. */
  const memberOf = useRef<Gym[]>([]);
  const know = useCallback((known: Me) => {
    memberOf.current = known.memberOf;
    setMe(known);
    setOffline(false);
    void remember(known);
  }, []);

  /** End the session on this device, however it came to its end: the check-in codes kept here go with it. */
  const end = useCallback(async () => {
    token.current = null;
    await forget(memberOf.current);
    memberOf.current = [];
    setMe(null);
  }, []);

  // A layout effect, so that it is in place before the first request.
  useLayoutEffect(() => {
    const watch: Parameters<ApiClient['use']>[0] = {
      async onResponse({ request, response, schemaPath }) {
        // There a 401 is about the password that was sent along.
        if (response.status !== 401 || /^\/v1\/(auth|public)\//.test(schemaPath)) return;
        // An answer to an earlier session says nothing about whoever has signed in since.
        if (token.current && request.headers.get('authorization') === `Bearer ${token.current}`) await end();
      },
    };
    api.use(watch);
    return () => api.eject(watch);
  }, [api, end]);

  useEffect(() => {
    void (async () => {
      const [storedToken, storedGym, storedStaffGym, storedMode] = await Promise.all([TOKEN_KEY, GYM_KEY, STAFF_GYM_KEY, MODE_KEY].map((key) => storage.get(key))).catch(() => []);
      token.current = storedToken ?? null;
      setGymId(storedGym ?? null);
      setStaffGymId(storedStaffGym ?? null);
      setMode(storedMode === 'member' || storedMode === 'staff' ? storedMode : null);
      if (!token.current) return setMe(null);
      const { data, response } = await api.GET('/v1/me').catch(() => ({ data: undefined, response: undefined }));
      if (data) return know(data);
      // The session is over, and has been ended above.
      if (response?.status === 401) return;
      // The server cannot be asked. Whoever was signed in still is: at the gym's door they need their check-in code, not a sign-in form.
      setOffline(true);
      setMe(await remembered());
    })();
  }, [api, know]);

  useEffect(() => {
    void endLeftOver();
    const opened = AppState.addEventListener('change', (state) => state === 'active' && void endLeftOver());
    return () => opened.remove();
  }, []);

  const selectMode = useCallback(async (chosen: Mode) => {
    setMode(chosen);
    await storage.set(MODE_KEY, chosen).catch(() => {});
  }, []);

  const accept = useCallback(async (session: SessionResponse, preferOrgId?: string) => {
    token.current = session.token;
    await storage.set(TOKEN_KEY, session.token);
    void endLeftOver();
    if (preferOrgId) {
      setGymId(preferOrgId);
      await storage.set(GYM_KEY, preferOrgId);
    }
    // The sign-in answer does not say whether the email is confirmed; signing in still works if asking fails.
    const { data } = await api.GET('/v1/me').catch(() => ({ data: undefined }));
    know(data ?? { user: session.user, memberships: session.memberships, memberOf: session.memberOf });
  }, [api, know]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      await accept(await unwrap(api.POST('/v1/auth/login', { body: { email, password } })));
    },
    [api, accept],
  );

  const join = useCallback(
    async ({ slug, inviteCode, ...rest }: JoinInput) => {
      const session = await unwrap(
        api.POST('/v1/public/orgs/{slug}/join', {
          params: { path: { slug } },
          body: { ...rest, ...(inviteCode ? { inviteCode } : {}) },
        }),
      );
      // Whoever has just joined a gym wants to see it, also on a phone last used for work.
      await selectMode('member');
      await accept(session, session.memberOf.find((g) => g.orgSlug === slug)?.orgId);
    },
    [api, accept, selectMode],
  );

  const signOut = useCallback(async () => {
    // The local session ends even if the server cannot be reached. It is then ended there at the next chance.
    const ending = token.current;
    if (ending && !(await endOnServer(ending))) await storage.set(ENDING_KEY, ending).catch(() => {});
    await end();
  }, [end]);

  const userId = me?.user.id;
  const deleteAccount = useCallback(
    async (password: string, onDone: () => void) => {
      await unwrap(api.POST('/v1/me/deletion', { body: { password } }));
      onDone();
      await end();
      if (userId) await forgetAnswer(userId);
      // Signing out leaves these for whoever signs in again.
      setGymId(null);
      setStaffGymId(null);
      setMode(null);
      await Promise.all([GYM_KEY, STAFF_GYM_KEY, MODE_KEY, STAFF_LOCATION_KEY].map((key) => storage.remove(key).catch(() => {})));
      await abandonHostedSetup(false);
    },
    [api, end, userId],
  );

  const refreshMe = useCallback(async () => {
    const asked = token.current;
    if (!asked) return;
    const { data } = await api.GET('/v1/me').catch(() => ({ data: undefined }));
    // Ignore an answer that arrives after signing out.
    if (data && token.current === asked) know(data);
  }, [api, know]);

  const selectGym = useCallback(async (orgId: string) => {
    setGymId(orgId);
    await storage.set(GYM_KEY, orgId);
  }, []);

  const selectStaffGym = useCallback(async (orgId: string) => {
    setStaffGymId(orgId);
    await storage.set(STAFF_GYM_KEY, orgId);
  }, []);

  const gym = useMemo(() => me?.memberOf.find((g) => g.orgId === gymId) ?? me?.memberOf[0], [me, gymId]);
  const staffGym = useMemo(() => me?.memberships.find((m) => m.org.id === staffGymId) ?? me?.memberships[0], [me, staffGymId]);

  const value = useMemo(
    () => ({ api, actFor, me, gym, selectGym, staffGym, selectStaffGym, mode, selectMode, offline, signIn, join, signOut, deleteAccount, refreshMe }),
    [api, actFor, me, gym, selectGym, staffGym, selectStaffGym, mode, selectMode, offline, signIn, join, signOut, deleteAccount, refreshMe],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside SessionProvider');
  return session;
}
