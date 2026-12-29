import { api } from '@openjim/contracts';
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Config } from '../../config.js';
import type { Tx } from '../../db/client.js';
import { orgs, paymentMethods } from '../../db/schema.js';
import { badRequest } from '../../lib/errors.js';
import { attachMethod, beginMethodSetup, removeMethod, syncMethods, type PaymentMethodRow } from './payment-methods.js';
import { requirePerson } from './person.js';
import { findProvider } from './provider.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };
const memberErrors = { 404: api.ErrorResponse };

const toPaymentMethod = (m: PaymentMethodRow) => ({
  id: m.id,
  personId: m.personId,
  provider: m.provider,
  kind: m.kind,
  brand: m.brand,
  last4: m.last4,
  isDefault: m.isDefault,
});

const selectMethods = (tx: Tx, personId: string) =>
  tx.select().from(paymentMethods).where(eq(paymentMethods.personId, personId)).orderBy(asc(paymentMethods.createdAt));

/**
 * A hosted payment form redirects the person's browser to this address, so
 * it must be one of our own: a page of the web app or a link into a mobile
 * app we ship. Anything else could be used to send people to a look-alike site.
 */
function checkedReturnUrl(config: Pick<Config, 'webOrigins' | 'appReturnSchemes'>, returnUrl: string | undefined): string | undefined {
  if (returnUrl === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(returnUrl);
  } catch {
    throw badRequest('returnUrl is not a valid URL');
  }
  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  const ours = config.webOrigins.includes(url.origin) || config.appReturnSchemes.includes(scheme);
  if (!ours) throw badRequest('returnUrl must point back to this app');
  return returnUrl;
}

