import { api } from '@openjim/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { invoices, orgs, sales } from '../../db/schema.js';
import { identify } from '../checkin/credentials.js';
import { assertLocation } from '../schedule.service.js';
import { quote } from './cart.js';
import { connectReader, disconnectReader, readerSettings, readersOf } from './readers.js';
import { sendReceipt } from './receipts.js';
import { createSale, followSale, listSales, onDay, returnSale, saleDetail, salesSummary } from './sales.js';
import { customer, findCustomers, loadTill } from './till.js';

const OrgParams = z.object({ orgId: z.uuid() });
const SaleParams = OrgParams.extend({ saleId: z.uuid() });
const AtLocation = z.object({ locationId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };
const paymentErrors = { ...errors, 402: api.ErrorResponse, 502: api.ErrorResponse };

/** The till: selling, returning, and the readers cards are held to. */
export const tillRoutes =
  ({ db, auth, payments, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.get(
      '/orgs/:orgId/till',
      {
        schema: { tags: ['till'], summary: 'What can be sold at a location, and what sells best there', params: OrgParams, querystring: AtLocation, response: { 200: api.Till, ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        const provider = await readersOf(billing, ctx.orgId);
        return db.withOrg(ctx.orgId, (tx) => loadTill(tx, req.query.locationId, provider, new Date()));
      },
    );

    app.get(
      '/orgs/:orgId/till/customers',
      {
        schema: {
          tags: ['till'],
          summary: 'Find someone to sell to',
          description: 'Without a search, whoever has checked in at the location in the last two hours.',
          params: OrgParams,
          querystring: AtLocation.extend({ q: z.string().trim().max(200).optional() }),
          response: { 200: z.array(api.TillCustomer), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        return db.withOrg(ctx.orgId, (tx) => findCustomers(tx, req.query.locationId, req.query.q, new Date()));
      },
    );

    app.post(
      '/orgs/:orgId/till/customers/identify',
      {
        schema: {
          tags: ['till'],
          summary: 'Whose check-in code, card or tag this is',
          description: 'It does not check them in. A code from the app works once, as it does at the door.',
          params: OrgParams,
          body: z.object({ code: z.string().min(1).max(500) }),
          response: { 200: api.TillCustomer, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        return db.withOrg(ctx.orgId, async (tx) => customer(tx, await identify(tx, ctx.orgId, req.body.code, new Date())));
      },
    );

    app.post(
      '/orgs/:orgId/till/quote',
      {
        schema: { tags: ['till'], summary: 'What a cart costs, with discounts and tax', params: OrgParams, body: api.QuoteBody, response: { 200: api.Quote, ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.sell');
        return db.withOrg(ctx.orgId, (tx) => quote(tx, req.body.locationId, req.body));
      },
    );

    // Sales ------------------------------------------------------------------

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

    // Card readers -------------------------------------------------------------

    app.get(
      '/orgs/:orgId/card-readers',
      { schema: { tags: ['payments'], summary: 'The card readers of this gym', params: OrgParams, response: { 200: api.CardReaders, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        return readerSettings(billing, ctx.orgId);
      },
    );

    app.post(
      '/orgs/:orgId/card-readers',
      {
        schema: { tags: ['payments'], summary: 'Connect a card reader to a location', params: OrgParams, body: api.ConnectReaderBody, response: { 201: api.CardReaders, ...errors } },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        await connectReader(billing, ctx.orgId, req.body);
        return reply.code(201).send(await readerSettings(billing, ctx.orgId));
      },
    );

    app.delete(
      '/orgs/:orgId/card-readers/:readerId',
      {
        schema: {
          tags: ['payments'],
          summary: 'Disconnect a card reader',
          description: 'The payment provider still knows it, so it can be connected again without a new code.',
          params: OrgParams.extend({ readerId: z.uuid() }),
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'retail.manage');
        await db.withOrg(ctx.orgId, (tx) => disconnectReader(tx, req.params.readerId));
        return reply.code(204).send(null);
      },
    );
  };
