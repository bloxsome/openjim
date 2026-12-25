import { api } from '@openjim/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { invoices, orgs, sales } from '../../db/schema.js';
import { assertLocation } from '../schedule.service.js';
import { sendReceipt } from './receipts.js';
import { createSale, followSale, listSales, onDay, returnSale, saleDetail, salesSummary } from './sales.js';

const OrgParams = z.object({ orgId: z.uuid() });
const SaleParams = OrgParams.extend({ saleId: z.uuid() });
const AtLocation = z.object({ locationId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };
const paymentErrors = { ...errors, 402: api.ErrorResponse, 502: api.ErrorResponse };

/** Selling, and looking back at what was sold. */
export const salesRoutes =
  ({ db, auth, payments }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.post(
      '/orgs/:orgId/sales',
      {
        schema: {
          tags: ['sales'],
          summary: 'Sell a cart',
          description:
            'Writes an invoice, takes the goods out of stock and collects the payment. A declined payment sells nothing: the answer is 402 and the stock is back. ' +
            'A payment on a card reader is still to be made when this answers; follow it with `refresh`.',
          params: OrgParams,
          body: api.CreateSaleBody,
          response: { 201: api.SaleDetail, ...paymentErrors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        const saleId = await createSale(billing, { orgId: ctx.orgId, userId: ctx.user.id }, req.body, new Date());
        return reply.code(201).send(await db.withOrg(ctx.orgId, (tx) => saleDetail(tx, saleId)));
      },
    );

    app.get(
      '/orgs/:orgId/sales',
      {
        schema: {
          tags: ['sales'],
          summary: 'List sales, newest first',
          params: OrgParams,
          querystring: z.object({
            locationId: z.uuid().optional(),
            personId: z.uuid().optional(),
            /** In the time zone of the location, so it needs one. */
            date: z.iso.date().optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50),
            offset: z.coerce.number().int().min(0).default(0),
          }).refine((q) => !q.date || q.locationId, 'A date needs a location'),
          response: { 200: z.array(api.Sale), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        const { locationId, personId, date, limit, offset } = req.query;
        return db.withOrg(ctx.orgId, async (tx) => {
          const location = locationId ? await assertLocation(tx, locationId) : undefined;
          const where = and(
            location && eq(sales.locationId, location.id),
            personId ? eq(invoices.personId, personId) : undefined,
            location && date ? onDay(sales.createdAt, date, location.timezone) : undefined,
          );
          return (await listSales(tx, where, limit, offset)).map((s) => s.view);
        });
      },
    );

    app.get(
      '/orgs/:orgId/sales/summary',
      {
        schema: {
          tags: ['sales'],
          summary: 'A day at the till, by how it was paid',
          description: 'Without a date, today at the location.',
          params: OrgParams,
          querystring: AtLocation.extend({ date: z.iso.date().optional() }),
          response: { 200: api.SalesSummary, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        return db.withOrg(ctx.orgId, async (tx) => {
          const [org] = await tx.select({ currency: orgs.defaultCurrency }).from(orgs);
          return salesSummary(tx, req.query.locationId, req.query.date, org!.currency, new Date());
        });
      },
    );

    app.get(
      '/orgs/:orgId/sales/:saleId',
      { schema: { tags: ['sales'], summary: 'A sale and what has come back of it', params: SaleParams, response: { 200: api.SaleDetail, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        return db.withOrg(ctx.orgId, (tx) => saleDetail(tx, req.params.saleId));
      },
    );
  };

/** What is done to a sale afterwards: following its payment on a card reader, taking goods back, sending the receipt. */
export const saleFollowUpRoutes =
  ({ db, auth, payments, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    for (const [verb, what, summary] of [
      ['refresh', 'look', 'Ask how the payment on the card reader is going'],
      ['cancel-payment', 'cancel', 'Cancel the payment on the card reader'],
    ] as const) {
      app.post(
        `/orgs/:orgId/sales/:saleId/${verb}`,
        {
          schema: {
            tags: ['sales'],
            summary,
            description: 'Answers with the sale as it stands afterwards. When the buyer paid just before, it is paid; otherwise it is void and the stock is back.',
            params: SaleParams,
            response: { 200: api.SaleDetail, ...paymentErrors },
          },
        },
        async (req) => {
          const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
          await followSale(billing, ctx.orgId, req.params.saleId, what, new Date());
          return db.withOrg(ctx.orgId, (tx) => saleDetail(tx, req.params.saleId));
        },
      );
    }

    app.post(
      '/orgs/:orgId/sales/:saleId/returns',
      {
        schema: {
          tags: ['sales'],
          summary: 'Take goods back and refund them',
          description: 'The refund goes back the way the money came. Goods marked `restock` can be sold again.',
          params: SaleParams,
          body: api.ReturnBody,
          response: { 201: api.SaleDetail, ...paymentErrors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        await returnSale(billing, { orgId: ctx.orgId, userId: ctx.user.id }, req.params.saleId, req.body);
        return reply.code(201).send(await db.withOrg(ctx.orgId, (tx) => saleDetail(tx, req.params.saleId)));
      },
    );

    app.post(
      '/orgs/:orgId/sales/:saleId/receipt',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
        schema: {
          tags: ['sales'],
          summary: 'Email the receipt to an address given at the till',
          params: SaleParams,
          body: api.SendReceiptBody,
          response: { 202: api.SentReceipt, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        const problem = await db.withOrg(ctx.orgId, (tx) => sendReceipt(tx, messenger, ctx.orgId, req.params.saleId, req.body.email));
        return reply.code(202).send({ problem });
      },
    );
  };
