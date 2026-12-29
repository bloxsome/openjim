import { api } from '@openjim/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { inviteEmail } from '../invites.routes.js';
import { getLead, leadSummary, listLeads, loadPerson, logActivity, timeline, updateLead } from './leads.service.js';
import { getLeadSettings, updateLeadSettings } from './settings.js';
import { assertTrial, bookTrial, inviteToTrial, trialView } from './trials.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

const pipelineRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/leads',
      {
        schema: {
          tags: ['leads'],
          summary: 'List leads',
          description: 'Without `stage`: every lead that is neither won nor lost. With `due`: everyone whose follow-up is due, whatever their stage.',
          params: OrgParams,
          querystring: api.ListLeadsQuery,
          response: { 200: z.array(api.Lead), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, (tx) => listLeads(tx, ctx.orgId, req.query));
      },
    );

    app.get(
      '/orgs/:orgId/leads/summary',
      {
        schema: {
          tags: ['leads'],
          summary: 'How many leads are in each stage, and how many follow-ups are due',
          params: OrgParams,
          querystring: api.LeadSummaryQuery,
          response: { 200: api.LeadSummary, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, (tx) => leadSummary(tx, ctx.orgId, req.query));
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId/lead',
      { schema: { tags: ['leads'], summary: "A person's lead details", params: PersonParams, response: { 200: api.Lead, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, (tx) => getLead(tx, req.params.personId));
      },
    );

    app.patch(
      '/orgs/:orgId/people/:personId/lead',
      {
        schema: {
          tags: ['leads'],
          summary: "Change a lead's stage, owner, source or next follow-up",
          description: 'A lead is won by becoming a member: sell them a plan or set their status to active.',
          params: PersonParams,
          body: api.UpdateLeadBody,
          response: { 200: api.Lead, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        return db.withOrg(ctx.orgId, (tx) => updateLead(tx, req.params.personId, req.body, ctx.user.id));
      },
    );

    app.get(
      '/orgs/:orgId/people/:personId/timeline',
      {
        schema: {
          tags: ['leads'],
          summary: 'What has happened with a person, newest first',
          description: 'Notes, calls, enquiries, stage changes, bookings, check-ins and, for staff who may read them, messages. The latest 100.',
          params: PersonParams,
          response: { 200: z.array(api.TimelineEntry), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, (tx) => timeline(tx, req.params.personId, { withMessages: ctx.permissions.has('message.read'), withInbox: ctx.permissions.has('inbox.read') }));
      },
    );

    app.post(
      '/orgs/:orgId/people/:personId/activities',
      {
        schema: {
          tags: ['leads'],
          summary: 'Log a note or a call',
          description: 'Logging a call moves a new lead to contacted.',
          params: PersonParams,
          body: api.LogActivityBody,
          response: { 201: api.Lead, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        const lead = await db.withOrg(ctx.orgId, async (tx) => {
          await logActivity(tx, req.params.personId, req.body, ctx.user.id);
          return getLead(tx, req.params.personId);
        });
        return reply.code(201).send(lead);
      },
    );
  };

const trialRoutes =
  ({ db, auth, config, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const trials = { config, messenger };

    app.get(
      '/orgs/:orgId/people/:personId/trial',
      {
        schema: {
          tags: ['leads'],
          summary: 'Where a person stands with their free trial, and the classes it can be used for',
          params: PersonParams,
          response: { 200: api.Trial, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        return db.withOrg(ctx.orgId, async (tx) => trialView(tx, await loadPerson(tx, req.params.personId), new Date()));
      },
    );

    app.post(
      '/orgs/:orgId/people/:personId/trial',
      {
        schema: {
          tags: ['leads'],
          summary: 'Book a class with the free trial for a lead',
          description:
            'The first booking starts the trial. Refused with `trial_off`, `trial_member`, `trial_used`, `trial_ended` or `class_full` (409), ' +
            '`no_membership` when the trial does not include the class, and `waiver_required` unless `signLater` is set (403).',
          params: PersonParams,
          body: api.StaffBookTrialBody,
          response: { 201: api.Lead, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'attendance.manage');
        const lead = await db.withOrg(ctx.orgId, async (tx) => {
          const person = await loadPerson(tx, req.params.personId);
          await bookTrial(tx, trials, { person, ...req.body, byUserId: ctx.user.id, now: new Date() });
          return getLead(tx, person.id);
        });
        return reply.code(201).send(lead);
      },
    );

    app.post(
      '/orgs/:orgId/people/:personId/trial-link',
      {
        schema: {
          tags: ['leads'],
          summary: 'Send a lead the link to book their free trial',
          description: 'Emails the link and returns it, so that staff can pass it on another way.',
          params: PersonParams,
          response: { 201: api.TrialLinkIssued, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        const issued = await db.withOrg(ctx.orgId, async (tx) => {
          const person = await loadPerson(tx, req.params.personId);
          const now = new Date();
          await assertTrial(tx, person, now);
          const { url, message } = await inviteToTrial(tx, trials, person, { now, sentByUserId: ctx.user.id });
          return { url, emailed: inviteEmail(message) };
        });
        return reply.code(201).send(issued);
      },
    );
  };

const settingsRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/lead-settings',
      { schema: { tags: ['leads'], summary: 'The enquiry form and free trials', params: OrgParams, response: { 200: api.LeadSettings, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'org.update');
        return db.withOrg(ctx.orgId, getLeadSettings);
      },
    );

    app.patch(
      '/orgs/:orgId/lead-settings',
      {
        schema: {
          tags: ['leads'],
          summary: 'Change the enquiry form and free trials',
          description: 'Trials people have already started keep the number of classes and the end date they began with.',
          params: OrgParams,
          body: api.UpdateLeadSettingsBody,
          response: { 200: api.LeadSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'org.update');
        return db.withOrg(ctx.orgId, (tx) => updateLeadSettings(tx, ctx.orgId, req.body));
      },
    );
  };

/** Leads for staff. */
export const leadRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await app.register(pipelineRoutes(deps));
    await app.register(trialRoutes(deps));
    await app.register(settingsRoutes(deps));
  };
