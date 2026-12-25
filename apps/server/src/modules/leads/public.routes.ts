import { api } from '@openjim/contracts';
import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Config } from '../../config.js';
import type { Database, Tx } from '../../db/client.js';
import { leadSettings, orgs } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { sign } from '../documents.routes.js';
import { issueFormToken, MIN_FORM_SECONDS, receiveEnquiry } from './enquiries.js';
import type { PersonRow } from './pipeline.js';
import { trialPlan } from './settings.js';
import { bookTrial, cancelTrialBooking, findLink, leadOfLink, trialView } from './trials.js';

const SlugParams = z.object({ slug: z.string().min(1).max(200) });
const errors = { 400: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse, 429: api.ErrorResponse };
const trialErrors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };

const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });
const limits = (config: Config) => ({
  send: limit(config.authRateLimitPerMinute),
  // Showing the form costs nothing, and a whole gym can share one address.
  read: limit(config.authRateLimitPerMinute * 6),
});

/** The gym's form, if it is open. A closed form and an unknown gym look the same. */
async function openForm(db: Database, slug: string) {
  const [row] = await db.system
    .select({ org: { id: orgs.id, name: orgs.name, slug: orgs.slug }, settings: leadSettings })
    .from(orgs)
    .innerJoin(leadSettings, eq(leadSettings.orgId, orgs.id))
    .where(eq(orgs.slug, slug));
  return row?.settings.formEnabled ? row : undefined;
}

const enquiryFormRoutes =
  ({ db, config, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { send: sendLimit, read: readLimit } = limits(config);

    /** Lets a gym's own website use these two endpoints from its pages. No cookies are involved, so none are allowed. */
    const allowOwnSites = async (req: FastifyRequest, reply: FastifyReply) => {
      reply.header('vary', 'Origin');
      const { origin } = req.headers;
      if (!origin) return;
      // Runs before the address is checked, so the slug is read with the same rules here.
      const params = SlugParams.safeParse(req.params);
      const form = params.success ? await openForm(db, params.data.slug) : undefined;
      if (form?.settings.embedOrigins.includes(origin)) reply.header('access-control-allow-origin', origin);
    };

    for (const path of ['/public/orgs/:slug/enquiry-form', '/public/orgs/:slug/enquiries']) {
      app.options(path, { config: readLimit, onRequest: allowOwnSites, schema: { hide: true, params: SlugParams } }, async (_req, reply) =>
        reply
          .headers({ 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' })
          .code(204)
          .send(),
      );
    }

    app.get(
      '/public/orgs/:slug/enquiry-form',
      {
        config: readLimit,
        onRequest: allowOwnSites,
        schema: {
          tags: ['public'],
          summary: "A gym's enquiry form",
          description:
            'What a form of your own needs: which fields to show, and a `token` to send back with the enquiry. ' +
            'Pages on the websites listed in the lead settings may call this from the browser.',
          params: SlugParams,
          response: { 200: api.EnquiryForm, ...errors },
        },
      },
      async (req, reply) => {
        const form = await openForm(db, req.params.slug);
        if (!form) throw notFound('This gym has no enquiry form');
        const { org, settings } = form;
        const plan = await db.withOrg(org.id, trialPlan);
        reply.header('cache-control', 'no-store');
        return {
          gym: { name: org.name, slug: org.slug },
          phone: settings.phoneField,
          message: settings.messageField,
          trial: plan?.active ?? false,
          embedOrigins: settings.embedOrigins,
          token: issueFormToken(settings.formSecret, new Date()),
          minSeconds: MIN_FORM_SECONDS,
        };
      },
    );

    app.post(
      '/public/orgs/:slug/enquiries',
      {
        config: sendLimit,
        onRequest: allowOwnSites,
        schema: {
          tags: ['public'],
          summary: 'Send an enquiry',
          description:
            'Adds a lead, or a note for staff on the profile that already has this email address, which is otherwise left alone. ' +
            'The answer is the same in both cases. Sending a token twice counts once. Leave `website` empty and hidden: it is there to catch bots. ' +
            'Refused with `form_too_fast` or `form_expired` (409) when the token is too new or a day old.',
          params: SlugParams,
          body: api.EnquiryBody,
          response: { 202: api.EnquiryReceived, ...errors },
        },
      },
      async (req, reply) => {
        const form = await openForm(db, req.params.slug);
        if (!form) throw notFound('This gym has no enquiry form');
        await db.withOrg(form.org.id, (tx) => receiveEnquiry(tx, messenger, form.org.id, req.body, new Date()));
        return reply.code(202).send({ received: true as const });
      },
    );
  };

/** The trial a link leads to, as it stands after `act`. */
async function trialBehindLink(db: Database, token: string, act?: (tx: Tx, person: PersonRow, now: Date) => Promise<unknown>) {
  const { orgId, personId } = await findLink(db.system, token);
  return db.withOrg(orgId, async (tx) => {
    const now = new Date();
    const person = await leadOfLink(tx, personId);
    await act?.(tx, person, now);
    return trialView(tx, person, now);
  });
}

// Links are sent in the body of a POST, also to read, so that they stay out of access logs.
const trialLinkRoutes =
  ({ db, config, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const { send: sendLimit, read: readLimit } = limits(config);

    const withTrial = trialBehindLink.bind(null, db);

    app.post(
      '/public/trial/lookup',
      {
        config: readLimit,
        schema: { tags: ['public'], summary: 'The free trial behind a link', body: api.TrialLinkBody, response: { 200: api.Trial, ...trialErrors } },
      },
      (req) => withTrial(req.body.token),
    );

    app.post(
      '/public/trial/bookings',
      {
        config: sendLimit,
        schema: {
          tags: ['public'],
          summary: 'Book a class with a free trial',
          description:
            'Required documents must be signed first (`waiver_required`, 403). Refused with `trial_off`, `trial_used`, `trial_ended` or `class_full` (409).',
          body: api.BookTrialBody,
          response: { 200: api.Trial, ...trialErrors },
        },
      },
      (req) =>
        withTrial(req.body.token, (tx, person, now) =>
          bookTrial(tx, { config, messenger }, { person, sessionId: req.body.sessionId, byUserId: null, signLater: false, now }),
        ),
    );

    app.post(
      '/public/trial/cancellations',
      {
        config: sendLimit,
        schema: {
          tags: ['public'],
          summary: 'Cancel a class booked with a free trial',
          description: 'The class can be booked again while the trial lasts.',
          body: api.CancelTrialBody,
          response: { 200: api.Trial, ...trialErrors },
        },
      },
      (req) => withTrial(req.body.token, (tx, person, now) => cancelTrialBooking(tx, person, req.body.reservationId, now)),
    );

    app.post(
      '/public/trial/signatures',
      {
        config: sendLimit,
        schema: { tags: ['public'], summary: 'Sign a document before a free trial', body: api.SignTrialBody, response: { 200: api.Trial, ...trialErrors } },
      },
      (req) =>
        withTrial(req.body.token, (tx, person) => {
          const { documentId, version, signedName } = req.body;
          return sign(tx, { orgId: person.orgId, documentId, personId: person.id, version, signedName, signedByUserId: null, req });
        }),
    );
  };

/** What people reach without an account: the enquiry form, and a free trial through the link sent to them. */
export const publicLeadRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await app.register(enquiryFormRoutes(deps));
    await app.register(trialLinkRoutes(deps));
  };
