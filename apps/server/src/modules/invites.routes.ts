import { api } from '@openjim/contracts';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { OrgContext } from '../auth.js';
import type { Db, Tx } from '../db/client.js';
import { orgMembers, orgs, roles, staffInvites, users } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { hashPassword, hashToken, newSessionToken, verifyPassword } from '../lib/crypto.js';
import { badRequest, conflict, notFound, unauthorized } from '../lib/errors.js';
import { isUniqueViolation } from '../lib/pg.js';
import { orgsOf, PASSWORD_MIN, queueVerification, signIn, type UserRow } from './accounts.service.js';
import type { MessageRow } from './messaging/messenger.js';
import { loadAssignableRole } from './org.routes.js';

/**
 * Staff join by invite: nobody gets access until the invited person accepts
 * and proves they hold the account behind the address. The link alone is not
 * that proof, because whoever sent the invite has seen it too.
 */

const OrgParams = z.object({ orgId: z.uuid() });
const InviteParams = OrgParams.extend({ inviteId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };
const INVITE_TTL_DAYS = 14;

type InviteRow = typeof staffInvites.$inferSelect;

const toInvite = (i: InviteRow) => ({
  id: i.id,
  email: i.email,
  name: i.name,
  roleId: i.roleId,
  createdAt: i.createdAt.toISOString(),
  expiresAt: i.expiresAt.toISOString(),
});

/** Whether an invite's email is on its way, for the person who sent it. */
export const inviteEmail = (message: MessageRow | undefined) =>
  message?.status === 'queued' ? { sent: true, detail: null } : { sent: false, detail: message?.detail ?? 'This message is switched off' };

const deadInvite = () => notFound('This invite has expired or was already used. Ask the gym to send a new one.');

/**
 * The account behind an invited address, and what accepting takes:
 *   new       there is none: accepting creates it with the given password
 *   password  it has one: only that password will do
 *   unset     nobody has ever signed in to it and no other gym uses it: the given password becomes its password
 *   elsewhere it has no password but another gym has given it access. Setting one here would let the
 *             inviting gym, which knows the link, into that other gym; its holder must reset by email first.
 */
type Account = { kind: 'new'; user?: undefined } | { kind: 'password' | 'unset' | 'elsewhere'; user: UserRow };

async function accountBehind(tx: Tx | Db, invite: { email: string; orgId: string }, lock = false): Promise<Account> {
  const query = tx.select().from(users).where(sql`lower(${users.email}) = ${invite.email}`);
  const [user] = await (lock ? query.for('update') : query);
  if (!user) return { kind: 'new' };
  if (user.passwordHash) return { kind: 'password', user };
  const elsewhere = (await orgsOf(tx, user.id)).some((id) => id !== invite.orgId);
  return { kind: elsewhere ? 'elsewhere' : 'unset', user };
}

const isLive = (token: string) =>
  and(eq(staffInvites.tokenHash, hashToken(token)), isNull(staffInvites.acceptedAt), gt(staffInvites.expiresAt, new Date()));

export const inviteRoutes =
  ({ db, auth, config, messenger, limitGuesses }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const authLimit = { rateLimit: { max: config.authRateLimitPerMinute, timeWindow: '1 minute' } };

    // Staff -----------------------------------------------------------------

    async function assertNotStaff(tx: Tx, email: string): Promise<void> {
      const [member] = await tx
        .select({ id: users.id })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(sql`lower(${users.email}) = ${email}`);
      if (member) throw conflict('This person is already on the staff. If they cannot sign in, they can use "Forgot password" on the sign-in page.');
    }

    const newLink = () => {
      const { token, tokenHash } = newSessionToken();
      return { url: `${config.publicWebUrl}/invite?token=${token}`, tokenHash, expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000) };
    };

    async function send(tx: Tx, ctx: OrgContext, invite: InviteRow, role: { name: string; isOwner: boolean }, url: string) {
      // As for an owner's password reset: others than owners may have access to the gym's email account.
      if (role.isOwner && messenger.senderFor('email', await messenger.orgContext(tx, ctx.orgId))?.account.orgId) {
        const detail = 'An invite to become an owner is not sent through the gym’s own email account';
        return { invite: toInvite(invite), url, emailed: { sent: false, detail } };
      }
      const message = await messenger.enqueue(tx, ctx.orgId, {
        template: { key: 'staff.invite' },
        to: { address: invite.email, name: invite.name },
        data: { link: { url, expires: `${INVITE_TTL_DAYS} days` }, invite: { role: role.name, by: ctx.user.name } },
        key: `staff.invite:${invite.tokenHash}`,
        sentByUserId: ctx.user.id,
      });
      return { invite: toInvite(invite), url, emailed: inviteEmail(message) };
    }

    app.get(
      '/orgs/:orgId/invites',
      {
        schema: {
          tags: ['members'],
          summary: 'Staff invites nobody has accepted yet',
          description: 'Includes expired ones, which can be sent again.',
          params: OrgParams,
          response: { 200: z.array(api.StaffInvite), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'member.manage');
        const rows = await db.withOrg(ctx.orgId, (tx) =>
          tx.select().from(staffInvites).where(isNull(staffInvites.acceptedAt)).orderBy(asc(staffInvites.createdAt), asc(staffInvites.id)),
        );
        return rows.map(toInvite);
      },
    );

    app.post(
      '/orgs/:orgId/invites',
      {
        schema: {
          tags: ['members'],
          summary: 'Invite someone to the staff',
          description: 'They get access when they accept. Inviting the same address again replaces the earlier invite.',
          params: OrgParams,
          body: api.CreateStaffInviteBody,
          response: { 201: api.StaffInviteIssued, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'member.manage');
        const role = await loadAssignableRole(db, ctx, req.body.roleId);
        const email = req.body.email.toLowerCase();
        const { url, ...link } = newLink();
        const issued = await db.withOrg(ctx.orgId, async (tx) => {
          await assertNotStaff(tx, email);
          const values = { name: req.body.name, roleId: role.id, invitedBy: ctx.user.id, createdAt: new Date(), ...link };
          const [invite] = await tx
            .insert(staffInvites)
            .values({ orgId: ctx.orgId, email, ...values })
            .onConflictDoUpdate({ target: [staffInvites.orgId, staffInvites.email], targetWhere: isNull(staffInvites.acceptedAt), set: values })
            .returning();
          return send(tx, ctx, invite!, role, url);
        });
        return reply.code(201).send(issued);
      },
    );

    app.post(
      '/orgs/:orgId/invites/:inviteId/resend',
      {
        schema: {
          tags: ['members'],
          summary: 'Send a staff invite again with a new link',
          description: 'The earlier link stops working.',
          params: InviteParams,
          response: { 200: api.StaffInviteIssued, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'member.manage');
        const open = and(eq(staffInvites.id, req.params.inviteId), isNull(staffInvites.acceptedAt));
        const [current] = await db.withOrg(ctx.orgId, (tx) => tx.select().from(staffInvites).where(open));
        if (!current) throw notFound('Invite not found');
        const role = await loadAssignableRole(db, ctx, current.roleId);
        const { url, ...link } = newLink();
        return db.withOrg(ctx.orgId, async (tx) => {
          await assertNotStaff(tx, current.email);
          // Still for the role that was just checked: someone may have replaced the invite meanwhile.
          const [invite] = await tx.update(staffInvites).set({ ...link, invitedBy: ctx.user.id }).where(and(open, eq(staffInvites.roleId, role.id))).returning();
          if (!invite) throw conflict('This invite was just changed or accepted. Reload and try again.');
          return send(tx, ctx, invite, role, url);
        });
      },
    );

    app.delete(
      '/orgs/:orgId/invites/:inviteId',
      { schema: { tags: ['members'], summary: 'Withdraw a staff invite', params: InviteParams, response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'member.manage');
        const gone = await db.withOrg(ctx.orgId, (tx) =>
          tx
            .delete(staffInvites)
            .where(and(eq(staffInvites.id, req.params.inviteId), isNull(staffInvites.acceptedAt)))
            .returning({ id: staffInvites.id }),
        );
        if (!gone.length) throw notFound('Invite not found');
        return reply.code(204).send(null);
      },
    );

    // Public ----------------------------------------------------------------
    // Tokens travel in the body, which access logs do not record.

    app.post(
      '/public/invites/lookup',
      {
        config: authLimit,
        schema: {
          tags: ['public'],
          summary: 'What a staff invite is for',
          body: api.TokenBody,
          response: { 200: api.StaffInviteLookup, 404: api.ErrorResponse },
        },
      },
      async (req) => {
        const [found] = await db.system
          .select({ invite: staffInvites, orgName: orgs.name, roleName: roles.name })
          .from(staffInvites)
          .innerJoin(orgs, eq(orgs.id, staffInvites.orgId))
          .innerJoin(roles, eq(roles.id, staffInvites.roleId))
          .where(isLive(req.body.token));
        if (!found) throw deadInvite();
        const { invite, orgName, roleName } = found;
        const { kind } = await accountBehind(db.system, invite);
        return { orgName, roleName, email: invite.email, name: invite.name, hasAccount: kind === 'password' || kind === 'elsewhere' };
      },
    );

    app.post(
      '/public/invites/accept',
      {
        config: authLimit,
        schema: {
          tags: ['public'],
          summary: 'Accept a staff invite',
          description: 'With the password of the account that has the invited address, or with a new one when there is no account yet.',
          body: api.AcceptStaffInviteBody,
          response: { 200: api.SessionResponse, 400: api.ErrorResponse, 401: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse },
        },
      },
      async (req, reply) => {
        const { token, password, name } = req.body;
        const [invited] = await db.system.select().from(staffInvites).where(isLive(token));
        if (!invited) throw deadInvite();

        await limitGuesses(req, invited.email);
        // Password hashing is slow, so it happens before anything is locked.
        const before = await accountBehind(db.system, invited);
        if (before.kind === 'elsewhere') {
          throw conflict('This email has an account without a password yet. Choose one with "Forgot password" on the sign-in page, then open this invite again.');
        }
        let passwordHash: string | undefined;
        if (before.kind === 'password') {
          if (!(await verifyPassword(password, before.user.passwordHash))) throw unauthorized('Incorrect password for this account');
        } else {
          if (password.length < PASSWORD_MIN) throw badRequest(`Choose a password of at least ${PASSWORD_MIN} characters`);
          passwordHash = await hashPassword(password);
        }

        const changed = () => conflict('This account changed a moment ago. Try again.');
        let user: UserRow;
        try {
          user = await db.system.transaction(async (tx) => {
            // The role before the invite: deleting a role locks in that order too.
            await tx.select({ id: roles.id }).from(roles).where(eq(roles.id, invited.roleId)).for('key share');
            const [invite] = await tx.select().from(staffInvites).where(isLive(token)).for('update');
            if (!invite) throw deadInvite();

            const now = await accountBehind(tx, invite, true);
            if (now.kind !== before.kind || now.user?.passwordHash !== before.user?.passwordHash) throw changed();
            let user = now.user;
            if (now.kind === 'new') {
              [user] = await tx.insert(users).values({ email: invite.email, name: name ?? invite.name, passwordHash }).returning();
              await queueVerification({ db, config, messenger }, tx, user!);
            } else if (now.kind === 'unset') {
              [user] = await tx
                .update(users)
                .set({ passwordHash, ...(name ? { name } : {}) })
                .where(eq(users.id, now.user.id))
                .returning();
            }

            await tx.update(staffInvites).set({ acceptedAt: new Date() }).where(eq(staffInvites.id, invite.id));
            // Someone already on the staff keeps the role they have; the invite is simply used up.
            const [added] = await tx
              .insert(orgMembers)
              .values({ orgId: invite.orgId, userId: user!.id, roleId: invite.roleId })
              .onConflictDoNothing()
              .returning();
            if (added) await emit(tx, invite.orgId, 'member.added', { userId: added.userId, roleId: added.roleId });
            return user!;
          });
        } catch (err) {
          // Someone signed up with this address between the check and the insert.
          if (isUniqueViolation(err)) throw changed();
          throw err;
        }
        return signIn(auth, user, reply);
      },
    );
  };
