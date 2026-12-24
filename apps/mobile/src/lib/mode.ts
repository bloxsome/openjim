import type { Me } from './api';

/** The two sides of the app. Only accounts with both ever hear of them. */
export type Mode = 'member' | 'staff';

/** What the app opens with. `choose`: both are possible and nothing was chosen on this device yet. `none`: the account belongs to no gym. */
export function openingMode(me: Pick<Me, 'memberOf' | 'memberships'>, chosen: Mode | null): Mode | 'choose' | 'none' {
  const member = me.memberOf.length > 0;
  const staff = me.memberships.length > 0;
  if (member && staff) return chosen ?? 'choose';
  if (staff) return 'staff';
  return member ? 'member' : 'none';
}
