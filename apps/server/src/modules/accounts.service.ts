import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { Auth } from '../auth.js';
import type { Config } from '../config.js';
import type { Database, Db, Tx } from '../db/client.js';
import { messages, orgMembers, roles, sessions, users, userTokens } from '../db/schema.js';
import { hashPassword, hashToken, newSessionToken } from '../lib/crypto.js';
import { notFound } from '../lib/errors.js';
import { toMembership } from './mappers.js';
import type { Messenger } from './messaging/messenger.js';

/** Password resets, email confirmation, and what every way of signing in returns. */

export interface AccountDeps {
  db: Database;
  config: Config;
  messenger: Messenger;
}

export type UserRow = typeof users.$inferSelect;
type Log = { info(obj: object, msg: string): void };

export const PASSWORD_MIN = 10;
const RESET_TTL_MS = 3_600_000;
const VERIFY_TTL_MS = 7 * 86_400_000;

const deadResetLink = () => notFound('This link has expired or was already used. Ask for a new one.');
const deadVerifyLink = () => notFound('This link has expired or was replaced by a newer one. Sign in to ask for a new one.');

/** Start a session and describe the account, as every sign-in endpoint does. */
export async function signIn(auth: Auth, user: Pick<UserRow, 'id' | 'email' | 'name'>, reply: FastifyReply) {
  const token = await auth.createSession(user.id, reply);
  return {
    token,
    user: { id: user.id, email: user.email, name: user.name },
    memberships: (await auth.membershipsOf(user.id)).map(toMembership),
    memberOf: await auth.memberOf(user.id),
  };
}

/** Every organization the account reaches, as staff or as a member. */
export async function orgsOf(tx: Tx | Db, userId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ org_id: string }>(
    sql`select org_id from org_members where user_id = ${userId} union select org_id from people where user_id = ${userId}`,
  );
  return rows.map((r) => r.org_id);
}

/** How often one address may call a route that takes a password or a token. */
export const authLimit = (config: Config) => ({ rateLimit: { max: config.authRateLimitPerMinute, timeWindow: '1 minute' } });

/** Whether the account is an owner of any gym. */
async function isOwner(tx: Tx, userId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: roles.id })
    .from(orgMembers)
    .innerJoin(roles, eq(roles.id, orgMembers.roleId))
    .where(and(eq(orgMembers.userId, userId), eq(roles.isOwner, true)))
    .limit(1);
  return row !== undefined;
}

export const hasSystemSender = (config: Config) => Boolean(config.systemSender.emailProvider && config.systemSender.emailFrom);

/** Make a link's secret, replacing any earlier one for the same purpose. */
async function issueToken(tx: Tx, userId: string, purpose: 'reset' | 'verify', ttlMs: number, viaOrgId: string | null = null) {
  const { token, tokenHash } = newSessionToken();
  const values = { tokenHash, viaOrgId, createdAt: new Date(), expiresAt: new Date(Date.now() + ttlMs), usedAt: null };
  await tx
    .insert(userTokens)
    .values({ userId, purpose, ...values })
    .onConflictDoUpdate({ target: [userTokens.userId, userTokens.purpose], set: values });
  return { token, tokenHash };
}

const issueReset = async (tx: Tx, config: Config, userId: string, viaOrgId: string | null = null) => {
  const { token, tokenHash } = await issueToken(tx, userId, 'reset', RESET_TTL_MS, viaOrgId);
  return { url: `${config.publicWebUrl}/reset-password?token=${token}`, tokenHash };
};

const account = (user: UserRow) => ({ userId: user.id, to: { address: user.email, name: user.name } });

/**
 * Queue "confirm your email address". Only the installation's own sender can
 * carry it: through a gym's provider the gym could open the link itself, and
 * it would prove nothing.
 */
export async function queueVerification({ config, messenger }: AccountDeps, tx: Tx, user: UserRow): Promise<void> {
  if (user.emailVerifiedAt || !hasSystemSender(config)) return;
  const { token, tokenHash } = await issueToken(tx, user.id, 'verify', VERIFY_TTL_MS);
  await messenger.enqueueAccount(tx, {
    key: 'account.verify_email',
    ...account(user),
    data: { link: { url: `${config.publicWebUrl}/verify-email?token=${token}` } },
    idempotencyKey: `account.verify_email:${tokenHash}`,
  });
}

