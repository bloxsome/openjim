import { api } from '@openjim/contracts';
import { WebhookVerificationError, type DeliveryEvent, type SmsEvent } from '@openjim/provider-kit';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { badRequest, notFound } from '../../lib/errors.js';
import type { Channel } from './messenger.js';
import { providerOn } from './sender.js';

export const providerWebhookRoutes =
  ({ config, messaging, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await app.register(async (scope) => {
      const hooks = scope.withTypeProvider<ZodTypeProvider>();
      // Signatures cover the exact bytes, so the body must arrive unparsed.
      hooks.removeAllContentTypeParsers();
      hooks.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

      interface Incoming {
        raw: { url?: string };
        headers: Record<string, string | string[] | undefined>;
        body: unknown;
      }
      const receive = async (channel: Channel, id: string, orgId: string | null, req: Incoming): Promise<void> => {
        const adapter = providerOn(messaging, channel, id);
        if (!adapter) throw notFound('Unknown messaging provider');
        let events: Array<DeliveryEvent | SmsEvent>;
        try {
          events = await adapter.parseWebhook({
            orgId,
            url: `${config.publicApiUrl}${req.raw.url ?? ''}`,
            headers: req.headers,
            rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          });
        } catch (err) {
          if (err instanceof WebhookVerificationError) throw badRequest('Webhook signature verification failed');
          throw err;
        }
        for (const event of events) await messenger.handleEvent(channel, adapter.id, event, orgId);
      };

      const params = z.object({ channel: api.MessageChannel, provider: z.string().min(1).max(40) });
      // Empty on purpose: Twilio treats a body as a reply to send to the person.
      const response = { 204: z.null(), 400: api.ErrorResponse, 404: api.ErrorResponse };
      const description = "Authenticated by the provider's signature, not a session. Safe to deliver more than once.";
      hooks.post(
        '/webhooks/:channel/:provider',
        { schema: { tags: ['messaging'], summary: "Delivery reports for the server's shared sender", description, params, response } },
        async (req, reply) => {
          await receive(req.params.channel, req.params.provider, null, req);
          return reply.code(204).send(null);
        },
      );
      hooks.post(
        '/webhooks/:channel/:provider/:orgId',
        {
          schema: { tags: ['messaging'], summary: "Delivery reports from one gym's own account", description, params: params.extend({ orgId: z.uuid() }), response },
        },
        async (req, reply) => {
          await receive(req.params.channel, req.params.provider, req.params.orgId, req);
          return reply.code(204).send(null);
        },
      );
    });
  };
