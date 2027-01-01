import { api } from '@openjim/contracts';
import { and, desc, eq, gt, inArray, or, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { invoices } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { invoiceDetail, paymentViews, toInvoices, unexpectedMoney } from './invoices.js';
import { requirePerson } from './person.js';
import { markInvoicePaid, retryInvoice } from './purchasing.js';
import { refundPayment } from './refunds.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const InvoiceParams = OrgParams.extend({ invoiceId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };
const memberErrors = { 404: api.ErrorResponse };

const ListInvoicesQuery = z.object({
  status: api.InvoiceStatus.optional(),
  /** `true`: only ones that were called off or written off and got money all the same. */
  unexpectedMoney: z.literal('true').optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

const selectInvoices = (tx: Tx, where: SQL | undefined) => tx.select().from(invoices).where(where).orderBy(desc(invoices.createdAt), desc(invoices.id));

/** Invoices for this person, and those of others that go to them. */
const concerns = (personId: string) => or(eq(invoices.personId, personId), eq(invoices.payerId, personId));

async function loadInvoiceDetail(tx: Tx, invoiceId: string, personId?: string) {
  const [invoice] = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), personId ? concerns(personId) : undefined));
  if (!invoice) throw notFound('Invoice not found');
  return invoiceDetail(tx, invoice);
}

const readingRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/invoices',
      {
        schema: {
          tags: ['invoices'],
          summary: 'List invoices, newest first',
          params: OrgParams,
          querystring: ListInvoicesQuery,
          response: { 200: z.array(api.Invoice), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.read');
        const { status, unexpectedMoney: onlyUnexpected, limit, offset } = req.query;
        const where = and(status ? eq(invoices.status, status) : undefined, onlyUnexpected ? and(inArray(invoices.status, ['void', 'uncollectible']), gt(unexpectedMoney, 0)) : undefined);
        return db.withOrg(ctx.orgId, async (tx) => toInvoices(tx, await selectInvoices(tx, where).limit(limit).offset(offset)));
      },
    );

    app.get(
      '/orgs/:orgId/invoices/:invoiceId',
      {
        schema: { tags: ['invoices'], summary: 'An invoice, its lines and its payments', params: InvoiceParams, response: { 200: api.InvoiceDetail, ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.read');
        return db.withOrg(ctx.orgId, (tx) => loadInvoiceDetail(tx, req.params.invoiceId));
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId/invoices',
      {
        schema: { tags: ['invoices'], summary: "List a person's invoices, and those of others that go to them", params: PersonParams, response: { 200: z.array(api.Invoice), ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          await requirePerson(tx, req.params.personId);
          return toInvoices(tx, await selectInvoices(tx, concerns(req.params.personId)));
        });
      },
    );

    app.get(
      '/my/orgs/:orgId/invoices',
      { schema: { tags: ['invoices'], summary: 'My invoices, and those of others that go to me', params: OrgParams, response: { 200: z.array(api.Invoice), ...memberErrors } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => toInvoices(tx, await selectInvoices(tx, concerns(ctx.personId))));
      },
    );

    app.get(
      '/my/orgs/:orgId/invoices/:invoiceId',
      {
        schema: {
          tags: ['invoices'],
          summary: 'One of my invoices, with its lines, tax and payments',
          params: InvoiceParams,
          response: { 200: api.InvoiceDetail, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => loadInvoiceDetail(tx, req.params.invoiceId, ctx.personId));
      },
    );
  };

/** What staff do about an invoice or its payments. */
const settlingRoutes =
  ({ db, auth, payments }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.post(
      '/orgs/:orgId/invoices/:invoiceId/mark-paid',
      {
        schema: {
          tags: ['invoices'],
          summary: 'Record that an open invoice was paid outside OpenJim',
          description: 'A past-due membership becomes active again.',
          params: InvoiceParams,
          body: api.MarkPaidBody,
          response: { 200: api.InvoiceDetail, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        await markInvoicePaid(billing, ctx.orgId, req.params.invoiceId, req.body.note, new Date());
        return db.withOrg(ctx.orgId, (tx) => loadInvoiceDetail(tx, req.params.invoiceId));
      },
    );

    app.post(
      '/orgs/:orgId/invoices/:invoiceId/retry',
      {
        schema: {
          tags: ['invoices'],
          summary: "Charge an open invoice now with the payment method of the membership, or else of the person",
          description:
            'Answers with the invoice as it stands afterwards: paid, or still open with the failed payment listed. ' +
            'The charge counts as an attempt on the retry schedule.',
          params: InvoiceParams,
          response: { 200: api.InvoiceDetail, 409: api.ErrorResponse, 502: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        await retryInvoice(billing, ctx.orgId, req.params.invoiceId, new Date());
        return db.withOrg(ctx.orgId, (tx) => loadInvoiceDetail(tx, req.params.invoiceId));
      },
    );

    app.post(
      '/orgs/:orgId/payments/:paymentId/refund',
      {
        schema: {
          tags: ['invoices'],
          summary: 'Refund a payment in full or in part',
          description: 'Without an amount, refunds everything not yet refunded. A payment taken outside OpenJim is only recorded as refunded.',
          params: OrgParams.extend({ paymentId: z.uuid() }),
          body: api.RefundBody,
          response: { 200: api.Payment, 400: api.ErrorResponse, 409: api.ErrorResponse, 502: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        const payment = await refundPayment(billing, { orgId: ctx.orgId, paymentId: req.params.paymentId, ...req.body });
        const [view] = await db.withOrg(ctx.orgId, (tx) => paymentViews(tx, [payment]));
        return view!;
      },
    );
  };

export const invoiceRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app, opts) => {
    for (const routes of [readingRoutes, settlingRoutes]) await routes(deps)(app, opts);
  };