const staffRoutes =
  ({ db, auth, payments, config }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.post(
      '/orgs/:orgId/people/:personId/payment-methods/setup',
      {
        schema: {
          tags: ['payment methods'],
          summary: "Start saving a payment method in the provider's hosted fields",
          description: 'Card details go from the client straight to the provider. Afterwards, attach what the form returns.',
          params: PersonParams,
          body: api.MethodSetupBody,
          response: { 200: api.MethodSetupResponse, 409: api.ErrorResponse, 502: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return beginMethodSetup(billing, ctx.orgId, req.params.personId, req.body.kind, checkedReturnUrl(config, req.body.returnUrl));
      },
    );

    app.post(
      '/orgs/:orgId/people/:personId/payment-methods',
      {
        schema: {
          tags: ['payment methods'],
          summary: 'Attach a payment method entered in the provider’s form',
          params: PersonParams,
          body: api.AttachMethodBody,
          response: { 201: api.PaymentMethod, 400: api.ErrorResponse, 402: api.ErrorResponse, 502: api.ErrorResponse, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        const method = await attachMethod(billing, ctx.orgId, req.params.personId, req.body);
        return reply.code(201).send(toPaymentMethod(method));
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId/payment-methods',
      {
        schema: {
          tags: ['payment methods'],
          summary: "List a person's payment methods",
          params: PersonParams,
          response: { 200: z.array(api.PaymentMethod), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.read');
        const rows = await db.withOrg(ctx.orgId, async (tx) => {
          await requirePerson(tx, req.params.personId);
          return selectMethods(tx, req.params.personId);
        });
        return rows.map(toPaymentMethod);
      },
    );

    app.delete(
      '/orgs/:orgId/people/:personId/payment-methods/:methodId',
      {
        schema: {
          tags: ['payment methods'],
          summary: 'Remove a payment method',
          params: PersonParams.extend({ methodId: z.uuid() }),
          response: { 204: z.null(), 409: api.ErrorResponse, 502: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        await removeMethod(billing, ctx.orgId, req.params.personId, req.params.methodId);
        return reply.code(204).send(null);
      },
    );
  };

const memberRoutes =
  ({ db, auth, payments, config }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.post(
      '/my/orgs/:orgId/payment-methods/setup',
      {
        schema: {
          tags: ['payment methods'],
          summary: 'Start saving one of my payment methods',
          params: OrgParams,
          body: api.MethodSetupBody,
          response: { 200: api.MethodSetupResponse, 409: api.ErrorResponse, 502: api.ErrorResponse, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return beginMethodSetup(billing, ctx.orgId, ctx.selfId, req.body.kind, checkedReturnUrl(config, req.body.returnUrl));
      },
    );

    app.post(
      '/my/orgs/:orgId/payment-methods',
      {
        schema: {
          tags: ['payment methods'],
          summary: 'Attach a payment method I entered in the provider’s form',
          params: OrgParams,
          body: api.AttachMethodBody,
          response: { 201: api.PaymentMethod, 400: api.ErrorResponse, 402: api.ErrorResponse, 502: api.ErrorResponse, 409: api.ErrorResponse, ...memberErrors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const method = await attachMethod(billing, ctx.orgId, ctx.selfId, req.body);
        return reply.code(201).send(toPaymentMethod(method));
      },
    );

    app.get(
      '/my/orgs/:orgId/payment-methods',
      {
        schema: { tags: ['payment methods'], summary: 'My payment methods', params: OrgParams, response: { 200: z.array(api.PaymentMethod), ...memberErrors } },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) => selectMethods(tx, ctx.selfId));
        return rows.map(toPaymentMethod);
      },
    );

    app.delete(
      '/my/orgs/:orgId/payment-methods/:methodId',
      {
        schema: {
          tags: ['payment methods'],
          summary: 'Remove one of my payment methods',
          params: OrgParams.extend({ methodId: z.uuid() }),
          response: { 204: z.null(), 409: api.ErrorResponse, 502: api.ErrorResponse, ...memberErrors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        await removeMethod(billing, ctx.orgId, ctx.selfId, req.params.methodId);
        return reply.code(204).send(null);
      },
    );
  };

/** What a provider's hosted form offers, and what was saved in it. */
const hostedFormRoutes =
  ({ db, auth, payments, config }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.post(
      '/orgs/:orgId/people/:personId/payment-methods/sync',
      {
        schema: {
          tags: ['payment methods'],
          summary: "Pick up methods saved in the provider's hosted form",
          description: 'Call after the person returns from a provider-hosted form. Stores any method the provider now holds for them and returns their methods.',
          params: PersonParams,
          response: { 200: z.array(api.PaymentMethod), 409: api.ErrorResponse, 502: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return (await syncMethods(billing, ctx.orgId, req.params.personId)).map(toPaymentMethod);
      },
    );

    app.get(
      '/my/orgs/:orgId/payment-options',
      {
        schema: {
          tags: ['payment methods'],
          summary: 'How I can add a payment method at this gym',
          params: OrgParams,
          response: { 200: api.MyPaymentOptions, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const [org] = await db.withOrg(ctx.orgId, (tx) => tx.select({ provider: orgs.paymentProvider }).from(orgs));
        const adapter = org?.provider ? findProvider(payments, org.provider) : undefined;
        if (!adapter) return { provider: null, hostedSetup: false, webFormUrl: null, methods: [] };
        const { methods } = await adapter.capabilities({ orgId: ctx.orgId, account: {} });
        const webFormUrl = adapter.completeMethodSetup ? `${config.publicWebUrl}/member/membership?gym=${ctx.orgId}` : null;
        return { provider: adapter.id, hostedSetup: adapter.hostedSetup === true, webFormUrl, methods };
      },
    );

    app.post(
      '/my/orgs/:orgId/payment-methods/sync',
      {
        schema: {
          tags: ['payment methods'],
          summary: "Pick up my methods saved in the provider's hosted form",
          params: OrgParams,
          response: { 200: z.array(api.PaymentMethod), 409: api.ErrorResponse, 502: api.ErrorResponse, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return (await syncMethods(billing, ctx.orgId, ctx.selfId)).map(toPaymentMethod);
      },
    );
  };

export const paymentMethodRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app, opts) => {
    for (const routes of [staffRoutes, memberRoutes, hostedFormRoutes]) await routes(deps)(app, opts);
  };
