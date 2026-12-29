import { useRouter, type Href } from 'expo-router';
import { useEffect } from 'react';
import { useSession } from './session';

let waiting: { userId: string; screen: Href } | undefined;

/** Open this screen once the tabs are there, so that going back from it leads to them. Until then a waiver may have to be signed. */
export function openOnTop(userId: string, screen: Href | undefined): void {
  waiting = screen ? { userId, screen } : undefined;
}

/** For the tabs: opens what is waiting for them. */
export function useOpenOnTop(): void {
  const router = useRouter();
  const { me } = useSession();
  const userId = me?.user.id;
  useEffect(() => {
    const next = waiting;
    waiting = undefined;
    // Somebody else may have signed in meanwhile.
    if (next && next.userId === userId) router.push(next.screen);
  }, [router, userId]);
}
