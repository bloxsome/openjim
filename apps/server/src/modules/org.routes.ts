import { api, isPermission, PERMISSIONS } from '@openjim/contracts';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { OrgContext } from '../auth.js';
import type { Database, Tx } from '../db/client.js';
import { coachProfiles, leadSettings, locations, orgMembers, orgs, people, roles, staffInvites, users } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { isForeignKeyViolation, isUniqueViolation } from '../lib/pg.js';
import { webhookUrl } from './billing/provider.js';
import { toLocation, toOrg, toRole } from './mappers.js';
import { moveClasses } from './move-classes.js';

const OrgParams = z.object({ orgId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };

/** Nobody may hand out a permission they do not hold themselves. */
function assertCanGrant(ctx: OrgContext, permissions: string[]): void {
  const unknown = permissions.filter((p) => !isPermission(p));
  if (unknown.length) throw badRequest(`Unknown permission(s): ${unknown.join(', ')}`);
  const missing = permissions.filter((p) => !ctx.permissions.has(p));
  if (missing.length) throw forbidden(`You cannot grant permissions you do not hold: ${missing.join(', ')}`);
}

/** The caller may assign a role only if they hold everything it grants. */
export async function loadAssignableRole(db: Database, ctx: OrgContext, roleId: string) {
  const [role] = await db.withOrg(ctx.orgId, (tx) => tx.select().from(roles).where(eq(roles.id, roleId)));
  if (!role) throw badRequest('Unknown role');
  if (role.isOwner && !ctx.isOwner) throw forbidden('Only an owner can make someone an owner');
  if (!role.isOwner) assertCanGrant(ctx, role.permissions);
  return role;
}

/** Nobody may demote or take off the staff a colleague who can do more than they can, whether directly or by changing their role. */
function assertHoldsAll(ctx: OrgContext, permissions: string[], message: string): void {
  if (!ctx.isOwner && !permissions.every((p) => ctx.permissions.has(p))) throw forbidden(message);
}

/**
 * Withdraw the open invites of these people that they could not send any more. Whoever sends an invite is shown its
 * link, so it would let them back in with another address.
 */
async function withdrawInvites(tx: Tx, senders: SQL): Promise<void> {
  await tx.delete(staffInvites).where(
    and(
      isNull(staffInvites.acceptedAt),
      sql`${staffInvites.invitedBy} in (${senders})`,
      sql`not exists (
        select 1 from org_members m join roles sender on sender.id = m.role_id join roles given on given.id = ${staffInvites.roleId}
        where m.user_id = ${staffInvites.invitedBy}
          and (sender.is_owner or ('member.manage' = any (sender.permissions) and not given.is_owner and given.permissions <@ sender.permissions)))`,
    ),
  );
}

/** Lock someone's place on the staff to change or end it. Only by who can do all they can. An owner's only by an owner, and never the last one's. */
async function lockStaffMember(tx: Tx, ctx: OrgContext, userId: string, { staysOwner = false } = {}): Promise<void> {
  const [current] = await tx
    .select({ isOwner: roles.isOwner, permissions: roles.permissions })
    .from(orgMembers)
    .innerJoin(roles, eq(roles.id, orgMembers.roleId))
    .where(eq(orgMembers.userId, userId));
  if (!current) throw notFound('Member not found');
  assertHoldsAll(ctx, current.permissions, 'You cannot change or remove someone who has permissions you do not hold');
  if (!current.isOwner || staysOwner) return;
  if (!ctx.isOwner) throw forbidden('Only an owner can change an owner');
  // All owner rows are locked so that two owners who do this to each other at once cannot both pass the check.
  const owners = await tx
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .innerJoin(roles, and(eq(roles.id, orgMembers.roleId), eq(roles.isOwner, true)))
    .for('update', { of: orgMembers });
  if (owners.length <= 1) throw conflict('An organization must keep at least one owner');
}

export const orgRoutes =
  ({ db, auth, payments, credentials, config }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/permissions',
      { schema: { tags: ['roles'], summary: 'Every permission a role can hold', response: { 200: api.PermissionCatalogue } } },
      async () => Object.entries(PERMISSIONS).map(([key, description]) => ({ key, description })),
    );

    // Organization ---------------------------------------------------------

    app.get(
      '/orgs/:orgId',
      { schema: { tags: ['orgs'], summary: 'Get an organization', params: OrgParams, response: { 200: api.Org, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const [org] = await db.withOrg(ctx.orgId, (tx) => tx.select().from(orgs));
        if (!org) throw notFound();
        return toOrg(org);
      },
    );

    app.patch(
      '/orgs/:orgId',
      {
        schema: { tags: ['orgs'], summary: 'Update an organization', params: OrgParams, body: api.UpdateOrgBody, response: { 200: api.Org, ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'org.update');
        const org = await db.withOrg(ctx.orgId, async (tx) => {
          const [org] = await tx.update(orgs).set({ name: req.body.name }).where(eq(orgs.id, ctx.orgId)).returning();
          if (!org) throw notFound();
          await emit(tx, ctx.orgId, 'org.updated', { orgId: org.id, name: org.name });
          return org;
        });
        return toOrg(org);
      },
    );

    // Locations ------------------------------------------------------------

    app.get(
      '/orgs/:orgId/locations',
      { schema: { tags: ['locations'], summary: 'List locations', params: OrgParams, response: { 200: z.array(api.Location), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) => tx.select().from(locations).orderBy(asc(locations.name)));
        return rows.map(toLocation);
      },
    );

    app.post(
      '/orgs/:orgId/locations',
      {
        schema: {
          tags: ['locations'],
          summary: 'Create a location',
          params: OrgParams,
          body: api.CreateLocationBody,
          response: { 201: api.Location, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'location.manage');
        const location = await db.withOrg(ctx.orgId, async (tx) => {
          const [location] = await tx.insert(locations).values({ orgId: ctx.orgId, ...req.body }).returning();
          await emit(tx, ctx.orgId, 'location.created', { locationId: location!.id, name: location!.name, timezone: location!.timezone });
          return location!;
        });
        return reply.code(201).send(toLocation(location));
      },
    );

    app.patch(
      '/orgs/:orgId/locations/:locationId',
      {
        schema: {
          tags: ['locations'],
          summary: 'Update a location',
          description:
            'With another time zone, upcoming recurring classes keep their local date and time, with their bookings. Single classes and appointments stay at the moment they were entered for, and so does a class that people have checked in to or whose new time has passed. Refused with `coach_booked` (409) when a class would move onto an appointment of its coach.',
          params: OrgParams.extend({ locationId: z.uuid() }),
          body: api.UpdateLocationBody,
          response: { 200: api.Location, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'location.manage');
        const location = await db.withOrg(ctx.orgId, async (tx) => {
          const [current] = await tx.select().from(locations).where(eq(locations.id, req.params.locationId)).for('no key update');
          const { timezone } = req.body;
          if (current && timezone && timezone !== current.timezone) await moveClasses(tx, current, timezone, new Date());
          const [location] = await tx
            .update(locations)
            .set({ ...req.body, name: req.body.name ?? sql`${locations.name}` })
            .where(eq(locations.id, req.params.locationId))
            .returning();
          if (!location) throw notFound('Location not found');
          await emit(tx, ctx.orgId, 'location.updated', { locationId: location.id, name: location.name, timezone: location.timezone });
          return location;
        });
        return toLocation(location);
      },
    );

    // Roles ----------------------------------------------------------------

    app.get(
      '/orgs/:orgId/roles',
      { schema: { tags: ['roles'], summary: 'List roles', params: OrgParams, response: { 200: z.array(api.Role), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) => tx.select().from(roles).orderBy(asc(roles.name)));
        return rows.map(toRole);
      },
    );

    app.post(
      '/orgs/:orgId/roles',
      {
        schema: {
          tags: ['roles'],
          summary: 'Create a custom role',
          params: OrgParams,
          body: api.CreateRoleBody,
          response: { 201: api.Role, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'role.manage');
        const permissions = [...new Set(req.body.permissions)];
        assertCanGrant(ctx, permissions);
        try {
          const role = await db.withOrg(ctx.orgId, async (tx) => {
            const [role] = await tx.insert(roles).values({ orgId: ctx.orgId, name: req.body.name, permissions }).returning();
            await emit(tx, ctx.orgId, 'role.created', { roleId: role!.id, name: role!.name, permissions: role!.permissions });
            return role!;
          });
          return reply.code(201).send(toRole(role));
        } catch (err) {
          if (isUniqueViolation(err)) throw conflict('A role with this name already exists');
          throw err;
        }
      },
    );

    app.patch(
      '/orgs/:orgId/roles/:roleId',
      {
        schema: {
          tags: ['roles'],
          summary: 'Rename a role or change its permissions',
          description: 'Only by someone who holds every permission the role has now, and every one it is to have.',
          params: OrgParams.extend({ roleId: z.uuid() }),
          body: api.UpdateRoleBody,
          response: { 200: api.Role, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'role.manage');
        const permissions = req.body.permissions && [...new Set(req.body.permissions)];
        if (permissions) assertCanGrant(ctx, permissions);
        try {
          const role = await db.withOrg(ctx.orgId, async (tx) => {
            const [current] = await tx.select().from(roles).where(eq(roles.id, req.params.roleId)).for('update');
            if (!current) throw notFound('Role not found');
            if (current.isOwner) throw forbidden('The owner role cannot be changed');
            assertHoldsAll(ctx, current.permissions, 'You cannot change a role that has permissions you do not hold');
            const [role] = await tx
              .update(roles)
              .set({ name: req.body.name ?? current.name, permissions: permissions ?? current.permissions })
              .where(eq(roles.id, current.id))
              .returning();
            await withdrawInvites(tx, sql`select user_id from org_members where role_id = ${role!.id}`);
            await emit(tx, ctx.orgId, 'role.updated', { roleId: role!.id, name: role!.name, permissions: role!.permissions });
            return role!;
          });
          return toRole(role);
        } catch (err) {
          if (isUniqueViolation(err)) throw conflict('A role with this name already exists');
          throw err;
        }
      },
    );

    app.delete(
      '/orgs/:orgId/roles/:roleId',
      {
        schema: {
          tags: ['roles'],
          summary: 'Delete a role nobody holds',
          params: OrgParams.extend({ roleId: z.uuid() }),
          response: { 204: z.null(), 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'role.manage');
        try {
          await db.withOrg(ctx.orgId, async (tx) => {
            const [current] = await tx.select().from(roles).where(eq(roles.id, req.params.roleId));
            if (!current) throw notFound('Role not found');
            if (current.isOwner) throw forbidden('The owner role cannot be deleted');
            await tx.delete(roles).where(eq(roles.id, current.id));
          });
        } catch (err) {
          if (isForeignKeyViolation(err)) throw conflict('This role is still assigned to someone');
          throw err;
        }
        return reply.code(204).send(null);
      },
    );

    // Members --------------------------------------------------------------

    app.get(
      '/orgs/:orgId/members',
      { schema: { tags: ['members'], summary: 'List people in the organization', params: OrgParams, response: { 200: z.array(api.OrgMember), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'member.read');
        const rows = await db.withOrg(ctx.orgId, (tx) =>
          tx
            .select({ id: users.id, email: users.email, name: users.name, roleId: orgMembers.roleId })
            .from(orgMembers)
            .innerJoin(users, eq(users.id, orgMembers.userId))
            .orderBy(asc(users.name)),
        );
        return rows.map((r) => ({ user: { id: r.id, email: r.email, name: r.name }, roleId: r.roleId }));
      },
    );

    app.patch(
      '/orgs/:orgId/members/:userId',
      {
        schema: {
          tags: ['members'],
          summary: "Change a person's role",
          description: 'Only by someone who holds every permission the person has now, and every one the new role grants.',
          params: OrgParams.extend({ userId: z.uuid() }),
          body: api.ChangeMemberRoleBody,
          response: { 200: api.OrgMember, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'member.manage');
        const role = await loadAssignableRole(db, ctx, req.body.roleId);

        return db.withOrg(ctx.orgId, async (tx) => {
          const { userId } = req.params;
          await lockStaffMember(tx, ctx, userId, { staysOwner: role.isOwner });
          await tx.update(orgMembers).set({ roleId: role.id }).where(eq(orgMembers.userId, userId));
          await withdrawInvites(tx, sql`${userId}::uuid`);
          await emit(tx, ctx.orgId, 'member.role_changed', { userId, roleId: role.id });
          const [user] = await tx.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.id, userId));
          return { user: user!, roleId: role.id };
        });
      },
    );

    app.delete(
      '/orgs/:orgId/members/:userId',
      {
        schema: {
          tags: ['members'],
          summary: 'Take someone off the staff',
          description:
            'Only by someone who holds every permission the person has. They lose access to this gym at once, and invites they sent stop working. What they did stays, as do their account and their own membership. ' +
            'A coach’s upcoming classes stay on the schedule, marked as needing a coach; so do their appointments, until someone moves or cancels them. Their leads have no owner.',
          params: OrgParams.extend({ userId: z.uuid() }),
          response: { 204: z.null(), 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'member.manage');
        const { userId } = req.params;
        await db.withOrg(ctx.orgId, async (tx) => {
          await lockStaffMember(tx, ctx, userId);
          await tx.delete(orgMembers).where(eq(orgMembers.userId, userId));
          await withdrawInvites(tx, sql`${userId}::uuid`);
          const [coach] = await tx.update(coachProfiles).set({ active: false }).where(and(eq(coachProfiles.userId, userId), eq(coachProfiles.active, true))).returning();
          if (coach) await emit(tx, ctx.orgId, 'coach.updated', { userId, active: false });
          await tx.update(people).set({ leadOwnerUserId: null }).where(eq(people.leadOwnerUserId, userId));
          await tx.update(leadSettings).set({ notifyUserIds: sql`array_remove(${leadSettings.notifyUserIds}, ${userId}::uuid)` });
          await emit(tx, ctx.orgId, 'member.removed', { userId });
        });
        return reply.code(204).send(null);
      },
    );

    // Payment providers ----------------------------------------------------

    app.get(
      '/orgs/:orgId/payment-providers',
      {
        schema: {
          tags: ['payments'],
          summary: 'Payment providers installed on this server and what each supports',
          params: OrgParams,
          response: { 200: z.array(api.PaymentProviderInfo), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payments.configure');
        return Promise.all(
          payments.list().map(async (p) => ({
            id: p.id,
            displayName: p.displayName,
            credentialFields: [...(p.credentialFields ?? [])],
            connected: !p.credentialFields?.length || (await credentials.has(ctx.orgId, p.id)),
            connectable: !p.credentialFields?.length || credentials.available,
            webhookUrl: p.credentialFields?.length ? webhookUrl(config, p.id, ctx.orgId) : null,
            capabilities: await p.capabilities({ orgId: ctx.orgId, account: {} }),
          })),
        );
      },
    );
  };
