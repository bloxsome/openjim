import { api, MERGE_FIELDS } from '@openjim/contracts';
import { WebhookVerificationError, type DeliveryEvent, type EmailProvider, type SmsEvent, type SmsProvider } from '@openjim/provider-kit';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { automations, messages, messageSuppressions, messageTemplates, orgMessagingSettings, orgs, people } from '../../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { leadContacted } from '../leads/pipeline.js';
import { toE164 } from './address.js';
import { COMMON_FIELDS, PRIVATE_FIELDS, SYSTEM_TEMPLATES, wordingOf, type SystemTemplate } from './catalogue.js';
import { SKIP, type Category, type Channel, type MessageContent, type MessageRow } from './messenger.js';
import { fieldsIn, misplacedField, smsSegments, type MergeData } from './render.js';

const OrgParams = z.object({ orgId: z.uuid() });
const PersonParams = OrgParams.extend({ personId: z.uuid() });
const ChannelParams = OrgParams.extend({ channel: api.MessageChannel });
const MessageParams = OrgParams.extend({ messageId: z.uuid() });
/** A built-in template's key, or the id of one of the gym's own. */
const TemplateParams = OrgParams.extend({ template: z.string().min(1).max(80) });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };
const memberErrors = { 404: api.ErrorResponse };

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

type TemplateRow = typeof messageTemplates.$inferSelect;

const builtInView = (t: SystemTemplate, row: TemplateRow | undefined, wording = wordingOf(t, row)) => ({
  id: row?.id ?? null,
  key: t.key,
  name: t.name,
  description: t.description,
  channel: t.channel,
  category: t.category,
  ...wording,
  enabled: t.locked === true || (row?.enabled ?? t.enabledByDefault),
  locked: t.locked === true,
  customized: wording.body !== t.body || (wording.subject ?? undefined) !== t.subject,
  fields: [...COMMON_FIELDS, ...t.fields],
});

const ownView = (row: TemplateRow) => ({
  id: row.id,
  key: null,
  name: row.name,
  description: null,
  channel: row.channel,
  category: row.category,
  subject: row.subject,
  body: row.body,
  enabled: row.enabled,
  locked: false,
  customized: false,
  fields: COMMON_FIELDS,
});

/** Refuse a text that would go out with a hole in it, or give away what is meant for its recipient alone. */
export function checkContent(channel: Channel, subject: string | null | undefined, body: string, fields: readonly string[]): void {
  if (channel === 'email' && !subject?.trim()) throw badRequest('An email needs a subject');
  if (channel === 'sms' && body.length > 1000) throw badRequest('A text message can be at most 1000 characters');
  const unknown = fieldsIn(subject, body).filter((f) => !fields.includes(f));
  if (unknown.length) throw badRequest(`Unknown merge field${unknown.length > 1 ? 's' : ''}: ${unknown.map((f) => `{{${f}}}`).join(', ')}`);
  const misplaced = misplacedField(subject, body, PRIVATE_FIELDS);
  if (!misplaced) return;
  if (fieldsIn(subject).includes(misplaced)) throw badRequest(`{{${misplaced}}} cannot be in the subject. Put it in the message`);
  const asLink = misplaced === 'link.url' ? ', or as the whole address of a link: [Open]({{link.url}})' : '';
  throw badRequest(`{{${misplaced}}} must stand on its own, with a space or a new line before and after it${asLink}`);
}

/** What previews and test messages say, so that every field shows something. */
const SAMPLE: MergeData = {};
for (const [field, { sample }] of Object.entries(MERGE_FIELDS)) {
  const [group, key] = field.split('.') as [string, string];
  (SAMPLE[group] ??= {})[key] = sample;
}

