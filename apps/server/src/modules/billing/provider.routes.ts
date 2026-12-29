import { api } from '@openjim/contracts';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { orgs } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { toOrg } from '../mappers.js';
import { assertCharges, findProvider, webhookUrl } from './provider.js';

const OrgParams = z.object({ orgId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };

export const providerRoutes =
  ({ db, auth, payments: registry, credentials, config }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.put(
      '/orgs/:orgId/payment-provider',
      {
        schema: {
          tags: ['payments'],
          summary: 'Choose the payment provider this organization charges through',
          description: 'The provider must be installed on this server. Null goes back to manual payments only.',
          params: OrgParams,
          body: api.SetPaymentProviderBody,
          response: { 200: api.Org, 400: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payments.configure');
        const { provider } = req.body;
        const adapter = provider === null ? undefined : findProvider(registry, provider);
        if (provider !== null && !adapter) throw badRequest(`Payment provider "${provider}" is not installed on this server`);

        if (adapter) {
          const [org] = await db.withOrg(ctx.orgId, (tx) => tx.select({ currency: orgs.defaultCurrency, provider: orgs.paymentProvider }).from(orgs));
          await credentials.connect(ctx.orgId, adapter, req.body.credentials, org);
          // Asked once connected: some accounts take only the currency of the place they are for. A gym that charges through this
          // provider already may enter new keys, whatever its currency.
          if (org!.provider !== adapter.id) await assertCharges(adapter, ctx.orgId, org!.currency);
        }
        const org = await db.withOrg(ctx.orgId, async (tx) => {
          const [updated] = await tx.update(orgs).set({ paymentProvider: provider }).where(eq(orgs.id, ctx.orgId)).returning();
          if (!updated) throw notFound();
          await emit(tx, ctx.orgId, 'org.updated', { orgId: updated.id, name: updated.name });
          return updated;
        });
        return toOrg(org);
      },
    );

    app.get(
      '/orgs/:orgId/payment-provider',
      {
        schema: {
          tags: ['payments'],
          summary: 'The payment provider in use and how to finish connecting it',
          params: OrgParams,
          response: { 200: api.PaymentProviderStatus, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payments.configure');
        const [org] = await db.withOrg(ctx.orgId, (tx) => tx.select({ provider: orgs.paymentProvider }).from(orgs));
        const adapter = org?.provider ? findProvider(registry, org.provider) : undefined;
        if (!adapter) return { provider: null, connected: false, webhookUrl: null };
        return {
          provider: adapter.id,
          connected: !adapter.credentialFields?.length || (await credentials.has(ctx.orgId, adapter.id)),
          webhookUrl: webhookUrl(config, adapter.id, ctx.orgId),
        };
      },
    );
  };
