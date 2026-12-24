import { api } from '@openjim/contracts';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { productCategories, stockMovements } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { uniquely } from '../../lib/pg.js';
import { assertCountedHere, assertDecidedHere } from '../commerce/ownership.js';
import { createProduct, explainTaken, listProducts, loadProduct, updateProduct, whoHasCode } from './catalogue.js';
import { changeStock, listMovements } from './stock.js';
import { count, endStocktake, listStocktakes, startStocktake, stocktakeDetail } from './stocktakes.js';

const OrgParams = z.object({ orgId: z.uuid() });
const ProductParams = OrgParams.extend({ productId: z.uuid() });
const CategoryParams = OrgParams.extend({ categoryId: z.uuid() });
const StocktakeParams = OrgParams.extend({ stocktakeId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

const NAME_TAKEN = 'There is already a category with this name';

/** What products cost the gym is for those who buy them in and those who see the money. */
const seesCost = (permissions: ReadonlySet<string>) => permissions.has('retail.manage') || permissions.has('report.money');

/** Products and their stock. */
export const productRoutes =
  ({ db, auth, commerce }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const nameOf = (provider: string) => commerce.find(provider)?.displayName ?? provider;

    app.get(
      '/orgs/:orgId/product-categories',
      { schema: { tags: ['products'], summary: 'List product categories', params: OrgParams, response: { 200: z.array(api.ProductCategory), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        return db.withOrg(ctx.orgId, (tx) =>
          tx.select({ id: productCategories.id, name: productCategories.name }).from(productCategories).orderBy(asc(productCategories.name)),
        );
      },
    );

    app.post(
      '/orgs/:orgId/product-categories',
      {
        schema: { tags: ['products'], summary: 'Add a product category', params: OrgParams, body: api.ProductCategoryBody, response: { 201: api.ProductCategory, ...errors } },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const [row] = await uniquely(NAME_TAKEN, db.withOrg(ctx.orgId, (tx) => tx.insert(productCategories).values({ orgId: ctx.orgId, name: req.body.name }).returning()));
        return reply.code(201).send(row!);
      },
    );

    app.patch(
      '/orgs/:orgId/product-categories/:categoryId',
      {
        schema: { tags: ['products'], summary: 'Rename a product category', params: CategoryParams, body: api.ProductCategoryBody, response: { 200: api.ProductCategory, ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const [row] = await uniquely(
          NAME_TAKEN,
          db.withOrg(ctx.orgId, (tx) => tx.update(productCategories).set({ name: req.body.name }).where(eq(productCategories.id, req.params.categoryId)).returning()),
        );
        if (!row) throw notFound('Category not found');
        return row;
      },
    );

    app.delete(
      '/orgs/:orgId/product-categories/:categoryId',
      {
        schema: {
          tags: ['products'],
          summary: 'Remove a product category',
          description: 'Its products stay, without a category.',
          params: CategoryParams,
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const gone = await db.withOrg(ctx.orgId, (tx) => tx.delete(productCategories).where(eq(productCategories.id, req.params.categoryId)).returning());
        if (!gone.length) throw notFound('Category not found');
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/orgs/:orgId/products',
      {
        schema: { tags: ['products'], summary: 'List products with their stock, including ones no longer sold', params: OrgParams, response: { 200: z.array(api.Product), ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        return db.withOrg(ctx.orgId, (tx) => listProducts(tx, seesCost(ctx.permissions)));
      },
    );

    app.get(
      '/orgs/:orgId/products/:productId',
      { schema: { tags: ['products'], summary: 'A product with its stock', params: ProductParams, response: { 200: api.Product, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        return db.withOrg(ctx.orgId, (tx) => loadProduct(tx, seesCost(ctx.permissions), req.params.productId));
      },
    );

    app.post(
      '/orgs/:orgId/products',
      {
        schema: { tags: ['products'], summary: 'Add a product', params: OrgParams, body: api.ProductBody, response: { 201: api.Product, ...errors } },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const taken = (codes: { barcodes: string[]; skus: string[] }) => db.withOrg(ctx.orgId, (tx) => whoHasCode(tx, undefined, codes));
        const product = await explainTaken(taken, req.body, () =>
          db.withOrg(ctx.orgId, async (tx) => loadProduct(tx, true, await createProduct(tx, ctx.orgId, req.body))),
        );
        return reply.code(201).send(product);
      },
    );

    app.put(
      '/orgs/:orgId/products/:productId',
      {
        schema: {
          tags: ['products'],
          summary: 'Change a product and its variants, or stop selling it',
          description: 'New prices and costs apply from the next sale. What was sold stays as it was.',
          params: ProductParams,
          body: api.UpdateProductBody,
          response: { 200: api.Product, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        const { productId } = req.params;
        const taken = (codes: { barcodes: string[]; skus: string[] }) => db.withOrg(ctx.orgId, (tx) => whoHasCode(tx, productId, codes));
        return explainTaken(taken, req.body, () =>
          db.withOrg(ctx.orgId, async (tx) => {
            await assertDecidedHere(tx, productId, req.body, nameOf);
            await updateProduct(tx, ctx.orgId, productId, req.body);
            return loadProduct(tx, true, productId);
          }),
        );
      },
    );

    // Stock ------------------------------------------------------------------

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
        const id = await db.withOrg(ctx.orgId, (tx) => startStocktake(tx, ctx.orgId, ctx.user.id, req.body.locationId));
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
          await count(tx, ctx.orgId, ctx.user.id, stocktakeId, variantId, req.body.counted);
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
            await endStocktake(tx, ctx.orgId, ctx.user.id, stocktakeId, status, new Date());
            return stocktakeDetail(tx, stocktakeId);
          });
        },
      );
    }
  };
