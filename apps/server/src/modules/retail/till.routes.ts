import { api } from '@openjim/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { identify } from '../checkin/credentials.js';
import { quote } from './cart.js';
import { connectReader, disconnectReader, readerSettings, readersOf } from './readers.js';
import { customer, findCustomers, loadTill } from './till.js';

const OrgParams = z.object({ orgId: z.uuid() });
const AtLocation = z.object({ locationId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

/** The till: what can be sold, to whom, and for how much. */
export const tillRoutes =
  ({ db, auth, payments }: AppDeps): FastifyPluginAsyncZod =>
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
  };

/** The readers cards are held to. */
export const cardReaderRoutes =
  ({ db, auth, payments }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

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
