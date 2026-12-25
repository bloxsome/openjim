import { api } from '@openjim/contracts';
import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { PersonContext } from '../../auth.js';
import type { Tx } from '../../db/client.js';
import { invoices, subscriptions } from '../../db/schema.js';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { usableMethod } from '../families/relations.js';
import { toInvoices } from './invoices.js';
import { requirePerson } from './person.js';
import { assertFewCardsTried, firstCharge, purchase, retryInvoice } from './purchasing.js';
import { forMember, loadSubscriptions, paidWithMethodOf } from './subscription-views.js';
import { cancelSubscription, resumeSubscription } from './subscriptions.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const SubscriptionParams = OrgParams.extend({ subscriptionId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };
const memberErrors = { 404: api.ErrorResponse };
const purchaseErrors = { 400: api.ErrorResponse, 402: api.ErrorResponse, 409: api.ErrorResponse, 502: api.ErrorResponse };

/** Whose membership this is, if a member may manage it: it is theirs, or their child's, or they pay for it. */
async function managedMembership(tx: Tx, ctx: PersonContext, subscriptionId: string): Promise<string> {
  const [sub] = await tx
    .select({ personId: subscriptions.personId })
    .from(subscriptions)
    .where(and(eq(subscriptions.id, subscriptionId), or(eq(subscriptions.personId, ctx.personId), paidWithMethodOf(ctx.selfId))));
  if (!sub) throw notFound('Subscription not found');
  return sub.personId;
}

/**
 * A purchase whose first payment was declined leaves a canceled subscription
 * behind as a record, with a void invoice. Nothing was sold, so lists leave it out.
 */
const everStarted = sql`not (${subscriptions.status} = 'canceled' and not exists (
  select 1 from invoices i where i.subscription_id = ${subscriptions.id} and i.status <> 'void'
))`;

