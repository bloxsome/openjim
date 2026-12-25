import { api } from '@openjim/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { getCoach } from './coaches.js';
import { addRate, closePeriod, correct, createPeriod, exportCsv, getPeriod, listPeriods, payReport, privateSide, removePeriod, removeRate, saveNotes, toPeriod } from './pay.js';

const OrgParams = z.object({ orgId: z.uuid() });
const CoachParams = OrgParams.extend({ userId: z.uuid() });
const PeriodParams = OrgParams.extend({ periodId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

const privateSideRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/coaches/:userId/private',
      { schema: { tags: ['pay'], summary: "A coach's pay rates and private notes", params: CoachParams, response: { 200: api.CoachPrivate, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          await getCoach(tx, req.params.userId);
          return privateSide(tx, ctx.orgId, req.params.userId);
        });
      },
    );

    app.put(
      '/orgs/:orgId/coaches/:userId/private/notes',
      {
        schema: { tags: ['pay'], summary: 'Write private notes about a coach', params: CoachParams, body: api.SaveCoachNotesBody, response: { 200: api.CoachPrivate, ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await getCoach(tx, req.params.userId);
          await saveNotes(tx, ctx.orgId, req.params.userId, req.body.notes);
          return privateSide(tx, ctx.orgId, req.params.userId);
        });
      },
    );

    app.post(
      '/orgs/:orgId/coaches/:userId/private/rates',
      {
        schema: {
          tags: ['pay'],
          summary: 'Add a pay rate from a date on',
          description: 'It replaces the earlier rate for the same role from that day. Rates cannot be edited, and none can start inside a closed period.',
          params: CoachParams,
          body: api.AddPayRateBody,
          response: { 201: api.CoachPrivate, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.manage');
        const result = await db.withOrg(ctx.orgId, async (tx) => {
          await getCoach(tx, req.params.userId);
          await addRate(tx, ctx.orgId, req.params.userId, req.body, ctx.user.id);
          return privateSide(tx, ctx.orgId, req.params.userId);
        });
        return reply.code(201).send(result);
      },
    );

    app.delete(
      '/orgs/:orgId/coaches/:userId/private/rates/:rateId',
      {
        schema: {
          tags: ['pay'],
          summary: 'Remove a rate no closed period has used',
          params: CoachParams.extend({ rateId: z.uuid() }),
          response: { 200: api.CoachPrivate, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await removeRate(tx, ctx.orgId, req.params.userId, req.params.rateId);
          return privateSide(tx, ctx.orgId, req.params.userId);
        });
      },
    );
  };

const periodRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/pay-periods',
      { schema: { tags: ['pay'], summary: 'Pay periods, latest first', params: OrgParams, response: { 200: z.array(api.PayPeriod), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.read');
        return (await db.withOrg(ctx.orgId, listPeriods)).map(toPeriod);
      },
    );

    app.post(
      '/orgs/:orgId/pay-periods',
      {
        schema: {
          tags: ['pay'],
          summary: 'Start a pay period',
          description: 'First and last day included, at most 92 days. Periods cannot overlap.',
          params: OrgParams,
          body: api.CreatePayPeriodBody,
          response: { 201: api.PayPeriod, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.manage');
        const period = await db.withOrg(ctx.orgId, (tx) => createPeriod(tx, ctx.orgId, req.body));
        return reply.code(201).send(toPeriod(period));
      },
    );

    app.get(
      '/orgs/:orgId/pay-periods/:periodId',
      {
        schema: {
          tags: ['pay'],
          summary: 'Hours and pay of a period, class by class',
          description: 'An open period is worked out from the schedule and today’s rates each time, counting classes that are over. A closed one never changes.',
          params: PeriodParams,
          response: { 200: api.PayReport, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.read');
        return db.withOrg(ctx.orgId, async (tx) => payReport(tx, await getPeriod(tx, req.params.periodId), new Date()));
      },
    );

    app.delete(
      '/orgs/:orgId/pay-periods/:periodId',
      {
        schema: { tags: ['pay'], summary: 'Remove an open period without corrections', params: PeriodParams, response: { 204: z.null(), ...errors } },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.manage');
        await db.withOrg(ctx.orgId, (tx) => removePeriod(tx, ctx.orgId, req.params.periodId));
        return reply.code(204).send(null);
      },
    );

    app.post(
      '/orgs/:orgId/pay-periods/:periodId/corrections',
      {
        schema: {
          tags: ['pay'],
          summary: "Add to or take from a coach's hours or pay, with a reason",
          description: 'Corrections stay on record. To undo one, enter its opposite.',
          params: PeriodParams,
          body: api.AddPayCorrectionBody,
          response: { 201: api.PayReport, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.manage');
        const report = await db.withOrg(ctx.orgId, async (tx) => {
          await correct(tx, ctx.orgId, req.params.periodId, req.body, ctx.user.id);
          return payReport(tx, await getPeriod(tx, req.params.periodId), new Date());
        });
        return reply.code(201).send(report);
      },
    );

    app.post(
      '/orgs/:orgId/pay-periods/:periodId/close',
      {
        schema: {
          tags: ['pay'],
          summary: 'Close a period for good',
          description: 'Fixes every line as it is now. Possible once the last day is over. It cannot be opened again: later corrections go into the next period.',
          params: PeriodParams,
          body: api.ClosePayPeriodBody,
          response: { 200: api.PayReport, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.manage');
        const now = new Date();
        return db.withOrg(ctx.orgId, async (tx) => {
          await closePeriod(tx, ctx.orgId, req.params.periodId, { ...req.body, byUserId: ctx.user.id }, now);
          return payReport(tx, await getPeriod(tx, req.params.periodId), now);
        });
      },
    );

    app.get(
      '/orgs/:orgId/pay-periods/:periodId/export.csv',
      {
        schema: {
          tags: ['pay'],
          summary: 'Download a period as CSV',
          description: '`classes`: one row per class and correction. `coaches`: one row per coach. Both add up to the same totals.',
          params: PeriodParams,
          querystring: z.object({ view: z.enum(['classes', 'coaches']).default('classes') }),
          response: { 200: z.string().describe('text/csv'), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'payroll.read');
        const report = await db.withOrg(ctx.orgId, async (tx) => payReport(tx, await getPeriod(tx, req.params.periodId), new Date()));
        const { startsOn, endsOn, closedAt } = report.period;
        return reply
          .type('text/csv; charset=utf-8')
          .header('content-disposition', `attachment; filename="pay-${req.query.view}-${startsOn}-to-${endsOn}${closedAt ? '' : '-draft'}.csv"`)
          .send(exportCsv(report, req.query.view));
      },
    );
  };

/** Everything here needs payroll.read, and payroll.manage to change. A coach has no access even to their own private side. */
export const payRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await app.register(privateSideRoutes(deps));
    await app.register(periodRoutes(deps));
  };
