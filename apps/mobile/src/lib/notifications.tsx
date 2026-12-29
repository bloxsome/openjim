import type { PushLink } from '@openjim/contracts/push';
import { usePathname, useRootNavigationState, useRouter } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { unwrap } from './api';
import { openHref, readLink } from './notificationLink';
import { phone } from './phone';
import type { Permission } from './phone.types';
import { useSession } from './session';
import { storage } from './storage';

/**
 * What someone answered on this phone. It stays after they sign out, so that signing in again brings their notifications
 * back; others who sign in here are asked for themselves.
 */
type Answer = 'on' | 'off' | 'later';
const keyFor = (userId: string) => `openjim.notifications.${userId}`;

interface NotificationsHere {
  /** Whether this phone, this app and the server can do it at all. */
  possible: boolean;
  permission: Permission;
  /** The server sends them to this phone. */
  on: boolean;
  /** They have not been asked in the app yet, and the phone would let them say yes. */
  offered: boolean;
  /** Asks for the phone's permission where needed. */
  turnOn(): Promise<void>;
  turnOff(): Promise<void>;
  later(): Promise<void>;
  /** To the phone's own settings. Allowing them there and coming back is enough. */
  openSettings(): Promise<void>;
  /** One was tapped and its screen is on the way: the start screen must not go elsewhere meanwhile. */
  opening: boolean;
}

type State = { userId: string; permission: Permission; on: boolean; answer: Answer | null };

const Context = createContext<NotificationsHere | null>(null);

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { api, me } = useSession();
  const userId = me?.user.id;
  const restoring = me === undefined;
  const [state, setState] = useState<State>();
  const [opening, setOpening] = useState<PushLink>();
  const current = useRef(userId);
  current.current = userId;
  /** One at a time: two at once could leave the phone registered after it was switched off. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  /** Bring the server in line with what this person answered and what the phone allows. */
  const sync = useCallback(
    (change?: Answer, ask = false) => {
      const work = async () => {
        if (!phone || !userId || current.current !== userId) return;
        if (change) await storage.set(keyFor(userId), change);
        let answer = change ?? ((await storage.get(keyFor(userId))) as Answer | null);
        let permission = await phone.permission();
        if (ask && permission === 'ask') permission = await phone.ask();
        if (ask && permission !== 'granted') {
          // They said no to the phone's question. The app does not come back to it by itself.
          answer = 'later';
          await storage.set(keyFor(userId), answer);
        }
        const device = await unwrap(api.GET('/v1/me/device'));
        if (device.service !== phone.service) return setState(undefined);
        let { registered } = device;
        if (answer === 'on' && permission === 'granted') {
          const token = await phone.token();
          // Whoever signed in meanwhile has not said yes.
          if (current.current !== userId) return;
          ({ registered } = await unwrap(api.PUT('/v1/me/device', { body: { service: phone.service, token, platform: phone.platform } })));
        } else if (registered) {
          await unwrap(api.DELETE('/v1/me/device'));
          registered = false;
        }
        if (current.current === userId) setState({ userId, permission, on: registered, answer });
      };
      const done = queue.current.then(work);
      queue.current = done.catch(() => undefined);
      return done;
    },
    [api, userId],
  );

  useEffect(() => {
    if (!phone || restoring) return;
    phone.showIf((data) => userId !== undefined && readLink(data)?.for === userId);
    if (!userId) {
      setState(undefined);
      const { silence } = phone;
      queue.current = queue.current.then(silence).catch(() => undefined);
      return;
    }
    // Failing in the background is not worth a word: it is tried again whenever the app is opened.
    const again = () => void sync().catch(() => undefined);
    again();
    const stopTokens = phone.onTokenChange(again);
    const opened = AppState.addEventListener('change', (now) => now === 'active' && again());
    return () => {
      stopTokens();
      opened.remove();
    };
  }, [restoring, userId, sync]);

  const value = useMemo((): NotificationsHere => {
    const known = state?.userId === userId ? state : undefined;
    return {
      possible: known !== undefined,
      permission: known?.permission ?? 'blocked',
      on: known?.on ?? false,
      offered: known !== undefined && known.answer === null && known.permission !== 'blocked',
      turnOn: () => sync('on', true),
      turnOff: () => sync('off'),
      later: () => sync('later'),
      openSettings: async () => {
        await sync('on');
        await phone?.openSettings();
      },
      opening: opening !== undefined,
    };
  }, [state, userId, sync, opening]);

  return (
    <Context.Provider value={value}>
      <OpenFromNotification link={opening} onLink={setOpening} />
      {children}
    </Context.Provider>
  );
}

export function useNotifications(): NotificationsHere {
  const here = useContext(Context);
  if (!here) throw new Error('useNotifications must be used inside NotificationsProvider');
  return here;
}

/** Opens what a notification is about, also when it started the app. */
function OpenFromNotification({ link, onLink }: { link: PushLink | undefined; onLink: (link: PushLink | undefined) => void }) {
  const router = useRouter();
  const arrived = usePathname() === '/open';
  const ready = !!useRootNavigationState()?.key;
  useEffect(() => {
    if (!phone || !ready) return;
    return phone.onOpened((data) => onLink(readLink(data)));
  }, [ready, onLink]);
  // Only once the start screen knows, or its redirect, already under way, could come after this one.
  useEffect(() => {
    if (link) router.replace(openHref(link));
  }, [link, router]);
  useEffect(() => {
    if (link && arrived) onLink(undefined);
  }, [link, arrived, onLink]);
  return null;
}
