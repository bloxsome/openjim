import { api } from '@openjim/contracts';
import type { CommerceProvider } from '@openjim/provider-kit';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { orgs } from '../../db/schema.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { webhookUrl } from '../billing/provider.js';
import { displayNameOf, lookNow } from './connection.js';
import { ask, describeConnection, disconnect, listLinks, listLog, previewSettings, resolve, saveSettings, setExcluded } from './settings.js';

const OrgParams = z.object({ orgId: z.uuid() });
const ProviderParams = OrgParams.extend({ provider: z.string().min(1).max(40) });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };
const asking = { ...errors, 502: api.ErrorResponse };

/** A provider whose keys the gym has entered. */
async function connectable({ commerce, credentials }: Pick<AppDeps, 'commerce' | 'credentials'>, orgId: string, id: string): Promise<CommerceProvider> {
  const provider = commerce.find(id);
  if (!provider) throw badRequest(`"${id}" is not installed on this server`);
  if (provider.credentialFields?.length && !(await credentials.has(orgId, id))) throw badRequest(`Enter your ${provider.displayName} keys first`);
  return provider;
}

/** Keeping products and stock alike with a till outside OpenJim. */
export const commerceRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, auth, commerce, credentials, config } = deps;
    const nameOf = displayNameOf(commerce);

    const status = async (orgId: string) => {
      const available = await Promise.all(
        commerce.list().map(async (p) => ({
          provider: p.id,
          displayName: p.displayName,
          keysStored: !p.credentialFields?.length || (await credentials.has(orgId, p.id)),
          webhookUrl: webhookUrl(config, p.id, orgId),
          webhookEvents: [...p.webhookEvents],
          credentialFields: (p.credentialFields ?? []).map(({ key, label, help, secret }) => ({ key, label, help: help ?? null, secret })),
        })),
      );
      return { available, connection: await db.withOrg(orgId, (tx) => describeConnection(tx, nameOf, new Date())) };
    };

    app.get(
      '/orgs/:orgId/commerce',
      { schema: { tags: ['commerce'], summary: 'The outside till this organization is connected to, and how that goes', params: OrgParams, response: { 200: api.CommerceStatus, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        return status(ctx.orgId);
      },
    );

    app.put(
      '/orgs/:orgId/commerce/:provider/keys',
      {
        schema: {
          tags: ['commerce'],
          summary: 'Enter the keys of the account at an outside till',
          description: 'They are the ones it takes card payments with, if it does: entering them in one place is enough. Write-only.',
          params: ProviderParams,
          body: api.CommerceKeysBody,
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payments.configure');
        const provider = commerce.find(req.params.provider);
        if (!provider) throw notFound('Unknown provider');
        const [org] = await db.withOrg(ctx.orgId, (tx) => tx.select({ currency: orgs.defaultCurrency }).from(orgs));
        await credentials.connect(ctx.orgId, provider, req.body.credentials, org);
        await db.withOrg(ctx.orgId, lookNow);
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/orgs/:orgId/commerce/:provider/locations',
      { schema: { tags: ['commerce'], summary: 'The locations of the account at an outside till', params: ProviderParams, response: { 200: z.array(api.OutsideLocation), ...asking } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payments.configure');
        const provider = await connectable(deps, ctx.orgId, req.params.provider);
        return (await ask(provider, provider.readAccount(ctx.orgId))).locations;
      },
    );

    app.post(
      '/orgs/:orgId/commerce/preview',
      {
        schema: {
          tags: ['commerce'],
          summary: 'What connecting an outside till with these settings would change',
          params: OrgParams,
          body: api.CommerceSettingsBody,
          response: { 200: api.CommercePreview, ...asking },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payments.configure');
        return previewSettings(db, ctx.orgId, await connectable(deps, ctx.orgId, req.body.provider), req.body);
      },
    );

    app.put(
      '/orgs/:orgId/commerce',
      {
        schema: {
          tags: ['commerce'],
          summary: 'Connect an outside till, or change whose products and stock win',
          description: 'Both sides are compared at once, and from then on whenever one of them changes.',
          params: OrgParams,
          body: api.CommerceSettingsBody,
          response: { 200: api.CommerceStatus, ...asking },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payments.configure');
        await saveSettings(db, ctx.orgId, ctx.user.id, await connectable(deps, ctx.orgId, req.body.provider), req.body);
        return status(ctx.orgId);
      },
    );

    app.delete(
      '/orgs/:orgId/commerce',
      {
        schema: {
          tags: ['commerce'],
          summary: 'Stop keeping products and stock alike with the outside till',
          description: 'Both sides stay as they are. The log and what was linked are forgotten.',
          params: OrgParams,
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payments.configure');
        await db.withOrg(ctx.orgId, disconnect);
        return reply.code(204).send(null);
      },
    );

    app.post(
      '/orgs/:orgId/commerce/sync',
      { schema: { tags: ['commerce'], summary: 'Compare both sides now', params: OrgParams, response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        await db.withOrg(ctx.orgId, lookNow);
        return reply.code(204).send(null);
      },
    );
  };

/** What the sync wrote down, what it asks, and which product it takes for which item. */
export const commerceLogRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/commerce/log',
      {
        schema: {
          tags: ['commerce'],
          summary: 'What was done to keep both sides alike, newest first',
          params: OrgParams,
          querystring: z.object({
            /** `open`: only what still needs a person. */
            show: z.enum(['all', 'open']).default('all'),
            limit: z.coerce.number().int().min(1).max(200).default(50),
            offset: z.coerce.number().int().min(0).default(0),
          }),
          response: { 200: z.array(api.CommerceLogEntry), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const { show, limit, offset } = req.query;
        return db.withOrg(ctx.orgId, (tx) => listLog(tx, show === 'open', limit, offset));
      },
    );

    app.post(
      '/orgs/:orgId/commerce/log/:entryId/resolve',
      {
        schema: {
          tags: ['commerce'],
          summary: 'Decide what to do about a problem',
          params: OrgParams.extend({ entryId: z.uuid() }),
          body: api.ResolveCommerceProblemBody,
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        await db.withOrg(ctx.orgId, (tx) => resolve(tx, ctx.orgId, ctx.user.id, req.params.entryId, req.body));
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/orgs/:orgId/commerce/links',
      { schema: { tags: ['commerce'], summary: 'Which product is which item at the outside till', params: OrgParams, response: { 200: z.array(api.CommerceLink), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        return db.withOrg(ctx.orgId, listLinks);
      },
    );

    app.put(
      '/orgs/:orgId/commerce/links/:linkId',
      {
        schema: {
          tags: ['commerce'],
          summary: 'Leave one product out, or take it in again',
          description: 'Left out, it stays as it is on both sides. Taken in again, it is matched as on the first day.',
          params: OrgParams.extend({ linkId: z.uuid() }),
          body: z.object({ excluded: z.boolean() }),
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        await db.withOrg(ctx.orgId, (tx) => setExcluded(tx, ctx.orgId, req.params.linkId, req.body.excluded));
        return reply.code(204).send(null);
      },
    );
  };
