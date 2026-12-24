'use client';

import { createContext, useContext } from 'react';
import type { Me, MemberOf, Membership, MyFamily, Org } from './api';

export interface Staff {
  me: Me;
  membership: Membership;
  org: Org;
  orgId: string;
  /** The zone of the gym's own dates. A class or appointment has that of its location. */
  timezone: string;
  /** Whether the signed-in user holds a permission in this organization. The API enforces it regardless. */
  can: (permission: string) => boolean;
  /** Fetch /v1/me again, e.g. after renaming the gym or changing its payment provider. */
  reloadMe: () => Promise<void>;
}

export const StaffContext = createContext<Staff | null>(null);

export function useStaff(): Staff {
  const staff = useContext(StaffContext);
  if (!staff) throw new Error('useStaff must be used inside the staff layout');
  return staff;
}

export const ORG_STORAGE_KEY = 'openjim.org';

export interface MemberPages extends MemberOf {
  /** Whom the pages are about when that is a child of the signed-in guardian. */
  child: MyFamily['children'][number] | undefined;
  /** Whoever pays for the family, if anyone does. */
  payer: MyFamily['payer'];
  /** Whether the signed-in person can pay for whom the pages are about. */
  mayPay: boolean;
}

export const MemberContext = createContext<MemberPages | null>(null);

/** The gym whose member pages are open, and whom they are about. */
export function useMembership(): MemberPages {
  const gym = useContext(MemberContext);
  if (!gym) throw new Error('useMembership must be used inside the member layout');
  return gym;
}
