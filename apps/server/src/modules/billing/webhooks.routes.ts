import { api } from '@openjim/contracts';
import { WebhookVerificationError, type CommerceEvent, type PaymentEvent, type PaymentProvider, type PaymentProviderRegistry, type RawWebhookRequest } from '@openjim/provider-kit';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { lookSoon } from '../commerce/connection.js';
import { findProvider, webhookUrl } from './provider.js';
import { handleProviderEvent } from './webhooks.js';

function senderOf(registry: PaymentProviderRegistry, id: string): PaymentProvider {
  const provider = findProvider(registry, id);
  if (!provider) throw notFound('Unknown payment provider');
  return provider;
}

export const webhookRoutes =
  ({ db, payments: registry, commerce, config }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments: registry };

    // Signatures are computed over the exact bytes the provider sent, so this
    // route must see the body unparsed. The parser lives in its own plugin
    // scope and every other route keeps normal JSON parsing.
    await app.register(async (scope) => {
      const hooks = scope.withTypeProvider<ZodTypeProvider>();
      hooks.removeAllContentTypeParsers();
      hooks.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

      hooks.post(
        '/webhooks/payments/:provider',
        {
          schema: {
            tags: ['payments'],
            summary: 'Receives events from a payment provider',
            description: "Authenticated by the provider's signature, not a session. Safe for the provider to deliver more than once.",
            params: z.object({ provider: z.string().min(1).max(40) }),
            response: { 200: z.object({ received: z.literal(true) }), 400: api.ErrorResponse, 404: api.ErrorResponse, 503: api.ErrorResponse },
          },
        },
        async (req) => {
          const provider = senderOf(registry, req.params.provider);
          let events: PaymentEvent[];
          try {
            events = await provider.parseWebhook({
              headers: req.headers,
              rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
            });
          } catch (err) {
            if (err instanceof WebhookVerificationError) throw badRequest('Webhook signature verification failed');
            throw err;
          }
          const now = new Date();
          for (const event of events) await handleProviderEvent(billing, provider.id, event, now);
          return { received: true as const };
        },
      );

      // Providers where each organization connects its own account sign with
      // that organization's secret, so the address says whose it is.
      hooks.post(
        '/webhooks/payments/:provider/:orgId',
        {
          schema: {
            tags: ['payments'],
            summary: "Receives events from one organization's account at a payment provider",
            description: "Authenticated by the provider's signature. Events can only affect the named organization's records.",
            params: z.object({ provider: z.string().min(1).max(40), orgId: z.uuid() }),
            response: { 200: z.object({ received: z.literal(true) }), 400: api.ErrorResponse, 404: api.ErrorResponse, 503: api.ErrorResponse },
          },
        },
        async (req) => {
          const provider = senderOf(registry, req.params.provider);
          const { orgId } = req.params;
          const request: RawWebhookRequest = {
            orgId,
            url: webhookUrl(config, provider.id, orgId),
            headers: req.headers,
            rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          };
          // An account that also runs the gym's register reports both to this one address.
          const register = commerce.find(provider.id);
          let events: PaymentEvent[];
          let changes: CommerceEvent[];
          try {
            events = await provider.parseWebhook(request);
            changes = (await register?.parseWebhook(request)) ?? [];
          } catch (err) {
            if (err instanceof WebhookVerificationError) throw badRequest('Webhook signature verification failed');
            throw err;
          }
          const now = new Date();
          for (const event of events) await handleProviderEvent(billing, provider.id, event, now, orgId);
          if (changes.length) {
            const about = (type: CommerceEvent['type']) => changes.some((c) => c.type === type);
            await db.withOrg(orgId, (tx) => lookSoon(tx, { catalogue: about('catalogue.changed'), stock: about('stock.changed') }));
          }
          return { received: true as const };
        },
      );
    });
  };
