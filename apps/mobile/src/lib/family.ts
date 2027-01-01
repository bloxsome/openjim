import type { ApiClient } from '@openjim/api-client';
import { useCallback, useEffect, useState } from 'react';
import { unwrap, type Child, type Gym, type MyFamily } from './api';
import { forgetCredential } from './checkinCredential';
import { storage } from './storage';

/**
 * On the device: the children this account acts for at a gym, so that their check-in codes are at hand without a
 * connection, and whom the app was about last.
 */
type Kept = Pick<MyFamily, 'children'> & { childId: string | null };

const keyFor = (orgId: string) => `openjim.family.${orgId}`;
/** The keychain takes about 2 KB per entry. */
const MOST = 12;

async function kept(orgId: string): Promise<Kept | null> {
  try {
    return JSON.parse((await storage.get(keyFor(orgId))) ?? 'null') as Kept | null;
  } catch {
    return null;
  }
}
const keep = (orgId: string, { children, childId }: Kept) =>
  storage.set(keyFor(orgId), JSON.stringify({ children: children.slice(0, MOST), childId } satisfies Kept)).catch(() => {});

/** Leave nothing of this gym's family on the device, codes included. */
export async function forgetFamily(orgId: string): Promise<void> {
  const children = (await kept(orgId))?.children ?? [];
  await Promise.all([storage.remove(keyFor(orgId)).catch(() => {}), forgetCredential(orgId), ...children.map((c) => forgetCredential(orgId, c.personId))]);
}

/** The members' area on screen, which has to hear that a notification is about someone else. */
const showing = new Set<(orgId: string, childId: string | undefined) => void>();

/** From now on, the app is about this child at a gym, or about the signed-in person themselves. */
export async function showPerson(orgId: string, children: Child[], childId: string | undefined): Promise<void> {
  await keep(orgId, { children, childId: childId ?? null });
  for (const tell of showing) tell(orgId, childId);
}

export interface FamilyAtGym {
  children: Child[];
  payer: MyFamily['payer'];
  /** The child the app is about; undefined when it is about the signed-in person. */
  child: Child | undefined;
  choose(childId: string | undefined): Promise<void>;
  refresh(): Promise<void>;
}

/**
 * Whom the signed-in person acts for at a gym, and for whom now. Undefined until that is known. `onKept` hears before the
 * server is asked whom the app was about last, which is nearly always whom it will be about.
 */
export function useFamilyAtGym(api: ApiClient, { orgId }: Gym, onKept: (childId: string | undefined) => void): FamilyAtGym | undefined {
  const [family, setFamily] = useState<MyFamily>();
  const [childId, setChildId] = useState<string>();

  const refresh = useCallback(async () => {
    const before = await kept(orgId);
    try {
      const fresh = await unwrap(api.GET('/v1/my/orgs/{orgId}/family', { params: { path: { orgId } } }));
      setFamily(fresh);
      const mine = new Set(fresh.children.map((c) => c.personId));
      const gone = (before?.children ?? []).filter((c) => !mine.has(c.personId));
      await Promise.all(gone.map((c) => forgetCredential(orgId, c.personId)));
      // Read again: they may have switched meanwhile.
      const chosen = (await kept(orgId))?.childId;
      await keep(orgId, { children: fresh.children, childId: chosen && mine.has(chosen) ? chosen : null });
    } catch {
      // Without an answer it stays as it was; the screens say that the server cannot be reached.
      setFamily((known) => known ?? { children: before?.children ?? [], payer: null });
    }
  }, [api, orgId]);

  useEffect(() => {
    void (async () => {
      const before = await kept(orgId);
      onKept(before?.childId ?? undefined);
      if (before?.childId) setChildId(before.childId);
      await refresh();
    })();
  }, [orgId, refresh, onKept]);

  useEffect(() => {
    const told = (gymId: string, chosen: string | undefined) => {
      if (gymId === orgId) setChildId(chosen);
    };
    showing.add(told);
    return () => void showing.delete(told);
  }, [orgId]);

  const choose = useCallback(
    async (chosen: string | undefined) => {
      setChildId(chosen);
      await keep(orgId, { children: family?.children ?? [], childId: chosen ?? null });
    },
    [family, orgId],
  );

  return family && { ...family, child: family.children.find((c) => c.personId === childId), choose, refresh };
}
