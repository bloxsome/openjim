import { api, MERGE_FIELDS } from '@openjim/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { messages, messageTemplates } from '../../db/schema.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { requireCurrentPerson } from '../billing/person.js';
import { addSent, openConversation } from '../inbox/conversations.js';
import { leadContacted } from '../leads/pipeline.js';
import { toE164 } from './address.js';
import { COMMON_FIELDS, fieldsFor } from './catalogue.js';
import type { MessageRow, Outgoing } from './messenger.js';
import { preferenceRoutes, unsubscribeRoutes } from './preferences.routes.js';
import { smsSegments, type MergeData } from './render.js';
import { settingsRoutes } from './settings.routes.js';
import { checkContent, ownTemplate, templateRoutes } from './templates.routes.js';
import { providerWebhookRoutes } from './webhooks.routes.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const MessageParams = OrgParams.extend({ messageId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };

const toMessage = (m: MessageRow) => ({
  id: m.id,
  personId: m.personId,
  channel: m.channel,
  category: m.category,
  templateKey: m.templateKey,
  recipient: m.recipient,
  recipientName: m.recipientName,
  subject: m.subject,
  excerpt: m.sensitive ? null : m.bodyText.slice(0, 140),
  status: m.status,
  detail: m.detail,
  createdAt: m.createdAt.toISOString(),
  sendAfter: m.sendAfter.toISOString(),
  sentAt: m.sentAt?.toISOString() ?? null,
});

/** What previews and test messages say, so that every field shows something. */
const SAMPLE: MergeData = {};
for (const [field, { sample }] of Object.entries(MERGE_FIELDS)) {
  const [group, key] = field.split('.') as [string, string];
  (SAMPLE[group] ??= {})[key] = sample;
}