export const subscriptionRoutes =
  ({ db, auth, payments: registry }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments: registry };

    async function sell(orgId: string, personId: string, body: z.infer<typeof api.StartSubscriptionBody>, chosenBy?: string) {
      const sold = await purchase(billing, { orgId, personId, ...body, now: new Date(), ...(chosenBy ? { chosenBy } : {}) });
      return db.withOrg(orgId, async (tx) => {
        const [subscription] = await loadSubscriptions(tx, orgId, eq(subscriptions.id, sold.subscriptionId));
        const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, sold.invoiceId));
        return { subscription: subscription!.view, invoice: (await toInvoices(tx, [invoice!]))[0]! };
      });
    }

    async function changeCancellation(orgId: string, subscriptionId: string, personId: string | undefined, change: (tx: Tx) => Promise<void>, viewerId = personId) {
      return db.withOrg(orgId, async (tx) => {
        await change(tx);
        const [row] = await loadSubscriptions(tx, orgId, and(eq(subscriptions.id, subscriptionId), personId ? eq(subscriptions.personId, personId) : undefined));
        return viewerId ? forMember(row!.view, viewerId) : row!.view;
      });
    }

    /**
     * Point a subscription at another stored method, of the person or of whoever pays for their family, and, if it is
     * overdue, try the open invoice on it now. A member (`chosenBy`) chooses among their own.
     */
    async function changeMethod(orgId: string, subscriptionId: string, personId: string | undefined, paymentMethodId: string, chosenBy?: string, viewerId?: string) {
      const now = new Date();
      const overdueInvoiceId = await db.withOrg(orgId, async (tx) => {
        const [peek] = await tx.select({ personId: subscriptions.personId }).from(subscriptions).where(eq(subscriptions.id, subscriptionId));
        // Locks the family, which every change of it does before it locks memberships.
        const method = peek && (await usableMethod(tx, peek.personId, paymentMethodId, chosenBy));
        const [sub] = await tx
          .select()
          .from(subscriptions)
          .where(and(eq(subscriptions.id, subscriptionId), personId ? eq(subscriptions.personId, personId) : undefined))
          .for('update');
        if (!sub) throw notFound('Subscription not found');
        if (sub.status !== 'active' && sub.status !== 'past_due') throw conflict(`This subscription is ${sub.status}`);
        if (!method) throw notFound('Payment method not found');
        await tx.update(subscriptions).set({ paymentMethodId }).where(eq(subscriptions.id, sub.id));
        if (sub.status !== 'past_due') return undefined;
        const [open] = await tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(and(eq(invoices.subscriptionId, sub.id), eq(invoices.status, 'open')));
        if (open && chosenBy) await assertFewCardsTried(tx, sub.id, now);
        return open?.id;
      });
      if (overdueInvoiceId) {
        // A decline or an outage here is not an error for this request: the method was changed,
        // and the normal retry schedule carries on with it, from where it was.
        await retryInvoice(billing, orgId, overdueInvoiceId, now, chosenBy ? 'member' : 'staff').catch(() => undefined);
      }
      return changeCancellation(orgId, subscriptionId, personId, async () => undefined, viewerId);
    }

    // What a purchase would charge -------------------------------------------

    const chargeSchema = {
      tags: ['subscriptions'],
      summary: 'What a plan charges now, and for which days',
      description: 'For a first day the buyer chooses. With a billing day for the whole gym, the first period of a monthly plan is shorter and charged in proportion.',
      params: OrgParams.extend({ planId: z.uuid() }),
      querystring: api.FirstChargeQuery,
      response: { 200: api.FirstCharge, 400: api.ErrorResponse, ...errors },
    } as const;

    app.get('/orgs/:orgId/plans/:planId/first-charge', { schema: chargeSchema }, async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
      return db.withOrg(ctx.orgId, (tx) => firstCharge(tx, ctx.orgId, req.params.planId, req.query.startsOn, new Date()));
    });

    app.get('/my/orgs/:orgId/plans/:planId/first-charge', { schema: chargeSchema }, async (req) => {
      const ctx = await auth.personContext(req, req.params.orgId);
      return db.withOrg(ctx.orgId, (tx) => firstCharge(tx, ctx.orgId, req.params.planId, req.query.startsOn, new Date()));
    });

    // Subscriptions: staff ---------------------------------------------------

    app.post(
      '/orgs/:orgId/people/:personId/subscriptions',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Sell a plan to a person',
          description:
            'Creates the subscription and its first invoice and collects payment. A declined payment sells nothing and answers 402. ' +
            'A bank debit that is still settling starts the membership with the invoice left open. ' +
            'Send the same requestId when repeating a request whose answer never came: it sells the plan once and answers as the first one would have.',
          params: PersonParams,
          body: api.StartSubscriptionBody,
          response: { 201: api.PurchaseResult, ...purchaseErrors, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return reply.code(201).send(await sell(ctx.orgId, req.params.personId, req.body));
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId/subscriptions',
      {
        schema: {
          tags: ['subscriptions'],
          summary: "List a person's memberships and packs",
          params: PersonParams,
          response: { 200: z.array(api.Subscription), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.read');
        const rows = await db.withOrg(ctx.orgId, async (tx) => {
          await requirePerson(tx, req.params.personId);
          return loadSubscriptions(tx, ctx.orgId, and(eq(subscriptions.personId, req.params.personId), everStarted));
        });
        return rows.map((r) => r.view);
      },
    );

    app.post(
      '/orgs/:orgId/subscriptions/:subscriptionId/cancel',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Cancel a subscription now or at the end of its period',
          description: 'Canceling now ends access immediately and voids its unpaid invoices; it does not refund.',
          params: SubscriptionParams,
          body: api.CancelSubscriptionBody,
          response: { 200: api.Subscription, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        const { subscriptionId } = req.params;
        return changeCancellation(ctx.orgId, subscriptionId, undefined, (tx) =>
          cancelSubscription(tx, subscriptionId, undefined, req.body.atPeriodEnd, new Date(), req.body.reason),
        );
      },
    );

    app.post(
      '/orgs/:orgId/subscriptions/:subscriptionId/resume',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Undo a cancellation scheduled for the end of the period',
          params: SubscriptionParams,
          response: { 200: api.Subscription, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        const { subscriptionId } = req.params;
        return changeCancellation(ctx.orgId, subscriptionId, undefined, (tx) => resumeSubscription(tx, subscriptionId, undefined));
      },
    );

    // Subscriptions: member --------------------------------------------------

    app.post(
      '/my/orgs/:orgId/subscriptions',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Buy a plan with one of my payment methods',
          params: OrgParams,
          body: api.StartSubscriptionBody,
          response: { 201: api.PurchaseResult, 403: api.ErrorResponse, ...purchaseErrors, ...memberErrors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        if (req.body.payment.type !== 'method') throw forbidden('Only staff can record a payment taken outside OpenJim');
        return reply.code(201).send(await sell(ctx.orgId, ctx.personId, req.body, ctx.selfId));
      },
    );

    app.get(
      '/my/orgs/:orgId/subscriptions',
      {
        schema: { tags: ['subscriptions'], summary: 'My memberships and packs', params: OrgParams, response: { 200: z.array(api.Subscription), ...memberErrors } },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) => loadSubscriptions(tx, ctx.orgId, and(eq(subscriptions.personId, ctx.personId), everStarted)));
        return rows.map((r) => forMember(r.view, ctx.personId));
      },
    );

    app.get(
      '/my/orgs/:orgId/paid-memberships',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Memberships of others that I pay for',
          description: 'Those that are charged to a payment method of mine. I can cancel them and change the method like my own.',
          params: OrgParams,
          response: { 200: z.array(api.Subscription), ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const live = inArray(subscriptions.status, ['active', 'past_due']);
        const rows = await db.withOrg(ctx.orgId, (tx) => loadSubscriptions(tx, ctx.orgId, and(ne(subscriptions.personId, ctx.selfId), paidWithMethodOf(ctx.selfId), live)));
        return rows.map((r) => forMember(r.view, ctx.selfId));
      },
    );

    app.post(
      '/my/orgs/:orgId/subscriptions/:subscriptionId/cancel',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Cancel my membership at the end of the period I have paid for',
          params: SubscriptionParams,
          body: api.CancelSubscriptionBody,
          response: { 200: api.Subscription, 403: api.ErrorResponse, 409: api.ErrorResponse, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        if (!req.body.atPeriodEnd) throw forbidden('Only staff can end a membership immediately');
        const { subscriptionId } = req.params;
        const personId = await db.withOrg(ctx.orgId, (tx) => managedMembership(tx, ctx, subscriptionId));
        return changeCancellation(ctx.orgId, subscriptionId, personId, (tx) => cancelSubscription(tx, subscriptionId, personId, true, new Date(), req.body.reason), ctx.personId);
      },
    );

    app.post(
      '/my/orgs/:orgId/subscriptions/:subscriptionId/resume',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Keep my membership after all',
          params: SubscriptionParams,
          response: { 200: api.Subscription, 409: api.ErrorResponse, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { subscriptionId } = req.params;
        const personId = await db.withOrg(ctx.orgId, (tx) => managedMembership(tx, ctx, subscriptionId));
        return changeCancellation(ctx.orgId, subscriptionId, personId, (tx) => resumeSubscription(tx, subscriptionId, personId), ctx.personId);
      },
    );

    app.put(
      '/orgs/:orgId/subscriptions/:subscriptionId/payment-method',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Change the payment method a subscription is charged to',
          description: 'An overdue invoice is charged to it at once. If that fails, the retry schedule goes on from where it was.',
          params: SubscriptionParams,
          body: api.ChangePaymentMethodBody,
          response: { 200: api.Subscription, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return changeMethod(ctx.orgId, req.params.subscriptionId, undefined, req.body.paymentMethodId);
      },
    );

    app.put(
      '/my/orgs/:orgId/subscriptions/:subscriptionId/payment-method',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Change the payment method my membership is charged to',
          description: 'An overdue invoice is charged to it at once. If that fails, the retry schedule goes on from where it was. While one is overdue, this can be done five times a day.',
          params: SubscriptionParams,
          body: api.ChangePaymentMethodBody,
          response: { 200: api.Subscription, 409: api.ErrorResponse, 429: api.ErrorResponse, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { subscriptionId } = req.params;
        const personId = await db.withOrg(ctx.orgId, (tx) => managedMembership(tx, ctx, subscriptionId));
        return changeMethod(ctx.orgId, subscriptionId, personId, req.body.paymentMethodId, ctx.selfId, ctx.personId);
      },
    );
  };
