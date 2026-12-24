import { createContext, useContext } from 'react';
import type { Gym } from './api';
import type { FamilyAtGym } from './family';

interface GymContextValue {
  gym: Gym;
  orgId: string;
  family: FamilyAtGym;
  /** The child the app is about; undefined when it is about the signed-in person. */
  child: FamilyAtGym['child'];
  /** Whether the signed-in person can pay for whom the app is about. */
  mayPay: boolean;
  /** Look again for documents waiting to be signed; the waiver step appears if there are any. */
  recheckDocuments(): Promise<void>;
}

export const GymContext = createContext<GymContextValue | null>(null);

/** The gym the signed-in member is using. Only available inside the signed-in area. */
export function useGym(): GymContextValue {
  const value = useContext(GymContext);
  if (!value) throw new Error('useGym must be used inside the signed-in area');
  return value;
}
