import { createContext, useContext } from 'react';
import type { Location, StaffGym } from './api';

/** On the device: where they checked people in last. */
export const STAFF_LOCATION_KEY = 'openjim.staffLocation';

interface Staff {
  gym: StaffGym;
  orgId: string;
  userId: string;
  can(permission: string): boolean;
  locations: Location[];
  /** The location's name where the gym has more than one, else nothing. */
  placeOf(locationId: string): string | undefined;
  /** Where they check people in: remembered on this device. */
  location: Location | undefined;
  selectLocation(locationId: string): void;
  /** Look again at what they may do and where the gym is. */
  refreshGym(): Promise<void>;
}

export const StaffContext = createContext<Staff | null>(null);

/** The gym a staff member is working at. Only available inside the staff area. */
export function useStaff(): Staff {
  const value = useContext(StaffContext);
  if (!value) throw new Error('useStaff must be used inside the staff area');
  return value;
}
