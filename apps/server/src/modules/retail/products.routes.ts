import { api } from '@openjim/contracts';
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { productCategories } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { uniquely } from '../../lib/pg.js';
import { displayNameOf } from '../commerce/connection.js';
import { assertDecidedHere } from '../commerce/ownership.js';
import { createProduct, explainTaken, listProducts, loadProduct, updateProduct, whoHasCode } from './catalogue.js';

const OrgParams = z.object({ orgId: z.uuid() });
const ProductParams = OrgParams.extend({ productId: z.uuid() });
const CategoryParams = OrgParams.extend({ categoryId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

const NAME_TAKEN = 'There is already a category with this name';

/** What products cost the gym is for those who buy them in and those who see the money. */
const seesCost = (permissions: ReadonlySet<string>) => permissions.has('retail.manage') || permissions.has('report.money');

/** Products and the categories they are sorted into. */
export const productRoutes =
  ({ db, auth, commerce }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const nameOf = displayNameOf(commerce);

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
  };
