import { api } from '@openjim/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { PersonContext } from '../../auth.js';
import type { Tx } from '../../db/client.js';
import { conversationMessages, conversations, orgMessagingSettings, people } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { conflict, HttpError } from '../../lib/errors.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { requireCurrentPerson } from '../billing/person.js';
import { assertStillGuardian, nameOf } from '../families/relations.js';
import { addEntry, isFlooded, markRead, openConversation, tidy } from './conversations.js';

const OrgParams = z.object({ orgId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };
const PAGE = 50;

/**
 * Members writing to their gym. They see what was written in the app, by them and to them. Texts and email stay out: a
 * number can be shared and an email address made up, so what came in that way may not be theirs to read.
 */
export const myInboxRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const isOpen = async (tx: Tx) => (await tx.select({ on: orgMessagingSettings.memberMessages }).from(orgMessagingSettings))[0]?.on ?? false;
    const theirs = async (tx: Tx, ctx: PersonContext) => (await tx.select().from(conversations).where(eq(conversations.personId, ctx.personId)))[0];
    /** Someone who has an account of their own now does not see what was written about them to their guardians. */
    const visible = (ctx: PersonContext, conversationId: string) =>
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.channel, 'app'),
        ctx.personId === ctx.selfId ? eq(conversationMessages.forGuardians, false) : undefined,
      );

    async function state(tx: Tx, ctx: PersonContext) {
      const c = await theirs(tx, ctx);
      const [found] = c
        ? await tx
            .select({ started: sql<boolean>`count(*) > 0`, unread: sql<boolean>`coalesce(bool_or(from_gym and created_at >= (select member_unread_since from conversations where id = ${c.id})), false)` })
            .from(conversationMessages)
            .where(visible(ctx, c.id))
        : [];
      return { conversation: c, open: await isOpen(tx), started: found?.started ?? false, unread: found?.unread ?? false };
    }

    app.get(
      '/my/orgs/:orgId/conversation/state',
      { schema: { tags: ['my'], summary: 'Whether I can write to this gym, and have something unread', params: OrgParams, response: { 200: api.MyConversationState, ...errors } } },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { open, unread, started } = await db.withOrg(ctx.orgId, (tx) => state(tx, ctx));
        return { open, unread, started };
      },
    );

    app.get(
      '/my/orgs/:orgId/conversation',
      {
        schema: {
          tags: ['my'],
          summary: 'What I and the gym have written to each other in the app',
          params: OrgParams,
          querystring: api.ThreadQuery,
          response: { 200: api.MyConversation, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { before } = req.query;
        return db.withOrg(ctx.orgId, async (tx) => {
          const { conversation, open, unread } = await state(tx, ctx);
          if (!conversation) return { open, unread, messages: [], more: false };
          const rows = await tx
            .select({ entry: conversationMessages, writer: { id: people.id, firstName: people.firstName, lastName: people.lastName } })
            .from(conversationMessages)
            .leftJoin(people, eq(people.id, conversationMessages.authorPersonId))
            .where(
              and(
                visible(ctx, conversation.id),
                before ? sql`(${conversationMessages.createdAt}, ${conversationMessages.id}) < (select created_at, id from conversation_messages where id = ${before})` : undefined,
              ),
            )
            .orderBy(desc(conversationMessages.createdAt), desc(conversationMessages.id))
            .limit(PAGE + 1);
          const messages = rows
            .slice(0, PAGE)
            .toReversed()
            .map(({ entry: e, writer }) => ({
              id: e.id,
              fromGym: e.fromGym,
              by: writer && writer.id !== ctx.selfId ? nameOf(writer) : null,
              body: e.body,
              at: e.createdAt.toISOString(),
            }));
          return { open, unread, messages, more: rows.length > PAGE };
        });
      },
    );

    app.post(
      '/my/orgs/:orgId/conversation/messages',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: auth.callerKey } },
        schema: {
          tags: ['my'],
          summary: 'Write to the gym',
          params: OrgParams,
          body: api.WriteToGymBody,
          response: { 201: api.ConversationRef, 400: api.ErrorResponse, 409: api.ErrorResponse, 429: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        const { requestId, ...asked } = req.body;
        const hash = requestHash(asked);
        const body = tidy(req.body.body, 2000);
        if (!body) throw new HttpError(400, 'bad_request', 'Write a message');
        const id = await db.withOrg(ctx.orgId, async (tx) => {
          if (!(await isOpen(tx))) throw conflict('This gym does not take messages here. Call or email them instead.');
          const child = ctx.personId !== ctx.selfId;
          if (child) await assertStillGuardian(tx, ctx.orgId, ctx.selfId, ctx.personId);
          await requireCurrentPerson(tx, ctx.selfId);
          const c = await openConversation(tx, ctx.orgId, { personId: ctx.personId });
          const [earlier] = await tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, c.id), eq(conversationMessages.requestId, requestId)));
          if (earlier) {
            assertSameRequest(earlier, hash);
            return earlier.id;
          }
          if (await isFlooded(tx, c)) throw new HttpError(429, 'rate_limited', 'You have written a lot in the last hour. Wait a while, or call the gym if it is urgent.');
          const entry = await addEntry(tx, c, { fromGym: false, channel: 'app', body, authorPersonId: ctx.selfId, forGuardians: child, requestId, requestHash: hash }, { needsAnswer: true });
          await emit(tx, ctx.orgId, 'message.received', { personId: ctx.personId, channel: 'app', from: ctx.selfId, body, conversationId: c.id, needsAnswer: true });
          return entry!.id;
        });
        return reply.code(201).send({ id });
      },
    );

    app.post(
      '/my/orgs/:orgId/conversation/read',
      { schema: { tags: ['my'], summary: 'Mark what the gym wrote as read', params: OrgParams, body: api.ReadConversationBody, response: { 204: z.null(), ...errors } } },
      async (req, reply) => {
        const ctx = await auth.personContext(req, req.params.orgId);
        await db.withOrg(ctx.orgId, async (tx) => {
          if (await theirs(tx, ctx)) await markRead(tx, await openConversation(tx, ctx.orgId, { personId: ctx.personId }), req.body.upTo, 'member');
        });
        return reply.code(204).send(null);
      },
    );
  };
