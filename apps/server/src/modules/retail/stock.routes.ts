import { api } from '@openjim/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { stockMovements } from '../../db/schema.js';
import { displayNameOf } from '../commerce/connection.js';
import { assertCountedHere } from '../commerce/ownership.js';
import { changeStock, listMovements } from './stock.js';
import { count, endStocktake, listStocktakes, startStocktake, stocktakeDetail } from './stocktakes.js';

const OrgParams = z.object({ orgId: z.uuid() });
const StocktakeParams = OrgParams.extend({ stocktakeId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

/** The stock ledger, and what staff write into it by hand. */
export const stockRoutes =
  ({ db, auth, commerce }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const nameOf = displayNameOf(commerce);

    app.get(
      '/orgs/:orgId/stock-movements',
      {
        schema: {
          tags: ['stock'],
          summary: 'The stock ledger, newest first',
          description: 'What is on hand is the sum of these.',
          params: OrgParams,
          querystring: z.object({
            variantId: z.uuid().optional(),
            locationId: z.uuid().optional(),
            limit: z.coerce.number().int().min(1).max(500).default(100),
            offset: z.coerce.number().int().min(0).default(0),
          }),
          response: { 200: z.array(api.StockMovement), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const { variantId, locationId, limit, offset } = req.query;
        const where = and(variantId ? eq(stockMovements.variantId, variantId) : undefined, locationId ? eq(stockMovements.locationId, locationId) : undefined);
        return db.withOrg(ctx.orgId, (tx) => listMovements(tx, where, limit, offset));
      },
    );

    app.post(
      '/orgs/:orgId/stock-changes',
      {
        schema: {
          tags: ['stock'],
          summary: 'Receive stock, move it to another location, or correct it',
          description: 'Nothing can be taken away that is not there. Sales and returns change the stock by themselves.',
          params: OrgParams,
          body: api.StockChangeBody,
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const change = req.body;
        const variantIds = change.kind === 'adjust' ? [change.variantId] : change.lines.map((l) => l.variantId);
        const locationIds = change.kind === 'transfer' ? [change.locationId, change.toLocationId] : [change.locationId];
        await db.withOrg(ctx.orgId, async (tx) => {
          await assertCountedHere(tx, variantIds, locationIds, nameOf);
          await changeStock(tx, ctx.orgId, ctx.user.id, change);
        });
        return reply.code(204).send(null);
      },
    );
  };

/** Counting what is on the shelves. */
export const stocktakeRoutes =
  ({ db, auth, commerce }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const nameOf = displayNameOf(commerce);

    app.get(
      '/orgs/:orgId/stocktakes',
      { schema: { tags: ['stock'], summary: 'List stocktakes, newest first', params: OrgParams, response: { 200: z.array(api.Stocktake), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        return db.withOrg(ctx.orgId, (tx) => listStocktakes(tx));
      },
    );

    app.post(
      '/orgs/:orgId/stocktakes',
      {
        schema: { tags: ['stock'], summary: 'Start counting the stock of a location', params: OrgParams, body: api.StartStocktakeBody, response: { 201: api.StocktakeDetail, ...errors } },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const id = await db.withOrg(ctx.orgId, (tx) => startStocktake(tx, { orgId: ctx.orgId, userId: ctx.user.id }, req.body.locationId));
        return reply.code(201).send(await db.withOrg(ctx.orgId, (tx) => stocktakeDetail(tx, id)));
      },
    );

    app.get(
      '/orgs/:orgId/stocktakes/:stocktakeId',
      { schema: { tags: ['stock'], summary: 'A stocktake and its counts', params: StocktakeParams, response: { 200: api.StocktakeDetail, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        return db.withOrg(ctx.orgId, (tx) => stocktakeDetail(tx, req.params.stocktakeId));
      },
    );

    app.put(
      '/orgs/:orgId/stocktakes/:stocktakeId/counts/:variantId',
      {
        schema: {
          tags: ['stock'],
          summary: 'Write down how many there are of something',
          description: 'Selling can go on during a stocktake: a count is compared with the ledger at the moment it is written down.',
          params: StocktakeParams.extend({ variantId: z.uuid() }),
          body: api.StocktakeCountBody,
          response: { 200: api.StocktakeDetail, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const { stocktakeId, variantId } = req.params;
        return db.withOrg(ctx.orgId, async (tx) => {
          if (req.body.counted !== null) await assertCountedHere(tx, [variantId], [(await stocktakeDetail(tx, stocktakeId)).location.id], nameOf);
          await count(tx, { orgId: ctx.orgId, userId: ctx.user.id }, stocktakeId, variantId, req.body.counted);
          return stocktakeDetail(tx, stocktakeId);
        });
      },
    );

    for (const [verb, status, summary] of [
      ['finish', 'finished', 'Finish a stocktake and record the differences as adjustments'],
      ['cancel', 'canceled', 'Drop a stocktake and its counts'],
    ] as const) {
      app.post(
        `/orgs/:orgId/stocktakes/:stocktakeId/${verb}`,
        {
          schema: {
            tags: ['stock'],
            summary,
            ...(verb === 'finish' ? { description: 'What was not counted stays as it is.' } : {}),
            params: StocktakeParams,
            response: { 200: api.StocktakeDetail, ...errors },
          },
        },
        async (req) => {
          const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
          const { stocktakeId } = req.params;
          return db.withOrg(ctx.orgId, async (tx) => {
            if (status === 'finished') {
              const { location, counts } = await stocktakeDetail(tx, stocktakeId);
              await assertCountedHere(tx, counts.filter((c) => c.counted !== c.expected).map((c) => c.variantId), [location.id], nameOf);
            }
            await endStocktake(tx, { orgId: ctx.orgId, userId: ctx.user.id }, stocktakeId, status, new Date());
            return stocktakeDetail(tx, stocktakeId);
          });
        },
      );
    }
  };
