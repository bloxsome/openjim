import { setTimeout as sleep } from 'node:timers/promises';
import { api, DEFAULT_ROLES } from '@openjim/contracts';
import { eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Db, Tx } from '../db/client.js';
import { orgMembers, orgs, roles, users } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { conflict, forbidden, unauthorized } from '../lib/errors.js';
import { isUniqueViolation } from '../lib/pg.js';
import { newSlug } from '../lib/slug.js';
import { hasSystemSender, queueVerification, requestPasswordReset, resetPassword, signIn, verifyEmail } from './accounts.service.js';
import { toMembership } from './mappers.js';

/** Longer than the work behind a reset request takes, so its duration does not tell whether the account exists. */
const FORGOT_PASSWORD_MS = 250;

export const authRoutes =
  ({ db, auth, config, messenger, limitGuesses }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const accounts = { db, config, messenger };
    const authLimit = { rateLimit: { max: config.authRateLimitPerMinute, timeWindow: '1 minute' } };

    const hasGym = async (tx: Tx | Db) => (await tx.select({ id: orgs.id }).from(orgs).limit(1)).length > 0;

    app.get(
      '/auth/registration',
      { schema: { tags: ['auth'], summary: 'Whether a new gym can be set up on this server', response: { 200: api.Registration } } },
      async () => ({ open: config.openRegistration || !(await hasGym(db.system)) }),
    );

    app.post(
      '/auth/register',
      {
        config: authLimit,
        schema: {
          tags: ['auth'],
          summary: 'Create an account and its first organization',
          description: 'Refused once there is a gym, unless the server is open for registration.',
          body: api.RegisterBody,
          response: { 201: api.SessionResponse, 403: api.ErrorResponse, 409: api.ErrorResponse },
        },
      },
      async (req, reply) => {
        const { email, password, name, orgName, defaultCurrency } = req.body;
        const closed = () => forbidden('This server is not open for new gyms');
        if (!config.openRegistration && (await hasGym(db.system))) throw closed();
        const passwordHash = await hashPassword(password);

        const user = await db.system.transaction(async (tx) => {
          if (!config.openRegistration) {
            // Of two that come first at the same time, only one may.
            await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('first-gym', 0))`);
            if (await hasGym(tx)) throw closed();
          }
          const [existing] = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = lower(${email})`);
          if (existing) throw conflict('An account with this email already exists');

          const [user] = await tx.insert(users).values({ email, name, passwordHash }).returning();
          const [org] = await tx.insert(orgs).values({ name: orgName, slug: newSlug(orgName), defaultCurrency }).returning();
          const createdRoles = await tx
            .insert(roles)
            .values(DEFAULT_ROLES.map((r) => ({ orgId: org!.id, name: r.name, isOwner: r.isOwner, permissions: [...r.permissions] })))
            .returning();
          const owner = createdRoles.find((r) => r.isOwner)!;
          await tx.insert(orgMembers).values({ orgId: org!.id, userId: user!.id, roleId: owner.id });
          await tx.execute(sql`select seed_training(${org!.id})`);
          await emit(tx, org!.id, 'org.created', { orgId: org!.id, name: org!.name, ownerUserId: user!.id });
          await queueVerification(accounts, tx, user!);
          return user!;
        }).catch((err: unknown) => {
          // Two sign-ups for the same email at once: the check above let both through.
          if (isUniqueViolation(err)) throw conflict('An account with this email already exists');
          throw err;
        });

        return reply.code(201).send(await signIn(auth, user, reply));
      },
    );

    app.post(
      '/auth/login',
      {
        config: authLimit,
        schema: {
          tags: ['auth'],
          summary: 'Sign in with email and password',
          body: api.LoginBody,
          response: { 200: api.SessionResponse, 401: api.ErrorResponse },
        },
      },
      async (req, reply) => {
        const { email, password } = req.body;
        await limitGuesses(req, email);
        const [user] = await db.system.select().from(users).where(sql`lower(${users.email}) = lower(${email})`);
        // Always run the hash comparison so a missing account takes as long as a wrong password.
        const ok = await verifyPassword(password, user?.passwordHash ?? null);
        if (!user || !ok) throw unauthorized('Incorrect email or password');

        return signIn(auth, user, reply);
      },
    );

    app.post(
      '/auth/logout',
      { schema: { tags: ['auth'], summary: 'End the current session', response: { 204: z.null() } } },
      async (req, reply) => {
        const ctx = await auth.authenticate(req);
        await auth.destroySession(ctx.sessionId, reply);
        return reply.code(204).send(null);
      },
    );

    // Links by email --------------------------------------------------------

    app.post(
      '/auth/forgot-password',
      {
        config: authLimit,
        schema: {
          tags: ['auth'],
          summary: 'Email a link to choose a new password',
          description: 'Answers the same way whether or not the account exists.',
          body: api.ForgotPasswordBody,
          response: { 204: z.null() },
        },
      },
      async (req, reply) => {
        const work = requestPasswordReset(accounts, req.body.email, req.log).catch((err: unknown) =>
          // An error only existing accounts can cause would give them away.
          req.log.error({ err }, 'could not queue a password reset'),
        );
        await Promise.all([work, sleep(FORGOT_PASSWORD_MS)]);
        return reply.code(204).send(null);
      },
    );

    app.post(
      '/auth/reset-password',
      {
        config: authLimit,
        schema: {
          tags: ['auth'],
          summary: 'Choose a new password with an emailed link',
          description: 'Works once, signs the account out everywhere else and signs it in here.',
          body: api.ResetPasswordBody,
          response: { 200: api.SessionResponse, 404: api.ErrorResponse },
        },
      },
      async (req, reply) => signIn(auth, await resetPassword(accounts, req.body.token, req.body.password), reply),
    );

    app.post(
      '/auth/verify-email',
      {
        config: authLimit,
        schema: { tags: ['auth'], summary: 'Confirm an email address with an emailed link', body: api.TokenBody, response: { 204: z.null(), 404: api.ErrorResponse } },
      },
      async (req, reply) => {
        await verifyEmail(accounts, req.body.token);
        return reply.code(204).send(null);
      },
    );

    app.post(
      '/auth/resend-verification',
      { config: authLimit, schema: { tags: ['auth'], summary: 'Email me a new link to confirm my address', response: { 204: z.null() } } },
      async (req, reply) => {
        const ctx = await auth.authenticate(req);
        await db.system.transaction(async (tx) => {
          const [user] = await tx.select().from(users).where(eq(users.id, ctx.user.id));
          await queueVerification(accounts, tx, user!);
        });
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/me',
      { schema: { tags: ['auth'], summary: 'The signed-in user and their organizations', response: { 200: api.MeResponse } } },
      async (req) => {
        const ctx = await auth.authenticate(req);
        const memberships = (await auth.membershipsOf(ctx.user.id)).map(toMembership);
        const [user] = await db.system.select({ emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, ctx.user.id));
        const emailVerified = user?.emailVerifiedAt ? true : hasSystemSender(config) ? false : null;
        return { user: ctx.user, emailVerified, memberships, memberOf: await auth.memberOf(ctx.user.id) };
      },
    );
  };
