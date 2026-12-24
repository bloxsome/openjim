import { api, REPORT_KEYS, REPORTS, type ReportKey } from '@openjim/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { toCsv } from './csv.js';
import { reports } from './index.js';
import { openReport, overviewTiles } from './overview.js';
import { previousRange } from './range.js';
import { isReportAllowed, tilesOf, today, type ReportContext, type Section } from './report.js';
import { getSummary, setSummary } from './summaries.js';

const OrgParams = z.object({ orgId: z.uuid() });
const ReportParams = OrgParams.extend({ report: z.enum(REPORT_KEYS) });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };

const frame = (ctx: ReportContext) => ({ range: ctx.range, previous: previousRange(ctx.range), timezone: ctx.zone, partial: ctx.range.to === today(ctx) });

export const reportRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    /** The caller, who may see at least one report. */
    async function readerContext(req: FastifyRequest, orgId: string) {
      const ctx = await auth.orgContext(req, orgId);
      if (!REPORT_KEYS.some((key) => isReportAllowed(key, (p) => ctx.permissions.has(p)))) throw forbidden();
      return ctx;
    }

    async function withReport<T>(req: FastifyRequest, orgId: string, report: ReportKey, query: z.infer<typeof api.ReportQuery>, read: (ctx: ReportContext) => Promise<T>): Promise<T> {
      const caller = await auth.orgContext(req, orgId, REPORTS[report].permission);
      if (query.locationId && !REPORTS[report].byLocation) throw badRequest('This report cannot be split by location');
      return db.withOrg(orgId, async (tx) => read(await openReport(tx, orgId, query, (p) => caller.permissions.has(p), new Date())));
    }

    app.get(
      '/orgs/:orgId/reports/overview',
      {
        schema: {
          tags: ['reports'],
          summary: 'The main figures of every report you may see',
          params: OrgParams,
          querystring: api.ReportQuery.pick({ period: true, from: true, to: true }),
          response: { 200: api.ReportOverview, ...errors },
        },
      },
      async (req) => {
        const caller = await readerContext(req, req.params.orgId);
        return db.withOrg(caller.orgId, async (tx) => {
          const ctx = await openReport(tx, caller.orgId, req.query, (p) => caller.permissions.has(p), new Date());
          return { ...frame(ctx), tiles: await overviewTiles(ctx) };
        });
      },
    );

    app.get(
      '/orgs/:orgId/reports/:report',
      {
        schema: {
          tags: ['reports'],
          summary: 'A report: its main figures and its tables, with the definition of every figure',
          description: 'Dates are on the calendar of the gym’s time zone. Without a period or dates, the last 30 days.',
          params: ReportParams,
          querystring: api.ReportQuery,
          response: { 200: api.Report, ...errors },
        },
      },
      async (req) => {
        const key = req.params.report;
        return withReport(req, req.params.orgId, key, req.query, async (ctx) => {
          const sections: Section[] = [];
          for (const [name, build] of Object.entries(reports[key].sections)) {
            const section = await build(ctx);
            if (section) sections.push({ key: name, ...section });
          }
          return { report: key, title: REPORTS[key].title, ...frame(ctx), bucket: ctx.bucket, tiles: await tilesOf(reports[key], ctx), sections };
        });
      },
    );

    app.get(
      '/orgs/:orgId/reports/:report/csv',
      {
        schema: {
          tags: ['reports'],
          summary: 'One table of a report as a CSV file',
          params: ReportParams,
          querystring: api.ReportQuery.extend({ section: z.string().max(40) }),
          response: { 200: { description: 'The file', content: { 'text/csv': { schema: z.string() } } }, ...errors },
        },
      },
      async (req, reply) => {
        const { section: name, ...query } = req.query;
        const { report } = req.params;
        const file = await withReport(req, req.params.orgId, report, query, async (ctx) => {
          const { sections } = reports[report];
          const section = Object.hasOwn(sections, name) ? await sections[name]!(ctx) : undefined;
          if (!section) throw notFound('This report has no such table, or your role does not let you see it');
          return { body: toCsv(section), name: `${report}-${name.replaceAll('_', '-')}-${ctx.range.from}-to-${ctx.range.to}.csv` };
        });
        return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${file.name}"`).header('cache-control', 'no-store').send(file.body);
      },
    );

    app.get(
      '/orgs/:orgId/report-summary',
      { schema: { tags: ['reports'], summary: 'How often you get the main figures by email', params: OrgParams, response: { 200: api.ReportSummary, ...errors } } },
      async (req) => {
        const caller = await readerContext(req, req.params.orgId);
        return { frequency: await db.withOrg(caller.orgId, (tx) => getSummary(tx, caller.user.id)) };
      },
    );

    app.put(
      '/orgs/:orgId/report-summary',
      {
        schema: {
          tags: ['reports'],
          summary: 'Choose how often you get the main figures by email',
          description: 'Weekly summaries go out on Monday morning, monthly ones on the first of the month, in the gym’s time zone. The first one covers the week or month running now.',
          params: OrgParams,
          body: api.ReportSummary,
          response: { 200: api.ReportSummary, ...errors },
        },
      },
      async (req) => {
        const caller = await readerContext(req, req.params.orgId);
        await db.withOrg(caller.orgId, (tx) => setSummary(tx, caller.orgId, caller.user.id, req.body.frequency, new Date()));
        return req.body;
      },
    );
  };
