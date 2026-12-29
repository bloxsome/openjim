import { api } from '@openjim/contracts';
import { and, desc, eq, isNotNull, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { OrgContext } from '../../auth.js';
import type { Tx } from '../../db/client.js';
import { conversationMessages, conversationNumbers, conversations, inboxNotices, people } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { requireCurrentPerson } from '../billing/person.js';
import { guardiansOf, nameOf, placeInFamily } from '../families/relations.js';
import { leadContacted, leadCreated } from '../leads/pipeline.js';
import { toE164 } from '../messaging/address.js';
import { COMMON_FIELDS } from '../messaging/catalogue.js';
import { renderText } from '../messaging/render.js';
import { checkContent } from '../messaging/templates.routes.js';
import { addEntry, addSent, holdStaff, lockConversation, lockNumber, lockPerson, markRead, mergeInto, openConversation, splitNumber, tidy, type ConversationRow, type EntryRow } from './conversations.js';
import { countUnread, emailSubject, inboxStaff, listConversations, quietUntil, readConversation, readThread, replyChannels } from './thread.js';

const OrgParams = z.object({ orgId: z.uuid() });
const ConversationParams = OrgParams.extend({ conversationId: z.uuid() });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse, 409: api.ErrorResponse };
const tags = ['inbox'];

