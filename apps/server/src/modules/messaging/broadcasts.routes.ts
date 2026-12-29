import { api } from '@openjim/contracts';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { broadcasts, messageTemplates } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { checkPlans, previewAudience } from './audience.js';
import { cancelQueued, skipReasons } from './broadcasts.js';
import { COMMON_FIELDS } from './catalogue.js';
import { countMessages } from './counts.js';
import { CALLED_OFF } from './objections.js';
import { checkContent } from './templates.routes.js';

const OrgParams = z.object({ orgId: z.uuid() });
const BroadcastParams = OrgParams.extend({ broadcastId: z.uuid() });
const Page = api.ListMessagesQuery.pick({ limit: true, offset: true });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };

type BroadcastRow = typeof broadcasts.$inferSelect;

async function toBroadcasts(tx: Tx, rows: BroadcastRow[]) {
  const ids = rows.map((r) => r.id);
  const counts = await countMessages(tx, 'broadcastId', ids);
  const reasons = await skipReasons(tx, ids);
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    channel: b.channel,
    subject: b.subject,
    body: b.body,
    filter: b.filter,
    status: b.status === 'sending' && counts(b.id).pending === 0 ? ('done' as const) : b.status,
    createdAt: b.createdAt.toISOString(),
    counts: counts(b.id),
    skipReasons: reasons.filter((r) => r.broadcastId === b.id).map(({ reason, count }) => ({ reason, count })),
  }));
}

export const broadcastRoutes =
  ({ db, auth, messenger }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      '/orgs/:orgId/broadcasts/audience',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Count who a broadcast would reach, and why the others would not get it',
          params: OrgParams,
          body: api.AudienceBody,
          response: { 200: api.Audience, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        return previewAudience({ db, messenger }, ctx.orgId, req.body.channel, req.body.filter);
      },
    );

    app.post(
      '/orgs/:orgId/broadcasts',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Send one message to many people',
          description: 'Always counts as marketing, so only people who agreed to marketing get it. Messages are written in the background; read the broadcast to follow it.',
          params: OrgParams,
          body: api.CreateBroadcastBody,
          response: { 201: api.Broadcast, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.send');
        const { requestId, ...asked } = req.body;
        const { name, filter, templateId, message } = asked;
        const hash = requestHash(asked);
        if ((templateId === undefined) === (message === undefined)) throw badRequest('Send either templateId or message');
        if (message) checkContent(message.channel, message.subject, message.body, COMMON_FIELDS);
        const view = await db.withOrg(ctx.orgId, async (tx) => {
          const existing = () => tx.select().from(broadcasts).where(eq(broadcasts.requestId, requestId));
          // First, so that a repeated request still succeeds if its template has since been deleted.
          let [row] = await existing();
          if (!row) {
            await checkPlans(tx, filter.planIds);
            const text = message ?? (await tx.select().from(messageTemplates).where(and(eq(messageTemplates.id, templateId!), isNull(messageTemplates.key))))[0];
            // Broadcasts do not go out as notifications.
            if (!text || text.channel === 'push') throw notFound('Template not found');
            const { channel, subject, body } = text;
            [row] = await tx
              .insert(broadcasts)
              .values({ orgId: ctx.orgId, requestId, requestHash: hash, name, filter, channel, subject: channel === 'email' ? subject! : null, body, createdByUserId: ctx.user.id })
              .onConflictDoNothing({ target: [broadcasts.orgId, broadcasts.requestId] })
              .returning();
            if (row) await emit(tx, ctx.orgId, 'broadcast.created', { broadcastId: row.id, name });
            else [row] = await existing();
          }
          assertSameRequest(row!, hash);
          return (await toBroadcasts(tx, [row!]))[0]!;
        });
        return reply.code(201).send(view);
      },
    );

    app.get(
      '/orgs/:orgId/broadcasts',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Broadcasts, newest first',
          params: OrgParams,
          querystring: Page,
          response: { 200: z.array(api.Broadcast), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        return db.withOrg(ctx.orgId, async (tx) =>
          toBroadcasts(
            tx,
            await tx.select().from(broadcasts).orderBy(desc(broadcasts.createdAt), desc(broadcasts.id)).limit(req.query.limit).offset(req.query.offset),
          ),
        );
      },
    );

    app.get(
      '/orgs/:orgId/broadcasts/:broadcastId',
      { schema: { tags: ['messaging'], summary: 'One broadcast and how it is going', params: BroadcastParams, response: { 200: api.Broadcast, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          const rows = await tx.select().from(broadcasts).where(eq(broadcasts.id, req.params.broadcastId));
          if (!rows.length) throw notFound('Broadcast not found');
          return (await toBroadcasts(tx, rows))[0]!;
        });
      },
    );

    app.post(
      '/orgs/:orgId/broadcasts/:broadcastId/cancel',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Stop what has not gone out yet',
          params: BroadcastParams,
          response: { 200: api.Broadcast, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.send');
        return db.withOrg(ctx.orgId, async (tx) => {
          const [row] = await tx.select().from(broadcasts).where(eq(broadcasts.id, req.params.broadcastId)).for('update');
          if (!row) throw notFound('Broadcast not found');
          const [view] = await toBroadcasts(tx, [row]);
          if (view!.status === 'canceled') return view!;
          if (view!.status === 'done') throw conflict('This broadcast has already gone out');
          await tx.update(broadcasts).set({ status: 'canceled' }).where(eq(broadcasts.id, row.id));
          await cancelQueued(tx, { broadcastId: row.id }, CALLED_OFF.broadcast);
          return (await toBroadcasts(tx, [{ ...row, status: 'canceled' }]))[0]!;
        });
      },
    );
  };
