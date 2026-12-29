import { api } from '@openjim/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { automations, messageTemplates } from '../../db/schema.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { COMMON_FIELDS, fieldsOf, GYM_TEMPLATES, PRIVATE_FIELDS, wordingOf, type SystemTemplate } from './catalogue.js';
import type { MessageRow } from './messenger.js';
import { fieldsIn, misplacedField } from './render.js';

const OrgParams = z.object({ orgId: z.uuid() });
/** A built-in template's key, or the id of one of the gym's own. */
const TemplateParams = OrgParams.extend({ template: z.string().min(1).max(80) });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };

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
  fields: fieldsOf(t),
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
export function checkContent(channel: MessageRow['channel'], subject: string | null | undefined, body: string, fields: readonly string[]): void {
  if (channel === 'email' && !subject?.trim()) throw badRequest('An email needs a subject');
  if (channel === 'sms' && body.length > 1000) throw badRequest('A text message can be at most 1000 characters');
  if (channel === 'push') {
    if (!subject?.trim()) throw badRequest('A notification needs a title');
    // Phones cut off what is longer.
    if (subject.length > 80) throw badRequest('The title of a notification can be at most 80 characters');
    if (body.length > 240) throw badRequest('A notification can be at most 240 characters');
  }
  const unknown = fieldsIn(subject, body).filter((f) => !fields.includes(f));
  if (unknown.length) throw badRequest(`Unknown merge field${unknown.length > 1 ? 's' : ''}: ${unknown.map((f) => `{{${f}}}`).join(', ')}`);
  const misplaced = misplacedField(subject, body, PRIVATE_FIELDS);
  if (!misplaced) return;
  if (fieldsIn(subject).includes(misplaced)) throw badRequest(`{{${misplaced}}} cannot be in the subject. Put it in the message`);
  const asLink = misplaced === 'link.url' ? ', or as the whole address of a link: [Open]({{link.url}})' : '';
  throw badRequest(`{{${misplaced}}} must stand on its own, with a space or a new line before and after it${asLink}`);
}

/** One of the gym's own templates by id; an id that is none finds nothing. */
export const ownTemplate = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw notFound('Template not found');
  return and(eq(messageTemplates.id, id), isNull(messageTemplates.key));
};

type Changes = z.infer<typeof api.UpdateTemplateBody>;

async function saveBuiltIn(tx: Tx, orgId: string, builtIn: SystemTemplate, { subject, body, enabled }: Changes) {
  if (enabled === false && builtIn.locked) throw badRequest('This message cannot be switched off: people could not sign in without it');
  const [row] = await tx.select().from(messageTemplates).where(eq(messageTemplates.key, builtIn.key));
  const current = wordingOf(builtIn, row);
  const next = {
    subject: builtIn.channel !== 'sms' ? (subject ?? current.subject) : null,
    body: body ?? current.body,
    enabled: enabled ?? row?.enabled ?? builtIn.enabledByDefault,
  };
  checkContent(builtIn.channel, next.subject, next.body, fieldsOf(builtIn));
  if (builtIn.locked && !fieldsIn(next.body).includes('link.url')) throw badRequest('This message must contain {{link.url}}');
  const [saved] = await tx
    .insert(messageTemplates)
    .values({ orgId, key: builtIn.key, name: builtIn.name, channel: builtIn.channel, category: builtIn.category, ...next })
    .onConflictDoUpdate({ target: [messageTemplates.orgId, messageTemplates.key], set: { ...next, updatedAt: sql`now()` } })
    .returning();
  return builtInView(builtIn, saved);
}

async function saveOwn(tx: Tx, id: string, { name, subject, body, enabled }: Changes) {
  const [row] = await tx.select().from(messageTemplates).where(ownTemplate(id)).for('update');
  if (!row) throw notFound('Template not found');
  const next = {
    name: name ?? row.name,
    subject: row.channel !== 'sms' ? (subject ?? row.subject) : null,
    body: body ?? row.body,
    enabled: enabled ?? row.enabled,
  };
  checkContent(row.channel, next.subject, next.body, COMMON_FIELDS);
  const [saved] = await tx.update(messageTemplates).set({ ...next, updatedAt: new Date() }).where(eq(messageTemplates.id, row.id)).returning();
  return ownView(saved!);
}

export const templateRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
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
          ...GYM_TEMPLATES.map((t) => builtInView(t, rows.find((r) => r.key === t.key))),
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
        const builtIn = GYM_TEMPLATES.find((t) => t.key === req.params.template);
        return db.withOrg(ctx.orgId, async (tx) => (builtIn ? saveBuiltIn(tx, ctx.orgId, builtIn, req.body) : saveOwn(tx, req.params.template, req.body)));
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
        const builtIn = GYM_TEMPLATES.find((t) => t.key === req.params.template);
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
  };