export const inboxRoutes =
  ({ db, auth, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const find = async (tx: Tx, id: string): Promise<ConversationRow> => {
      const [found] = await tx.select().from(conversations).where(eq(conversations.id, id));
      if (!found) throw notFound('Conversation not found');
      return found;
    };
    const view = async (ctx: OrgContext, id: string) => {
      const found = await db.withOrg(ctx.orgId, async (tx) => ({
        conversation: await readConversation(tx, messenger, await find(tx, id), { withLog: ctx.permissions.has('message.read') }),
        org: await messenger.orgContext(tx, ctx.orgId),
      }));
      // Blocks on the server's shared sender, which a gym's own transaction cannot see.
      for (const c of found.conversation.channels) {
        if (c.channel === 'app' || c.reason || !c.address) continue;
        c.reason = (await messenger.sharedBlocks(found.org, c.channel, [c.address])).get(c.address) ?? null;
      }
      return found.conversation;
    };

    app.get(
      '/orgs/:orgId/inbox',
      { schema: { tags, summary: 'How many conversations are unread, and who answers them', params: OrgParams, response: { 200: api.Inbox, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          const [notice] = await tx.select().from(inboxNotices).where(eq(inboxNotices.userId, ctx.user.id));
          const { settings } = await messenger.orgContext(tx, ctx.orgId);
          return { unread: await countUnread(tx), staff: await inboxStaff(tx, ctx.orgId, 'inbox.reply'), emailMe: notice !== undefined, memberMessages: settings.memberMessages };
        });
      },
    );

    app.put(
      '/orgs/:orgId/inbox/notices',
      { schema: { tags, summary: 'Whether I get an email when somebody writes', params: OrgParams, body: api.InboxNotices, response: { 200: api.InboxNotices, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.read');
        await db.withOrg(ctx.orgId, async (tx) => {
          if (req.body.emailMe) await tx.insert(inboxNotices).values({ orgId: ctx.orgId, userId: ctx.user.id }).onConflictDoNothing();
          else await tx.delete(inboxNotices).where(eq(inboxNotices.userId, ctx.user.id));
        });
        return req.body;
      },
    );

    app.get(
      '/orgs/:orgId/conversations',
      {
        schema: {
          tags,
          summary: 'Conversations, the latest first',
          params: OrgParams,
          querystring: api.ListConversationsQuery,
          response: { 200: z.array(api.ConversationSummary), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.read');
        return db.withOrg(ctx.orgId, (tx) => listConversations(tx, req.query, ctx.user.id));
      },
    );

    app.put(
      '/orgs/:orgId/people/:personId/conversation',
      {
        schema: {
          tags,
          summary: 'The conversation with a person',
          description: 'There is one for everybody. It appears in the inbox once something is written in it.',
          params: OrgParams.extend({ personId: z.uuid() }),
          response: { 200: api.ConversationRef, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          const { personId } = req.params;
          await requireCurrentPerson(tx, personId);
          return { id: (await openConversation(tx, ctx.orgId, { personId })).id };
        });
      },
    );

    app.get(
      '/orgs/:orgId/conversations/:conversationId',
      { schema: { tags, summary: 'A conversation with its latest messages', params: ConversationParams, response: { 200: api.Conversation, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.read');
        return view(ctx, req.params.conversationId);
      },
    );

    app.get(
      '/orgs/:orgId/conversations/:conversationId/messages',
      { schema: { tags, summary: 'Earlier messages of a conversation', params: ConversationParams, querystring: api.ThreadQuery, response: { 200: api.Thread, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.read');
        return db.withOrg(ctx.orgId, async (tx) =>
          readThread(tx, await find(tx, req.params.conversationId), { before: req.query.before, withLog: ctx.permissions.has('message.read') }),
        );
      },
    );

    /** Refuses an answer written without knowing what a colleague has answered in the meantime. */
    async function assertSeen(tx: Tx, c: ConversationRow, seen: string | null, userId: string): Promise<void> {
      const later = seen
        ? sql`(${conversationMessages.createdAt}, ${conversationMessages.id}) > (select created_at, id from conversation_messages where id = ${seen} and conversation_id = ${c.id})`
        : undefined;
      const [missed] = await tx
        .select({ id: conversationMessages.id })
        .from(conversationMessages)
        .where(
          and(
            eq(conversationMessages.conversationId, c.id),
            eq(conversationMessages.fromGym, true),
            isNotNull(conversationMessages.authorUserId),
            ne(conversationMessages.authorUserId, userId),
            later,
          ),
        )
        .orderBy(desc(conversationMessages.createdAt))
        .limit(1);
      if (missed) throw new HttpError(409, 'answered_meanwhile', 'A colleague has answered since you opened this. Read their answer, then send yours if it is still needed.');
    }

    async function reply(tx: Tx, ctx: OrgContext, c: ConversationRow, body: z.infer<typeof api.ReplyBody>): Promise<EntryRow> {
      const { requestId, seen, ...asked } = body;
      const { channel, quietHours } = asked;
      // Not what they had seen: when an answer is sent again, it is in the conversation already.
      const hash = requestHash(asked);
      const text = tidy(body.body, 5000);
      if (!text) throw badRequest('Write a message');
      const [earlier] = await tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, c.id), eq(conversationMessages.requestId, requestId)));
      if (earlier) {
        assertSameRequest(earlier, hash);
        return earlier;
      }
      await assertSeen(tx, c, seen, ctx.user.id);
      const way = (await replyChannels(tx, messenger, c)).find((w) => w.channel === channel)!;
      if (way.reason) throw conflict(`This cannot be sent: ${way.reason}`);
      const org = await messenger.orgContext(tx, ctx.orgId);
      const [person] = c.personId ? await tx.select().from(people).where(eq(people.id, c.personId)) : [];

      let entry: EntryRow | undefined;
      if (channel === 'app') {
        checkContent('email', '-', text, COMMON_FIELDS);
        const guardians = await guardiansOf(tx, ctx.orgId, person!.id);
        entry = await addEntry(tx, c, {
          fromGym: true,
          channel,
          body: renderText(text, messenger.commonData(org, guardians.find((g) => g.userId) ?? person)),
          authorUserId: ctx.user.id,
          forGuardians: guardians.length > 0,
          requestId,
          requestHash: hash,
        });
      } else {
        const subject = channel === 'email' ? (tidy(body.subject ?? '', 250) || (await emailSubject(tx, c, org.name))) : null;
        checkContent(channel, subject, text, COMMON_FIELDS);
        const quiet = channel === 'sms' ? await quietUntil(tx, messenger, ctx.orgId) : null;
        if (quiet && !quietHours) throw new HttpError(409, 'quiet_hours', 'It is late at the gym, and texts wait until the quiet hours end. Choose whether this one goes out now.');
        const message = await messenger.enqueue(tx, ctx.orgId, {
          template: { channel, category: 'transactional', subject, body: text },
          ...(person ? { personId: person.id } : { to: { address: c.phone! } }),
          key: `reply:${c.id}:${requestId}`,
          sentByUserId: ctx.user.id,
          ...(quiet ? (quietHours === 'send' ? { urgent: true } : { sendAfter: quiet }) : {}),
        });
        if (message!.status === 'skipped') throw conflict(`This cannot be sent: ${message!.detail}`);
        entry = await addSent(tx, c, message!, { requestId, requestHash: hash });
      }
      if (seen) await markRead(tx, c, seen, 'gym');
      if (person) await leadContacted(tx, person.id, ctx.user.id);
      await emit(tx, ctx.orgId, 'conversation.answered', { conversationId: c.id, entryId: entry!.id, personId: c.personId, channel, byUserId: ctx.user.id });
      return entry!;
    }

    app.post(
      '/orgs/:orgId/conversations/:conversationId/replies',
      {
        schema: {
          tags,
          summary: 'Answer',
          description:
            'Refused with `answered_meanwhile` (409) if a colleague has written since `seen`, and with `quiet_hours` (409) for a text during quiet hours that does not say whether to send it now or wait.',
          params: ConversationParams,
          body: api.ReplyBody,
          response: { 201: api.ConversationRef, ...errors },
        },
      },
      async (req, answer) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.reply');
        const entry = await db.withOrg(ctx.orgId, async (tx) => reply(tx, ctx, await lockConversation(tx, ctx.orgId, req.params.conversationId), req.body));
        return answer.code(201).send({ id: entry.id });
      },
    );

    app.post(
      '/orgs/:orgId/conversations/:conversationId/read',
      { schema: { tags, summary: 'Mark what came in as read, for everyone who answers', params: ConversationParams, body: api.ReadConversationBody, response: { 204: z.null(), ...errors } } },
      async (req, answer) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.reply');
        await db.withOrg(ctx.orgId, async (tx) => markRead(tx, await lockConversation(tx, ctx.orgId, req.params.conversationId), req.body.upTo, 'gym'));
        return answer.code(204).send(null);
      },
    );

    app.patch(
      '/orgs/:orgId/conversations/:conversationId',
      {
        schema: { tags, summary: 'Close, reopen, assign or mark as unread', params: ConversationParams, body: api.UpdateConversationBody, response: { 204: z.null(), ...errors } },
      },
      async (req, answer) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.reply');
        const { status, assignedTo, unread } = req.body;
        await db.withOrg(ctx.orgId, async (tx) => {
          if (assignedTo) await holdStaff(tx, ctx.orgId, assignedTo);
          const c = await lockConversation(tx, ctx.orgId, req.params.conversationId);
          if (assignedTo && !(await inboxStaff(tx, ctx.orgId, 'inbox.reply')).some((s) => s.userId === assignedTo)) {
            throw badRequest('Choose someone on the staff whose role lets them answer');
          }
          const lastIn = sql`(select max(created_at) from conversation_messages where conversation_id = ${c.id} and not from_gym)`;
          const set = {
            ...(status ? { status } : {}),
            ...(assignedTo !== undefined ? { assignedUserId: assignedTo } : {}),
            ...(unread ? { unreadSince: sql`coalesce(${conversations.unreadSince}, ${lastIn})` } : {}),
          };
          if (Object.keys(set).length) await tx.update(conversations).set(set).where(eq(conversations.id, c.id));
        });
        return answer.code(204).send(null);
      },
    );

    /** Whoever a conversation is assigned to may get the one it becomes part of. */
    const holdAssignee = async (tx: Tx, ctx: OrgContext, id: string): Promise<void> => {
      const { assignedUserId } = await find(tx, id);
      if (assignedUserId) await holdStaff(tx, ctx.orgId, assignedUserId);
    };
    /** The number of a conversation that is with nobody yet, locked, so that nobody else says whose it is. */
    const numberOf = async (tx: Tx, ctx: OrgContext, id: string): Promise<string> => {
      const { phone } = await find(tx, id);
      if (!phone) throw conflict('This conversation is already with a person');
      await lockNumber(tx, ctx.orgId, phone);
      return phone;
    };
    /** Say whose number this conversation is with. What is written from it goes into their conversation from now on. The person is locked, and the number. */
    async function link(tx: Tx, ctx: OrgContext, id: string, personId: string): Promise<string> {
      const into = await openConversation(tx, ctx.orgId, { personId });
      const c = await lockConversation(tx, ctx.orgId, id);
      await tx
        .insert(conversationNumbers)
        .values({ orgId: ctx.orgId, phone: c.phone!, personId, byUserId: ctx.user.id })
        .onConflictDoUpdate({ target: [conversationNumbers.orgId, conversationNumbers.phone], set: { personId, byUserId: ctx.user.id } });
      await mergeInto(tx, c, into);
      return into.id;
    }
    const mayEdit = (ctx: OrgContext) => {
      if (!ctx.permissions.has('people.manage')) throw new HttpError(403, 'forbidden', 'Your role does not let you change profiles');
    };

    app.post(
      '/orgs/:orgId/conversations/:conversationId/link',
      {
        schema: {
          tags,
          summary: 'Say whose number this is',
          description: 'Moves the messages into the conversation with that person, whose id is returned. Later texts from the number go there too.',
          params: ConversationParams,
          body: api.LinkConversationBody,
          response: { 200: api.ConversationRef, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.reply');
        const { personId, savePhone } = req.body;
        if (savePhone) mayEdit(ctx);
        return db.withOrg(ctx.orgId, async (tx) => {
          await holdAssignee(tx, ctx, req.params.conversationId);
          await requireCurrentPerson(tx, personId);
          const phone = await numberOf(tx, ctx, req.params.conversationId);
          const person = (await tx.select().from(people).where(eq(people.id, personId)))[0]!;
          if ((await placeInFamily(tx, personId))?.role === 'child') throw conflict(`${nameOf(person)} is a child in a family. Choose the guardian whose number it is.`);
          const id = await link(tx, ctx, req.params.conversationId, personId);
          if (savePhone) {
            await tx.update(people).set({ phone }).where(eq(people.id, personId));
            await emit(tx, ctx.orgId, 'person.updated', { personId, status: person.status });
          }
          return { id };
        });
      },
    );

    app.post(
      '/orgs/:orgId/conversations/:conversationId/lead',
      {
        schema: {
          tags,
          summary: 'Add whoever writes from this number as a lead',
          params: ConversationParams,
          body: api.ConversationLeadBody,
          response: { 200: api.ConversationRef, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.reply');
        mayEdit(ctx);
        try {
          return await db.withOrg(ctx.orgId, async (tx) => {
            await holdAssignee(tx, ctx, req.params.conversationId);
            const phone = await numberOf(tx, ctx, req.params.conversationId);
            const [person] = await tx.insert(people).values({ orgId: ctx.orgId, ...req.body, phone, status: 'lead', leadSource: 'Text message' }).returning();
            await emit(tx, ctx.orgId, 'person.created', { personId: person!.id, status: 'lead' });
            await leadCreated(tx, person!);
            return { id: await link(tx, ctx, req.params.conversationId, person!.id) };
          });
        } catch (err) {
          if (isUniqueViolation(err)) throw conflict('Someone at this gym already has this email. Link the conversation to them instead.');
          throw err;
        }
      },
    );

    app.post(
      '/orgs/:orgId/conversations/:conversationId/unlink',
      {
        schema: {
          tags,
          summary: 'Say that a number is not this person’s',
          description: 'Takes the texts from and to it out again, into a conversation of their own, whose id is returned.',
          params: ConversationParams,
          body: api.UnlinkNumberBody,
          response: { 200: api.ConversationRef, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'inbox.reply');
        const { phone } = req.body;
        return db.withOrg(ctx.orgId, async (tx) => {
          const seen = await find(tx, req.params.conversationId);
          if (seen.personId) await lockPerson(tx, ctx.orgId, seen.personId);
          await lockNumber(tx, ctx.orgId, phone);
          const c = await lockConversation(tx, ctx.orgId, seen.id);
          const [linked] = await tx
            .select()
            .from(conversationNumbers)
            .where(and(eq(conversationNumbers.phone, phone), c.personId ? eq(conversationNumbers.personId, c.personId) : sql`false`));
          if (!linked) throw notFound('This number is not linked to them');
          const { settings } = await messenger.orgContext(tx, ctx.orgId);
          const [person] = await tx.select().from(people).where(eq(people.id, linked.personId));
          if (toE164(person!.phone ?? '', settings.countryCode) === phone) throw conflict(`The number is on the profile of ${nameOf(person!)}. Change it there first.`);
          return { id: (await splitNumber(tx, c, phone)).id };
        });
      },
    );
  };
