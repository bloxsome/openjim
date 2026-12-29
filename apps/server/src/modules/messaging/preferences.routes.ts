import { api } from '@openjim/contracts';
import { and, eq, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Database, Tx } from '../../db/client.js';
import { messages, messageSuppressions, orgs, people } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { toE164 } from './address.js';
import type { Category, Channel, Messenger } from './messenger.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
// The message id is random and known only to its recipient and the gym, so
// it is all the proof an unsubscribe needs; nobody should have to sign in.
const UnsubscribeParams = z.object({ messageId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };
const memberErrors = { 404: api.ErrorResponse };

type Preferences = z.infer<typeof api.UpdateMessagePreferencesBody>;
const toConsents = (p: Preferences) => {
  const map: Array<[boolean | undefined, Channel, Category]> = [
    [p.marketingEmail, 'email', 'marketing'],
    [p.marketingSms, 'sms', 'marketing'],
    [p.serviceSms, 'sms', 'transactional'],
  ];
  return map.flatMap(([granted, channel, category]) => (granted === undefined ? [] : [{ channel, category, granted }]));
};

async function personMessaging(messenger: Messenger, tx: Tx, orgId: string, personId: string) {
  const [person] = await tx.select({ email: people.email, phone: people.phone }).from(people).where(eq(people.id, personId));
  if (!person) throw notFound('Person not found');
  const { settings } = await messenger.orgContext(tx, orgId);
  const phone = person.phone ? toE164(person.phone, settings.countryCode) : undefined;
  const mine = [
    ...(person.email ? [and(eq(messageSuppressions.channel, 'email'), eq(messageSuppressions.address, person.email.trim().toLowerCase()))] : []),
    ...(phone ? [and(eq(messageSuppressions.channel, 'sms'), eq(messageSuppressions.address, phone))] : []),
  ];
  const blocked = mine.length
    ? await tx
        .select({ channel: messageSuppressions.channel, address: messageSuppressions.address, reason: messageSuppressions.reason })
        .from(messageSuppressions)
        .where(or(...mine))
    : [];
  return { ...(await messenger.preferences(tx, orgId, personId)), blocked };
}

async function marketingMessage(db: Database, messageId: string) {
  const [row] = await db.system
    .select({ orgId: orgs.id, orgName: orgs.name, brandColor: orgs.brandColor, personId: messages.personId, channel: messages.channel })
    .from(messages)
    .innerJoin(orgs, eq(orgs.id, messages.orgId))
    .where(and(eq(messages.id, messageId), eq(messages.category, 'marketing')));
  // Notifications are never marketing.
  if (!row?.personId || row.channel === 'push') throw notFound('This link is not valid');
  return { ...row, channel: row.channel, personId: row.personId };
}

export const preferenceRoutes =
  ({ db, auth, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/people/:personId/messaging',
      {
        schema: {
          tags: ['messaging'],
          summary: 'What a person has agreed to receive, and blocked addresses',
          params: PersonParams,
          response: { 200: api.PersonMessaging, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.read');
        return db.withOrg(ctx.orgId, (tx) => personMessaging(messenger, tx, ctx.orgId, req.params.personId));
      },
    );

    app.patch(
      '/orgs/:orgId/people/:personId/messaging',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Record what a person told staff they want to receive',
          params: PersonParams,
          body: api.UpdateMessagePreferencesBody,
          response: { 200: api.PersonMessaging, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'people.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          await personMessaging(messenger, tx, ctx.orgId, req.params.personId);
          await messenger.setConsent(tx, ctx.orgId, req.params.personId, toConsents(req.body), 'staff', { byUserId: ctx.user.id });
          return personMessaging(messenger, tx, ctx.orgId, req.params.personId);
        });
      },
    );

    app.get(
      '/my/orgs/:orgId/message-preferences',
      { schema: { tags: ['my'], summary: 'What I receive from this gym', params: OrgParams, response: { 200: api.MessagePreferences, ...memberErrors } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, (tx) => messenger.preferences(tx, ctx.orgId, ctx.selfId));
      },
    );

    app.patch(
      '/my/orgs/:orgId/message-preferences',
      {
        schema: {
          tags: ['my'],
          summary: 'Change what I receive from this gym',
          params: OrgParams,
          body: api.UpdateMessagePreferencesBody,
          response: { 200: api.MessagePreferences, ...memberErrors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        return db.withOrg(ctx.orgId, async (tx) => {
          await messenger.setConsent(tx, ctx.orgId, ctx.selfId, toConsents(req.body), 'member', { byUserId: ctx.user.id });
          return messenger.preferences(tx, ctx.orgId, ctx.selfId);
        });
      },
    );
  };

export const unsubscribeRoutes =
  ({ db, config, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/public/unsubscribe/:messageId',
      {
        schema: {
          tags: ['public'],
          summary: 'What an unsubscribe link refers to. Changes nothing.',
          params: UnsubscribeParams,
          response: { 200: api.UnsubscribeInfo, 302: z.any(), 404: api.ErrorResponse },
        },
      },
      async (req, reply) => {
        // Mail apps that lack one-click unsubscribe open the header's address in a browser.
        if (req.headers.accept?.includes('text/html')) return reply.redirect(`${config.publicWebUrl}/unsubscribe?m=${req.params.messageId}`, 302);
        const m = await marketingMessage(db, req.params.messageId);
        const subscribed = await db.withOrg(m.orgId, (tx) => messenger.accepts(tx, m.orgId, m.personId, m.channel, 'marketing'));
        return { orgName: m.orgName, brandColor: m.brandColor, channel: m.channel, subscribed };
      },
    );

    await app.register(async (scope) => {
      const forms = scope.withTypeProvider<ZodTypeProvider>();
      // Mail providers post "List-Unsubscribe=One-Click" as a form (RFC 8058); the body carries nothing we need.
      forms.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, _body, done) => done(null));
      forms.post(
        '/public/unsubscribe/:messageId',
        {
          schema: { tags: ['public'], summary: 'Stop marketing on the link’s channel', params: UnsubscribeParams, response: { 200: api.UnsubscribeInfo, 404: api.ErrorResponse } },
        },
        async (req) => {
          const m = await marketingMessage(db, req.params.messageId);
          await db.withOrg(m.orgId, (tx) =>
            messenger.setConsent(tx, m.orgId, m.personId, [{ channel: m.channel, category: 'marketing', granted: false }], 'unsubscribe_link', { messageId: req.params.messageId }),
          );
          return { orgName: m.orgName, brandColor: m.brandColor, channel: m.channel, subscribed: false };
        },
      );
    });
  };
