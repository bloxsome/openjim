import { effectivePermissions } from '../auth.js';
import type { locations, orgs, roles } from '../db/schema.js';

type OrgRow = typeof orgs.$inferSelect;
type LocationRow = typeof locations.$inferSelect;
type RoleRow = typeof roles.$inferSelect;

export const toOrg = (o: OrgRow) => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  paymentProvider: o.paymentProvider,
  defaultCurrency: o.defaultCurrency,
  brandColor: o.brandColor,
  createdAt: o.createdAt.toISOString(),
});

export const toLocation = (l: LocationRow) => ({
  id: l.id,
  orgId: l.orgId,
  name: l.name,
  timezone: l.timezone,
  createdAt: l.createdAt.toISOString(),
});

export const toRole = (r: RoleRow) => ({
  id: r.id,
  orgId: r.orgId,
  name: r.name,
  isOwner: r.isOwner,
  permissions: r.permissions,
});

export const toMembership = (m: { org: OrgRow; role: RoleRow; coach: boolean; timezone: string }) => ({
  org: toOrg(m.org),
  role: toRole(m.role),
  permissions: effectivePermissions(m.role),
  coach: m.coach,
  timezone: m.timezone,
});
