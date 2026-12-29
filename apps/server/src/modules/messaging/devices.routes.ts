import { api } from '@openjim/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { badRequest, unauthorized } from '../../lib/errors.js';

const OrgParams = z.object({ orgId: z.uuid() });
const memberErrors = { 404: api.ErrorResponse };
const staffErrors = { 403: api.ErrorResponse, 404: api.ErrorResponse };

/** The phone someone is signed in on, and which notifications they want there. */
export const deviceRoutes =
  ({ db, auth, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { push } = messenger;

    app.get(
      '/me/device',
      { schema: { tags: ['auth'], summary: 'Whether this session’s phone gets notifications', response: { 200: api.MyDevice } } },
      async (req) => push.device((await auth.authenticate(req)).sessionId),
    );

    app.put(
      '/me/device',
      {
        config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: auth.callerKey } },
        schema: {
          tags: ['auth'],
          summary: 'Send notifications to the phone this session is signed in on',
          description:
            'Call it at every start of the app: tokens change. The phone belongs to this session from then on, and to nobody who was signed in on it before. ' +
            'Signing out ends it.',
          body: api.RegisterDeviceBody,
          response: { 200: api.MyDevice, 400: api.ErrorResponse, 401: api.ErrorResponse },
        },
      },
      async (req) => {
        const ctx = await auth.authenticate(req);
        const service = push.provider();
        if (!service || service.id !== req.body.service) throw badRequest('This server does not send notifications through that service');
        if (!service.isToken(req.body.token)) throw badRequest('This is not a token of that service');
        if (!(await push.registerDevice({ id: ctx.sessionId, userId: ctx.user.id }, req.body))) throw unauthorized();
        return push.device(ctx.sessionId);
      },
    );

    app.delete(
      '/me/device',
      { schema: { tags: ['auth'], summary: 'Stop notifications on the phone this session is signed in on', response: { 204: z.null() } } },
      async (req, reply) => {
        await push.removeDevice((await auth.authenticate(req)).sessionId);
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/my/orgs/:orgId/push-preferences',
      { schema: { tags: ['my'], summary: 'Which notifications I want from this gym', params: OrgParams, response: { 200: api.MemberPushPreferences, ...memberErrors } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => push.preferences(tx, ctx.orgId, ctx.user.id, 'member'));
      },
    );

    app.patch(
      '/my/orgs/:orgId/push-preferences',
      {
        schema: {
          tags: ['my'],
          summary: 'Choose which notifications I want from this gym',
          description: 'They are the account’s own, and also hold for what it gets about its children.',
          params: OrgParams,
          body: api.MemberPushPreferences.partial(),
          response: { 200: api.MemberPushPreferences, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          await push.setPreferences(tx, ctx.orgId, ctx.user.id, req.body);
          return push.preferences(tx, ctx.orgId, ctx.user.id, 'member');
        });
      },
    );

    app.get(
      '/orgs/:orgId/push-preferences',
      { schema: { tags: ['messaging'], summary: 'Which notifications I want as one of the staff', params: OrgParams, response: { 200: api.StaffPushPreferences, ...staffErrors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => push.preferences(tx, ctx.orgId, ctx.user.id, 'staff'));
      },
    );

    app.patch(
      '/orgs/:orgId/push-preferences',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Choose which notifications I want as one of the staff',
          params: OrgParams,
          body: api.StaffPushPreferences.partial(),
          response: { 200: api.StaffPushPreferences, ...staffErrors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          await push.setPreferences(tx, ctx.orgId, ctx.user.id, req.body);
          return push.preferences(tx, ctx.orgId, ctx.user.id, 'staff');
        });
      },
    );
  };
