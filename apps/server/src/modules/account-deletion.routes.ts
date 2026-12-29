import { api } from '@openjim/contracts';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { SESSION_COOKIE } from '../auth.js';
import { users } from '../db/schema.js';
import { verifyPassword } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';
import { deleteAccount, previewDeletion } from './account-deletion.service.js';
import { authLimit } from './accounts.service.js';

export const accountDeletionRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, auth, config, limitGuesses } = deps;

    app.get(
      '/me/deletion',
      {
        schema: {
          tags: ['auth'],
          summary: 'What deleting my account would do',
          description: 'Gym by gym: what ends, what the gym keeps, and what has to be settled first. Changes nothing.',
          response: { 200: api.AccountDeletion },
        },
      },
      async (req) => previewDeletion(deps, (await auth.authenticate(req)).user.id, new Date()),
    );

    app.post(
      '/me/deletion',
      {
        config: authLimit(config),
        schema: {
          tags: ['auth'],
          summary: 'Delete my account',
          description:
            'Cannot be undone. Ends memberships at once and without a refund, cancels bookings, removes saved payment methods and signs out everywhere. ' +
            'Gyms keep invoices, payments and visits without the name, and signed documents as they were signed. ' +
            'Refused with `deletion_blocked` while something has to be settled first. After any other failure the account still works, and the same request goes on where it stopped.',
          body: api.DeleteAccountBody,
          response: { 204: z.null(), 403: api.ErrorResponse, 409: api.ErrorResponse, 502: api.ErrorResponse },
        },
      },
      async (req, reply) => {
        const { user } = await auth.authenticate(req);
        await limitGuesses(req, user.email);
        const [row] = await db.system.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, user.id));
        // Not a 401, which tells an app that the session is over.
        if (!(await verifyPassword(req.body.password, row?.passwordHash ?? null))) throw new HttpError(403, 'wrong_password', 'This is not your password');
        await deleteAccount(deps, user.id, new Date());
        reply.clearCookie(SESSION_COOKIE, { path: '/' });
        return reply.code(204).send(null);
      },
    );
  };