const tryOutRoutes =
  ({ db, auth, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      '/orgs/:orgId/messaging/preview',
      {
        schema: {
          tags: ['messaging'],
          summary: 'See a message as its recipient would, with sample values',
          params: OrgParams,
          body: api.PreviewMessageBody,
          response: { 200: api.MessagePreview, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        const { channel, category, subject, body } = req.body;
        checkContent(channel, subject, body, fieldsFor(req.body.templateKey, channel));
        const org = await db.withOrg(ctx.orgId, (tx) => messenger.orgContext(tx, ctx.orgId));
        const data = { ...SAMPLE, ...messenger.commonData(org, { firstName: 'Mia', lastName: 'Member' }) };
        const { subject: rendered, text, html } = messenger.compose(org, { channel, category, subject: subject ?? null, body }, data, 'preview');
        return { subject: rendered, text, html, smsSegments: channel === 'sms' ? smsSegments(text) : null };
      },
    );

    app.post(
      '/orgs/:orgId/messaging/test',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: {
          tags: ['messaging'],
          summary: 'Send a message to yourself to check it and the provider',
          params: OrgParams,
          body: api.TestMessageBody,
          response: { 202: api.Message, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const { channel, subject, body, to } = req.body;
        checkContent(channel, subject, body, fieldsFor(req.body.templateKey, channel));
        if (channel === 'sms' && !to) throw badRequest('Enter the phone number to send the test to');
        const row = await db.withOrg(ctx.orgId, async (tx) => {
          if (channel === 'sms') {
            const { settings } = await messenger.orgContext(tx, ctx.orgId);
            if (!toE164(to!, settings.countryCode)) throw badRequest('That does not look like a phone number');
          } else if (to && !z.email().safeParse(to).success) throw badRequest('That does not look like an email address');
          return messenger.enqueue(tx, ctx.orgId, {
            // Transactional whatever the template says: it goes to the person who asked for it.
            template: { channel, category: 'transactional', subject: channel === 'email' ? `[Test] ${subject}` : null, body },
            to: { address: to ?? ctx.user.email, name: ctx.user.name },
            data: SAMPLE,
            key: `test:${ctx.user.id}:${Date.now()}`,
            sentByUserId: ctx.user.id,
          });
        });
        return reply.code(202).send(toMessage(row!));
      },
    );
  };

const messageRoutes =
  ({ db, auth, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/messages',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Messages sent, newest first',
          params: OrgParams,
          querystring: api.ListMessagesQuery,
          response: { 200: z.array(api.Message), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        const { personId, broadcastId, automationId, channel, status, limit, offset } = req.query;
        const rows = await db.withOrg(ctx.orgId, (tx) =>
          tx
            .select()
            .from(messages)
            .where(
              and(
                personId ? eq(messages.personId, personId) : undefined,
                broadcastId ? eq(messages.broadcastId, broadcastId) : undefined,
                automationId ? eq(messages.automationId, automationId) : undefined,
                channel ? eq(messages.channel, channel) : undefined,
                status ? eq(messages.status, status) : undefined,
              ),
            )
            .orderBy(desc(messages.createdAt), desc(messages.id))
            .limit(limit)
            .offset(offset),
        );
        return rows.map(toMessage);
      },
    );

    app.get(
      '/orgs/:orgId/messages/:messageId',
      { schema: { tags: ['messaging'], summary: 'One message with its text', params: MessageParams, response: { 200: api.MessageDetail, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        const [row] = await db.withOrg(ctx.orgId, (tx) => tx.select().from(messages).where(eq(messages.id, req.params.messageId)));
        if (!row) throw notFound('Message not found');
        return { ...toMessage(row), bodyText: row.sensitive ? null : row.bodyText, bodyHtml: row.sensitive ? null : row.bodyHtml };
      },
    );

    app.post(
      '/orgs/:orgId/messages/:messageId/cancel',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Stop a message that has not gone out yet',
          params: MessageParams,
          response: { 200: api.Message, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.send');
        return db.withOrg(ctx.orgId, async (tx) => {
          const where = eq(messages.id, req.params.messageId);
          const [row] = await tx
            .update(messages)
            .set({ status: 'canceled', finishedAt: new Date() })
            .where(and(where, eq(messages.status, 'queued')))
            .returning();
          if (row) return toMessage(row);
          const [found] = await tx.select({ id: messages.id }).from(messages).where(where);
          throw found ? conflict('This message is no longer waiting to be sent') : notFound('Message not found');
        });
      },
    );

    app.post(
      '/orgs/:orgId/people/:personId/messages',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Send a message to one person',
          description: 'A message written for one person counts as transactional; one of the gym’s templates keeps its own category.',
          params: PersonParams,
          body: api.SendMessageBody,
          response: { 202: api.Message, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.send');
        const { requestId, ...asked } = req.body;
        const { templateId, message } = asked;
        const hash = requestHash(asked);
        if ((templateId === undefined) === (message === undefined)) throw badRequest('Send either templateId or message');
        let template: Outgoing['template'];
        if (message) {
          checkContent(message.channel, message.subject, message.body, COMMON_FIELDS);
          template = { channel: message.channel, category: 'transactional', subject: message.subject ?? null, body: message.body };
        } else template = { id: templateId! };
        const row = await db.withOrg(ctx.orgId, async (tx) => {
          const { personId } = req.params;
          await requireCurrentPerson(tx, personId);
          const key = `direct:${personId}:${requestId}`;
          // First, so that a repeated request still succeeds if its template has since been deleted.
          const [earlier] = await tx.select().from(messages).where(eq(messages.idempotencyKey, key));
          if (earlier) {
            assertSameRequest(earlier, hash);
            return earlier;
          }
          if (templateId) {
            const [own] = await tx.select({ id: messageTemplates.id }).from(messageTemplates).where(ownTemplate(templateId));
            if (!own) throw notFound('Template not found');
          }
          const queued = await messenger.enqueue(tx, ctx.orgId, { template, personId, key, requestHash: hash, sentByUserId: ctx.user.id });
          // Another one with this id may have been written a moment ago.
          assertSameRequest(queued!, hash);
          const conversation = await openConversation(tx, ctx.orgId, { personId });
          await addSent(tx, conversation, queued!);
          if (queued!.status !== 'skipped') await leadContacted(tx, personId, ctx.user.id);
          return queued;
        });
        return reply.code(202).send(toMessage(row!));
      },
    );
  };

export const messagingRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await app.register(settingsRoutes(deps));
    await app.register(templateRoutes(deps));
    await app.register(tryOutRoutes(deps));
    await app.register(messageRoutes(deps));
    await app.register(preferenceRoutes(deps));
    await app.register(unsubscribeRoutes(deps));
    await app.register(providerWebhookRoutes(deps));
  };