/** Opening the link twice is harmless, so the second time succeeds too. */
export async function verifyEmail({ db }: AccountDeps, token: string): Promise<void> {
  await db.system.transaction(async (tx) => {
    const [row] = await tx
      .update(userTokens)
      .set({ usedAt: sql`coalesce(${userTokens.usedAt}, now())` })
      .where(and(eq(userTokens.tokenHash, hashToken(token)), eq(userTokens.purpose, 'verify'), gt(userTokens.expiresAt, new Date())))
      .returning();
    if (!row) throw deadVerifyLink();
    await tx.update(users).set({ emailVerifiedAt: new Date() }).where(and(eq(users.id, row.userId), isNull(users.emailVerifiedAt)));
  });
}

/**
 * Queue a reset link for an account, if there is one and there is a safe way
 * to send it. A gym controls its own provider and can read what goes through
 * it, so a gym's provider only carries the link of an account that reaches
 * nothing but that gym, and never an owner's: an owner's link opens the whole
 * gym, and others than owners may have access to the provider's account.
 */
const RESETS_PER_HOUR = 5;

export async function requestPasswordReset({ db, config, messenger }: AccountDeps, email: string, log: Log): Promise<void> {
  await db.system.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(sql`lower(${users.email}) = lower(${email})`);
    if (!user) return;
    // Anyone can ask for this, so it must not be a way to fill someone's inbox.
    const recent = and(eq(messages.userId, user.id), eq(messages.templateKey, 'account.password_reset'), gt(messages.createdAt, new Date(Date.now() - 3_600_000)));
    if ((await tx.$count(messages, recent)) >= RESETS_PER_HOUR) {
      log.info({ userId: user.id }, 'password reset not sent: too many in the last hour');
      return;
    }

    let viaOrgId: string | null = null;
    if (!hasSystemSender(config)) {
      const [only, ...others] = await orgsOf(tx, user.id);
      const sender = only && !others.length && !(await isOwner(tx, user.id)) ? messenger.senderFor('email', await messenger.orgContext(tx, only)) : undefined;
      if (!sender?.account.orgId) {
        log.info({ userId: user.id }, 'password reset not sent: this server has no email sender of its own, and no gym’s sender may carry it. The reset-link command makes a link to pass on');
        return;
      }
      viaOrgId = sender.account.orgId;
    }

    const { url, tokenHash } = await issueReset(tx, config, user.id, viaOrgId);
    await messenger.enqueueAccount(tx, {
      key: 'account.password_reset',
      ...account(user),
      data: { link: { url, expires: '1 hour' } },
      idempotencyKey: `account.password_reset:${tokenHash}`,
      ...(viaOrgId ? { viaOrgId } : {}),
    });
  });
}

/** A reset link for whoever runs the server to pass on, when email cannot carry it. Undefined when no account has this address. */
export async function passwordResetLink({ db, config }: Pick<AccountDeps, 'db' | 'config'>, email: string): Promise<string | undefined> {
  return db.system.transaction(async (tx) => {
    const [user] = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = lower(${email})`);
    return user && (await issueReset(tx, config, user.id)).url;
  });
}

/** Set a new password with a link's token, which signs the account out everywhere. */
export async function resetPassword({ db }: AccountDeps, token: string, password: string): Promise<UserRow> {
  const live = and(
    eq(userTokens.tokenHash, hashToken(token)),
    eq(userTokens.purpose, 'reset'),
    isNull(userTokens.usedAt),
    gt(userTokens.expiresAt, new Date()),
  );
  // Looked up first so that a made-up token does not cost a password hash.
  const [known] = await db.system.select({ userId: userTokens.userId }).from(userTokens).where(live);
  if (!known) throw deadResetLink();
  const passwordHash = await hashPassword(password);

  return db.system.transaction(async (tx) => {
    const [row] = await tx.update(userTokens).set({ usedAt: new Date() }).where(live).returning();
    if (!row) throw deadResetLink();
    // The gym that carried this link may have read it; the account may have joined another gym or become an owner since.
    if (row.viaOrgId && ((await orgsOf(tx, row.userId)).some((id) => id !== row.viaOrgId) || (await isOwner(tx, row.userId)))) throw deadResetLink();
    const [user] = await tx
      .update(users)
      .set({ passwordHash, ...(row.viaOrgId ? {} : { emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` }) })
      .where(eq(users.id, row.userId))
      .returning();
    await tx.delete(sessions).where(eq(sessions.userId, row.userId));
    return user!;
  });
}
