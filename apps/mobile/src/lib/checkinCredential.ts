import type { ApiClient } from '@openjim/api-client';
import { useCallback, useEffect, useState } from 'react';
import { toApiError, unwrap, type ApiError, type Child, type Gym } from './api';
import { storage } from './storage';

/** What this device makes check-in codes from. `ahead` is how far the server's clock is ahead of this one, in ms. */
export interface StoredCredential {
  id: string;
  secret: string;
  ahead: number;
}

/** On the device it says whose it is, so that whoever signs in next is not shown the code of the one before. */
type Kept = StoredCredential & { personId: string };

const keyFor = (orgId: string, childId?: string) => `openjim.checkin.${orgId}${childId ? `.${childId}` : ''}`;
export const forgetCredential = (orgId: string, childId?: string) => storage.remove(keyFor(orgId, childId)).catch(() => undefined);

async function stored(key: string, personId: string): Promise<StoredCredential | undefined> {
  try {
    const kept = JSON.parse((await storage.get(key)) ?? 'null') as Kept | null;
    return kept?.personId === personId ? kept : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The credential kept on this device, so that codes work without a connection,
 * and a fresh look at the server's in the background. `error` with a credential
 * still there means that the server could not be asked.
 */
export function useCheckinCredential(api: ApiClient, { orgId, personId: ownId }: Gym, child: Child | undefined) {
  const childId = child?.personId;
  const personId = childId ?? ownId;
  const key = keyFor(orgId, childId);
  const [credential, setCredential] = useState<StoredCredential>();
  const [error, setError] = useState<ApiError | null>(null);

  const refresh = useCallback(async () => {
    const kept = await stored(key, personId);
    if (kept) setCredential(kept);
    try {
      const { id, secret, serverTime } = await unwrap(api.POST('/v1/my/orgs/{orgId}/checkin-code', { params: { path: { orgId }, ...(childId ? { header: { 'x-person-id': childId } } : {}) } }));
      const fresh = { id, secret, ahead: Date.parse(serverTime) - Date.now() };
      setCredential(fresh);
      setError(null);
      await storage.set(key, JSON.stringify({ ...fresh, personId } satisfies Kept)).catch(() => undefined);
    } catch (err) {
      const failed = toApiError(err);
      // Any refusal ends the codes; only silence or a server fault leaves them as they are.
      if (failed.status >= 400 && failed.status < 500 && failed.status !== 429) {
        setCredential(undefined);
        await forgetCredential(orgId, childId);
      }
      setError(failed);
    }
  }, [api, orgId, childId, personId, key]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { credential, error, refresh };
}
