import { api } from '@openjim/contracts';
import { and, eq, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { OrgContext, PersonContext } from '../../auth.js';
import type { Database } from '../../db/client.js';
import { subscriptions } from '../../db/schema.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { approveHold, changeHold, createHold, declineHold, finishHold, listHolds, previewHold, type HoldActor } from './holds.service.js';
import { getBillingSettings, updateBillingSettings } from './settings.js';
import { forMember, loadSubscriptions, paidWithMethodOf } from './subscription-views.js';
import { cancelScheduledSwitch, payBackAgain, previewSwitch, switchPlan } from './switching.js';

const OrgParams = z.object({ orgId: z.uuid() });
const SubscriptionParams = OrgParams.extend({ subscriptionId: z.uuid() });
const HoldParams = OrgParams.extend({ holdId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };
const chargeErrors = { ...errors, 402: api.ErrorResponse, 502: api.ErrorResponse };

const memberOf = (ctx: PersonContext) => ({ personId: ctx.personId, selfId: ctx.selfId });

const staffActor = (ctx: OrgContext): HoldActor => ({ kind: 'staff', userId: ctx.user.id });
const memberActor = (ctx: PersonContext): HoldActor => ({ kind: 'member', userId: ctx.user.id, personId: ctx.personId });

async function show(db: Database, orgId: string, subscriptionId: string, personId?: string) {
  const mine = personId ? eq(subscriptions.personId, personId) : undefined;
  const [row] = await db.withOrg(orgId, (tx) => loadSubscriptions(tx, orgId, and(eq(subscriptions.id, subscriptionId), mine)));
  if (!row) throw notFound('Subscription not found');
  return personId ? forMember(row.view, personId) : row.view;
}

/** Also one the member only pays for. */
async function showManaged(db: Database, ctx: PersonContext, subscriptionId: string) {
  const reach = or(eq(subscriptions.personId, ctx.personId), paidWithMethodOf(ctx.selfId));
  const [row] = await db.withOrg(ctx.orgId, (tx) => loadSubscriptions(tx, ctx.orgId, and(eq(subscriptions.id, subscriptionId), reach)));
  if (!row) throw notFound('Subscription not found');
  return forMember(row.view, ctx.personId);
}

const holdPreviewSchema = {
  tags: ['subscriptions'],
  summary: 'What a hold would charge, move and leave without cover',
  description: 'For the end of a hold that is already agreed, send the day it began.',
  params: SubscriptionParams,
  querystring: api.HoldPreviewQuery,
  response: { 200: api.HoldPreview, ...errors },
} as const;
const holdDescription =
  'While it lasts nothing is charged but the plan\'s hold fee, and the membership does not pay for bookings or visits. The paid days that are left are added when it ends. ' +
  'If the membership pays for bookings in this time, `bookings` has to say what happens to them; without it the answer is `bookings_in_hold` (409).';
const endDescription = 'The membership runs again from now on. A hold that has not begun is called off, and a request withdrawn. Bookings that were canceled for it stay canceled.';

/** The gym's rules for holds and plan switches. */
const settingsRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const settingsPath = '/orgs/:orgId/billing-settings';
    app.get(
      settingsPath,
      { schema: { tags: ['subscriptions'], summary: 'Billing day and what members may do about their memberships', params: OrgParams, response: { 200: api.BillingSettings, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'org.update');
        return db.withOrg(ctx.orgId, getBillingSettings);
      },
    );

    app.patch(
      settingsPath,
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Change the billing day or what members may do about their memberships',
          description: 'A billing day applies to monthly plans sold or switched to from now on. Memberships that are already running keep their dates.',
          params: OrgParams,
          body: api.UpdateBillingSettingsBody,
          response: { 200: api.BillingSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'org.update');
        return db.withOrg(ctx.orgId, (tx) => updateBillingSettings(tx, ctx.orgId, req.body));
      },
    );

    app.get(
      '/my/orgs/:orgId/billing-settings',
      { schema: { tags: ['subscriptions'], summary: 'What I may do about my membership at this gym', params: OrgParams, response: { 200: api.BillingSettings, ...errors } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, getBillingSettings);
      },
    );
  };

const staffHoldRoutes =
  ({ db, auth, payments }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.get(
      '/orgs/:orgId/holds',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Who is on hold, will be, or asks to be',
          description: 'Requests that wait for an answer come first.',
          params: OrgParams,
          response: { 200: z.array(api.HoldEntry), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.read');
        return db.withOrg(ctx.orgId, (tx) => listHolds(tx, ctx.orgId));
      },
    );

    app.get('/orgs/:orgId/subscriptions/:subscriptionId/hold-preview', { schema: holdPreviewSchema }, async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
      return db.withOrg(ctx.orgId, (tx) => previewHold(tx, req.params.subscriptionId, staffActor(ctx), req.query, new Date()));
    });

    app.post(
      '/orgs/:orgId/subscriptions/:subscriptionId/holds',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Put a membership on hold',
          description: holdDescription,
          params: SubscriptionParams,
          body: api.StaffCreateHoldBody,
          response: { 200: api.Subscription, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        await createHold(billing, ctx.orgId, req.params.subscriptionId, staffActor(ctx), req.body, new Date());
        return show(db, ctx.orgId, req.params.subscriptionId);
      },
    );

    app.patch(
      '/orgs/:orgId/holds/:holdId',
      { schema: { tags: ['subscriptions'], summary: 'Change when a hold ends', params: HoldParams, body: api.ChangeHoldBody, response: { 200: api.Subscription, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return show(db, ctx.orgId, await changeHold(billing, ctx.orgId, req.params.holdId, staffActor(ctx), req.body, new Date()));
      },
    );

    app.post(
      '/orgs/:orgId/holds/:holdId/approve',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Agree to a hold a member asked for',
          description: 'One that was to begin in the meantime begins now.',
          params: HoldParams,
          body: api.ApproveHoldBody,
          response: { 200: api.Subscription, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return show(db, ctx.orgId, await approveHold(billing, ctx.orgId, req.params.holdId, staffActor(ctx), req.body, new Date()));
      },
    );

    app.post(
      '/orgs/:orgId/holds/:holdId/decline',
      { schema: { tags: ['subscriptions'], summary: 'Decline a hold a member asked for', params: HoldParams, response: { 200: api.Subscription, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return show(db, ctx.orgId, await db.withOrg(ctx.orgId, (tx) => declineHold(tx, req.params.holdId, staffActor(ctx))));
      },
    );

    app.post(
      '/orgs/:orgId/holds/:holdId/end',
      { schema: { tags: ['subscriptions'], summary: 'End a hold now', description: endDescription, params: HoldParams, response: { 200: api.Subscription, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return show(db, ctx.orgId, await finishHold(billing, ctx.orgId, req.params.holdId, staffActor(ctx), new Date()));
      },
    );
  };

const memberHoldRoutes =
  ({ db, auth, payments }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.get('/my/orgs/:orgId/subscriptions/:subscriptionId/hold-preview', { schema: holdPreviewSchema }, async (req) => {
      const ctx = await auth.personContext(req, req.params.orgId);
      return db.withOrg(ctx.orgId, (tx) => previewHold(tx, req.params.subscriptionId, memberActor(ctx), req.query, new Date()));
    });

    app.post(
      '/my/orgs/:orgId/subscriptions/:subscriptionId/holds',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Put my membership on hold, or ask for it',
          description: `The gym's settings say which of the two it is, for how long, and how often. ${holdDescription}`,
          params: SubscriptionParams,
          body: api.CreateHoldBody,
          response: { 200: api.Subscription, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        await createHold(billing, ctx.orgId, req.params.subscriptionId, memberActor(ctx), req.body, new Date());
        return show(db, ctx.orgId, req.params.subscriptionId, ctx.personId);
      },
    );

    app.post(
      '/my/orgs/:orgId/holds/:holdId/end',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'End my hold now, or withdraw my request',
          description: `${endDescription} Ending an agreed hold is up to staff unless the gym lets members start one.`,
          params: HoldParams,
          response: { 200: api.Subscription, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return show(db, ctx.orgId, await finishHold(billing, ctx.orgId, req.params.holdId, memberActor(ctx), new Date()), ctx.personId);
      },
    );
  };

const staffSwitchRoutes =
  ({ db, auth, payments }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.get(
      '/orgs/:orgId/subscriptions/:subscriptionId/plan-switch-preview',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'What switching to another plan charges or pays back',
          description:
            'Now: unused days of the old plan are credited and the new plan is charged on one invoice. With the same billing period the renewal date stays; otherwise a new period begins today. ' +
            'What the credit exceeds the charge by is paid back to how it was paid.',
          params: SubscriptionParams,
          querystring: api.PlanSwitchQuery,
          response: { 200: api.PlanSwitchPreview, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        return db.withOrg(ctx.orgId, (tx) => previewSwitch(tx, req.params.subscriptionId, req.query, new Date()));
      },
    );

    app.post(
      '/orgs/:orgId/subscriptions/:subscriptionId/plan-switch',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Switch a membership to another recurring plan, now or when it renews',
          description:
            'Send the amounts of the preview; if they are no longer right the answer is `amount_changed` (409). A declined payment switches nothing and answers 402. ' +
            'A repeated requestId gets the outcome of the first request.',
          params: SubscriptionParams,
          body: api.SwitchPlanBody,
          response: { 200: api.Subscription, ...chargeErrors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        const { subscriptionId } = req.params;
        await switchPlan(billing, { ...req.body, orgId: ctx.orgId, subscriptionId, byUserId: ctx.user.id, now: new Date() });
        return show(db, ctx.orgId, subscriptionId);
      },
    );

    app.delete(
      '/orgs/:orgId/subscriptions/:subscriptionId/plan-switch',
      { schema: { tags: ['subscriptions'], summary: 'Call off a switch that waits for the renewal', params: SubscriptionParams, response: { 200: api.Subscription, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        await db.withOrg(ctx.orgId, (tx) => cancelScheduledSwitch(tx, req.params.subscriptionId));
        return show(db, ctx.orgId, req.params.subscriptionId);
      },
    );

    app.post(
      '/orgs/:orgId/subscriptions/:subscriptionId/pay-back',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Pay back what a plan switch still owes a member',
          description: 'For `payBackDue`, after the provider has rejected the refund: tries it again, or records that the money was handed over.',
          params: SubscriptionParams,
          body: api.PayBackBody,
          response: { 200: api.Subscription, ...chargeErrors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'billing.manage');
        await payBackAgain(billing, ctx.orgId, req.params.subscriptionId, req.body.method);
        return show(db, ctx.orgId, req.params.subscriptionId);
      },
    );
  };

const memberSwitchRoutes =
  ({ db, auth, payments }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const billing = { db, payments };

    app.get(
      '/my/orgs/:orgId/subscriptions/:subscriptionId/plan-switch-preview',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'What changing my plan charges, and when',
          description:
            'For a plan with `membersMayChoose`, as far as the billing settings let members change plans. Only whoever pays for a membership can change its plan. ' +
            'At once, nothing is ever paid back and credits that were used stay used; `bookings` lists what has to be canceled first.',
          params: SubscriptionParams,
          querystring: api.PlanSwitchQuery,
          response: { 200: api.MemberPlanSwitchPreview, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => previewSwitch(tx, req.params.subscriptionId, req.query, new Date(), memberOf(ctx)));
      },
    );

    app.post(
      '/my/orgs/:orgId/subscriptions/:subscriptionId/plan-switch',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Change my plan, at once or when it renews',
          description:
            'Send the amount and credits of the preview; if they are no longer right the answer is `amount_changed` (409). A declined payment changes nothing and answers 402. ' +
            'A repeated requestId gets the outcome of the first request.',
          params: SubscriptionParams,
          body: api.MemberSwitchPlanBody,
          response: { 200: api.Subscription, ...chargeErrors, 429: api.ErrorResponse },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        if (req.body.payment?.type === 'manual') throw forbidden('Only staff can record a payment taken outside OpenJim');
        const { subscriptionId } = req.params;
        await switchPlan(billing, { ...req.body, expectedPayBackAmount: 0, orgId: ctx.orgId, subscriptionId, byUserId: ctx.user.id, member: memberOf(ctx), now: new Date() });
        return showManaged(db, ctx, subscriptionId);
      },
    );

    app.delete(
      '/my/orgs/:orgId/subscriptions/:subscriptionId/plan-switch',
      {
        schema: {
          tags: ['subscriptions'],
          summary: 'Withdraw a change of plan that waits for the renewal',
          description: 'Only one that a member planned. What the gym has planned is changed by the gym.',
          params: SubscriptionParams,
          response: { 200: api.Subscription, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        await db.withOrg(ctx.orgId, (tx) => cancelScheduledSwitch(tx, req.params.subscriptionId, memberOf(ctx)));
        return showManaged(db, ctx, req.params.subscriptionId);
      },
    );
  };

/** Holds, plan switches and the gym's rules for both. */
export const membershipChangeRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app, opts) => {
    for (const routes of [settingsRoutes, staffHoldRoutes, memberHoldRoutes, staffSwitchRoutes, memberSwitchRoutes]) await routes(deps)(app, opts);
  };
