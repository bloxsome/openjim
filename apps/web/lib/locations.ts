'use client';

import { useEffect, useState } from 'react';
import { api, type Location } from './api';
import { useLoad, type Loaded } from './hooks';
import { useStaff } from './session';

/** The locations of each gym as last read in this tab. */
const known = new Map<string, Location[]>();

/**
 * The gym's locations. Many pages need them before they can ask for anything else, and they hardly ever change, so those read
 * for an earlier page are shown while they are read again. Until there is a fresh answer, a failure to get one is not
 * reported: the page works, and its own reads say what is wrong.
 */
export function useLocations(wanted = true): Loaded<Location[]> {
  const { orgId } = useStaff();
  const fresh = useLoad<Location[]>(wanted ? () => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }) : null, [orgId]);
  const { data } = fresh;
  useEffect(() => {
    if (data) known.set(orgId, data);
  }, [orgId, data]);
  // Not in the first render: a page reads its address and what the browser remembers in effects, before which it must not ask for anything.
  const [earlier, setEarlier] = useState<Location[]>();
  useEffect(() => setEarlier(wanted ? known.get(orgId) : undefined), [orgId, wanted]);
  return data || !earlier ? fresh : { ...fresh, data: earlier, error: undefined };
}