export const messagingRoutes =
  ({ db, auth, config, credentials, messaging, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const provider = (channel: Channel, id: string): EmailProvider | SmsProvider | undefined =>
      channel === 'email' ? messaging.email(id) : messaging.sms(id);

    // Settings and providers -------------------------------------------------

    async function settingsView(tx: Tx, orgId: string) {
      const org = await messenger.orgContext(tx, orgId);
      const s = org.settings;
      const status = (channel: Channel) => {
        const own = channel === 'email' ? s.emailProvider : s.smsProvider;
        const sender = messenger.senderFor(channel, org);
        const missing = !sender
          ? SKIP.noProvider
          : sender.account.orgId === null && !config.systemSender.allowsMarketing
            ? SKIP.noMarketing
            : channel === 'email' && !s.postalAddress
              ? SKIP.noPostalAddress
              : null;
        return {
          provider: own,
          ready: sender !== undefined,
          marketingReady: missing === null,
          marketingDetail: missing,
          webhookUrl: own ? messenger.webhookUrl({ id: own, channel }, { orgId }) : null,
        };
      };
      return {
        emailFrom: s.emailFrom, senderName: s.senderName, replyTo: s.replyTo, postalAddress: s.postalAddress,
        quietStart: s.quietStart, quietEnd: s.quietEnd, countryCode: s.countryCode,
        email: status('email'), sms: status('sms'),
      };
    }

    const saveSettings = (tx: Tx, orgId: string, changes: Partial<typeof orgMessagingSettings.$inferInsert>) =>
      tx
        .insert(orgMessagingSettings)
        .values({ orgId, ...changes })
        .onConflictDoUpdate({ target: orgMessagingSettings.orgId, set: { ...changes, updatedAt: sql`now()` } });

    app.get(
      '/orgs/:orgId/messaging',
      { schema: { tags: ['messaging'], summary: 'How this gym sends email and texts', params: OrgParams, response: { 200: api.MessagingSettings, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        return db.withOrg(ctx.orgId, (tx) => settingsView(tx, ctx.orgId));
      },
    );

    app.patch(
      '/orgs/:orgId/messaging',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Change sender details and quiet hours',
          params: OrgParams,
          body: api.UpdateMessagingSettingsBody,
          response: { 200: api.MessagingSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        return db.withOrg(ctx.orgId, async (tx) => {
          const changes = Object.fromEntries(Object.entries(req.body).filter(([, v]) => v !== undefined));
          const { settings } = await messenger.orgContext(tx, ctx.orgId);
          if (settings.emailProvider && changes.emailFrom === null) throw badRequest('Your own email account needs a "from" address');
          await saveSettings(tx, ctx.orgId, changes);
          return settingsView(tx, ctx.orgId);
        });
      },
    );

    app.get(
      '/orgs/:orgId/messaging/providers',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Email and SMS providers installed on this server',
          params: OrgParams,
          response: { 200: z.array(api.MessagingProviderInfo), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        return Promise.all(
          [...messaging.list('email'), ...messaging.list('sms')].map(async (p) => {
            const fields = [...(p.credentialFields ?? [])];
            return {
              id: p.id,
              displayName: p.displayName,
              channel: p.channel,
              credentialFields: fields,
              connected: fields.length === 0 || (await credentials.has(ctx.orgId, p.id)),
              connectable: fields.length === 0 || credentials.available,
              webhookUrl: messenger.webhookUrl(p, { orgId: ctx.orgId }),
            };
          }),
        );
      },
    );

    app.put(
      '/orgs/:orgId/messaging/providers/:channel',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Choose whose account sends email or texts',
          description: 'Only an owner can change the email account.',
          params: ChannelParams,
          body: api.SetMessagingProviderBody,
          response: { 200: api.MessagingSettings, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const { channel } = req.params;
        // Whoever holds the account can read what goes through it, such as links that let staff in.
        if (channel === 'email' && !ctx.isOwner) throw forbidden('Only an owner can change the email account, because links to sign in go through it');
        const adapter = req.body.provider === null ? undefined : provider(channel, req.body.provider);
        if (req.body.provider !== null && !adapter) throw badRequest(`"${req.body.provider}" is not installed on this server`);
        if (adapter) {
          if (channel === 'email') {
            const org = await db.withOrg(ctx.orgId, (tx) => messenger.orgContext(tx, ctx.orgId));
            if (!org.settings.emailFrom) throw badRequest('Set the "from" address first');
          }
          await credentials.connect(ctx.orgId, adapter, req.body.credentials);
        }
        return db.withOrg(ctx.orgId, async (tx) => {
          await saveSettings(tx, ctx.orgId, channel === 'email' ? { emailProvider: adapter?.id ?? null } : { smsProvider: adapter?.id ?? null });
          return settingsView(tx, ctx.orgId);
        });
      },
    );

    // Templates ----------------------------------------------------------------

    const visibleBuiltIns = [...SYSTEM_TEMPLATES.values()].filter((t) => !t.account);

    app.get(
      '/orgs/:orgId/message-templates',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Built-in messages and the gym’s own templates',
          params: OrgParams,
          response: { 200: z.array(api.MessageTemplate), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        const rows = await db.withOrg(ctx.orgId, (tx) => tx.select().from(messageTemplates).orderBy(messageTemplates.name));
        return [
          ...visibleBuiltIns.map((t) => builtInView(t, rows.find((r) => r.key === t.key))),
          ...rows.filter((r) => r.key === null).map(ownView),
        ];
      },
    );

    app.post(
      '/orgs/:orgId/message-templates',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Create a template',
          params: OrgParams,
          body: api.CreateTemplateBody,
          response: { 201: api.MessageTemplate, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const { name, channel, category, subject, body } = req.body;
        checkContent(channel, subject, body, COMMON_FIELDS);
        const [row] = await db.withOrg(ctx.orgId, (tx) =>
          tx.insert(messageTemplates).values({ orgId: ctx.orgId, name, channel, category, subject: channel === 'email' ? subject! : null, body }).returning(),
        );
        return reply.code(201).send(ownView(row!));
      },
    );

    const ownTemplate = (id: string) => {
      if (!z.uuid().safeParse(id).success) throw notFound('Template not found');
      return and(eq(messageTemplates.id, id), isNull(messageTemplates.key));
    };

    app.patch(
      '/orgs/:orgId/message-templates/:template',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Change a template’s text, or switch it on or off',
          description: 'Address a built-in template by its key and one of the gym’s own by its id.',
          params: TemplateParams,
          body: api.UpdateTemplateBody,
          response: { 200: api.MessageTemplate, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const { name, subject, body, enabled } = req.body;
        const builtIn = visibleBuiltIns.find((t) => t.key === req.params.template);
        return db.withOrg(ctx.orgId, async (tx) => {
          if (builtIn) {
            if (enabled === false && builtIn.locked) throw badRequest('This message cannot be switched off: people could not sign in without it');
            const [row] = await tx.select().from(messageTemplates).where(eq(messageTemplates.key, builtIn.key));
            const current = wordingOf(builtIn, row);
            const next = {
              subject: builtIn.channel === 'email' ? (subject ?? current.subject) : null,
              body: body ?? current.body,
              enabled: enabled ?? row?.enabled ?? builtIn.enabledByDefault,
            };
            checkContent(builtIn.channel, next.subject, next.body, [...COMMON_FIELDS, ...builtIn.fields]);
            if (builtIn.locked && !fieldsIn(next.body).includes('link.url')) throw badRequest('This message must contain {{link.url}}');
            const [saved] = await tx
              .insert(messageTemplates)
              .values({ orgId: ctx.orgId, key: builtIn.key, name: builtIn.name, channel: builtIn.channel, category: builtIn.category, ...next })
              .onConflictDoUpdate({ target: [messageTemplates.orgId, messageTemplates.key], set: { ...next, updatedAt: sql`now()` } })
              .returning();
            return builtInView(builtIn, saved);
          }
          const [row] = await tx.select().from(messageTemplates).where(ownTemplate(req.params.template)).for('update');
          if (!row) throw notFound('Template not found');
          const next = {
            name: name ?? row.name,
            subject: row.channel === 'email' ? (subject ?? row.subject) : null,
            body: body ?? row.body,
            enabled: enabled ?? row.enabled,
          };
          checkContent(row.channel, next.subject, next.body, COMMON_FIELDS);
          const [saved] = await tx.update(messageTemplates).set({ ...next, updatedAt: new Date() }).where(eq(messageTemplates.id, row.id)).returning();
          return ownView(saved!);
        });
      },
    );

    app.delete(
      '/orgs/:orgId/message-templates/:template',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Delete a template, or put a built-in one back to its original text',
          params: TemplateParams,
          response: { 204: z.null(), 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const builtIn = visibleBuiltIns.find((t) => t.key === req.params.template);
        await db.withOrg(ctx.orgId, async (tx) => {
          if (builtIn) {
            // Only the text goes back: a message the gym switched off must not start going out again.
            await tx
              .update(messageTemplates)
              .set({ subject: builtIn.subject ?? null, body: builtIn.body, updatedAt: new Date() })
              .where(eq(messageTemplates.key, builtIn.key));
            return;
          }
          const gone = await tx
            .delete(messageTemplates)
            .where(ownTemplate(req.params.template))
            .returning({ id: messageTemplates.id });
          if (!gone.length) throw notFound('Template not found');
          // Asked after the delete has locked the template, so an automation being saved with it at this moment is seen.
          const using = await tx
            .select({ name: automations.name })
            .from(automations)
            .where(sql`${automations.steps} @> ${JSON.stringify([{ templateId: gone[0]!.id }])}::jsonb`);
          if (using.length) throw conflict(`This template is used by ${using.map((a) => `“${a.name}”`).join(', ')}. Choose another one there first.`);
        });
        return reply.code(204).send(null);
      },
    );

    const fieldsOf = (key: string | undefined) => [...COMMON_FIELDS, ...(visibleBuiltIns.find((t) => t.key === key)?.fields ?? [])];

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
        checkContent(channel, subject, body, fieldsOf(req.body.templateKey));
        const org = await db.withOrg(ctx.orgId, (tx) => messenger.orgContext(tx, ctx.orgId));
        const data = { ...SAMPLE, ...messenger.commonData(org, { firstName: 'Mia', lastName: 'Member' }, undefined) };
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
        checkContent(channel, subject, body, fieldsOf(req.body.templateKey));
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

    // Log and direct messages --------------------------------------------------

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
          response: { 202: api.Message, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.send');
        const { requestId, templateId, message } = req.body;
        if ((templateId === undefined) === (message === undefined)) throw badRequest('Send either templateId or message');
        let template: { id: string } | MessageContent;
        if (message) {
          checkContent(message.channel, message.subject, message.body, COMMON_FIELDS);
          template = { channel: message.channel, category: 'transactional', subject: message.subject ?? null, body: message.body };
        } else template = { id: templateId! };
        const row = await db.withOrg(ctx.orgId, async (tx) => {
          const [person] = await tx.select({ id: people.id }).from(people).where(eq(people.id, req.params.personId));
          if (!person) throw notFound('Person not found');
          if (templateId) {
            const [own] = await tx.select({ id: messageTemplates.id }).from(messageTemplates).where(ownTemplate(templateId));
            if (!own) throw notFound('Template not found');
          }
          const row = await messenger.enqueue(tx, ctx.orgId, { template, personId: person.id, key: `direct:${person.id}:${requestId}`, sentByUserId: ctx.user.id });
          if (row!.status !== 'skipped') await leadContacted(tx, person.id, ctx.user.id);
          return row;
        });
        return reply.code(202).send(toMessage(row!));
      },
    );

    // Preferences --------------------------------------------------------------

    type Preferences = z.infer<typeof api.UpdateMessagePreferencesBody>;
    const toConsents = (p: Preferences) => {
      const map: Array<[boolean | undefined, Channel, Category]> = [
        [p.marketingEmail, 'email', 'marketing'],
        [p.marketingSms, 'sms', 'marketing'],
        [p.serviceSms, 'sms', 'transactional'],
      ];
      return map.flatMap(([granted, channel, category]) => (granted === undefined ? [] : [{ channel, category, granted }]));
    };

    async function personMessaging(tx: Tx, orgId: string, personId: string) {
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
        return db.withOrg(ctx.orgId, (tx) => personMessaging(tx, ctx.orgId, req.params.personId));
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
          await personMessaging(tx, ctx.orgId, req.params.personId);
          await messenger.setConsent(tx, ctx.orgId, req.params.personId, toConsents(req.body), 'staff', { byUserId: ctx.user.id });
          return personMessaging(tx, ctx.orgId, req.params.personId);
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

    // Unsubscribe links --------------------------------------------------------

    // The message id is random and known only to its recipient and the gym, so
    // it is all the proof an unsubscribe needs; nobody should have to sign in.
    const UnsubscribeParams = z.object({ messageId: z.uuid() });

    async function marketingMessage(messageId: string) {
      const [row] = await db.system
        .select({ orgId: orgs.id, orgName: orgs.name, personId: messages.personId, channel: messages.channel })
        .from(messages)
        .innerJoin(orgs, eq(orgs.id, messages.orgId))
        .where(and(eq(messages.id, messageId), eq(messages.category, 'marketing')));
      if (!row?.personId) throw notFound('This link is not valid');
      return { ...row, personId: row.personId };
    }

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
        const m = await marketingMessage(req.params.messageId);
        const subscribed = await db.withOrg(m.orgId, (tx) => messenger.accepts(tx, m.orgId, m.personId, m.channel, 'marketing'));
        return { orgName: m.orgName, channel: m.channel, subscribed };
      },
    );

    await app.register(async (scope) => {
      const forms = scope.withTypeProvider<ZodTypeProvider>();
      // Mail providers post "List-Unsubscribe=One-Click" as a form (RFC 8058); the body carries nothing we need.
      forms.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, _body, done) => done(null, undefined));
      forms.post(
        '/public/unsubscribe/:messageId',
        {
          schema: { tags: ['public'], summary: 'Stop marketing on the link’s channel', params: UnsubscribeParams, response: { 200: api.UnsubscribeInfo, 404: api.ErrorResponse } },
        },
        async (req) => {
          const m = await marketingMessage(req.params.messageId);
          await db.withOrg(m.orgId, (tx) =>
            messenger.setConsent(tx, m.orgId, m.personId, [{ channel: m.channel, category: 'marketing', granted: false }], 'unsubscribe_link', { messageId: req.params.messageId }),
          );
          return { orgName: m.orgName, channel: m.channel, subscribed: false };
        },
      );
    });

    // Provider webhooks --------------------------------------------------------

    await app.register(async (scope) => {
      const hooks = scope.withTypeProvider<ZodTypeProvider>();
      // Signatures cover the exact bytes, so the body must arrive unparsed.
      hooks.removeAllContentTypeParsers();
      hooks.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

      interface Incoming {
        raw: { url?: string };
        headers: Record<string, string | string[] | undefined>;
        body: unknown;
      }
      const receive = async (channel: Channel, id: string, orgId: string | null, req: Incoming): Promise<void> => {
        const adapter = provider(channel, id);
        if (!adapter) throw notFound('Unknown messaging provider');
        let events: Array<DeliveryEvent | SmsEvent>;
        try {
          events = await adapter.parseWebhook({
            orgId,
            url: `${config.publicApiUrl}${req.raw.url ?? ''}`,
            headers: req.headers,
            rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          });
        } catch (err) {
          if (err instanceof WebhookVerificationError) throw badRequest('Webhook signature verification failed');
          throw err;
        }
        for (const event of events) await messenger.handleEvent(channel, adapter.id, event, orgId);
      };

      const params = z.object({ channel: api.MessageChannel, provider: z.string().min(1).max(40) });
      // Empty on purpose: Twilio treats a body as a reply to send to the person.
      const response = { 204: z.null(), 400: api.ErrorResponse, 404: api.ErrorResponse };
      const description = "Authenticated by the provider's signature, not a session. Safe to deliver more than once.";
      hooks.post(
        '/webhooks/:channel/:provider',
        { schema: { tags: ['messaging'], summary: "Delivery reports for the server's shared sender", description, params, response } },
        async (req, reply) => {
          await receive(req.params.channel, req.params.provider, null, req);
          return reply.code(204).send(null);
        },
      );
      hooks.post(
        '/webhooks/:channel/:provider/:orgId',
        {
          schema: { tags: ['messaging'], summary: "Delivery reports from one gym's own account", description, params: params.extend({ orgId: z.uuid() }), response },
        },
        async (req, reply) => {
          await receive(req.params.channel, req.params.provider, req.params.orgId, req);
          return reply.code(204).send(null);
        },
      );
    });
  };
