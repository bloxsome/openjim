import { api } from '@openjim/contracts';
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { classTypes } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { notFound } from '../lib/errors.js';
import { uniquely } from '../lib/pg.js';

const OrgParams = z.object({ orgId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };

const toClassType = ({ id, orgId, name, active }: typeof classTypes.$inferSelect) => ({ id, orgId, name, active });

const NAME_TAKEN = 'There is already a class type with this name';

export const classTypeRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/class-types',
      {
        schema: {
          tags: ['schedule'],
          summary: 'List class types, including inactive ones',
          params: OrgParams,
          response: { 200: z.array(api.ClassType), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) => tx.select().from(classTypes).orderBy(asc(classTypes.name), asc(classTypes.id)));
        return rows.map(toClassType);
      },
    );

    app.post(
      '/orgs/:orgId/class-types',
      {
        schema: {
          tags: ['schedule'],
          summary: 'Create a class type',
          description: 'Give classes a type to let plans cover only some of them.',
          params: OrgParams,
          body: api.CreateClassTypeBody,
          response: { 201: api.ClassType, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
        const type = await uniquely(
          NAME_TAKEN,
          db.withOrg(ctx.orgId, async (tx) => {
            const [created] = await tx.insert(classTypes).values({ orgId: ctx.orgId, name: req.body.name }).returning();
            await emit(tx, ctx.orgId, 'class_type.created', { classTypeId: created!.id, name: created!.name });
            return created!;
          }),
        );
        return reply.code(201).send(toClassType(type));
      },
    );

    app.patch(
      '/orgs/:orgId/class-types/:classTypeId',
      {
        schema: {
          tags: ['schedule'],
          summary: 'Rename a class type, or stop or resume using it',
          description: 'An inactive type stays on the classes and plans that already have it, and those plans keep covering those classes.',
          params: OrgParams.extend({ classTypeId: z.uuid() }),
          body: api.UpdateClassTypeBody,
          response: { 200: api.ClassType, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'schedule.manage');
        const type = await uniquely(
          NAME_TAKEN,
          db.withOrg(ctx.orgId, async (tx) => {
            const [current] = await tx.select().from(classTypes).where(eq(classTypes.id, req.params.classTypeId)).for('update');
            if (!current) throw notFound('Class type not found');
            const changes = { name: req.body.name ?? current.name, active: req.body.active ?? current.active };
            const [updated] = await tx.update(classTypes).set(changes).where(eq(classTypes.id, current.id)).returning();
            await emit(tx, ctx.orgId, 'class_type.updated', { classTypeId: updated!.id, name: updated!.name, active: updated!.active });
            return updated!;
          }),
        );
        return toClassType(type);
      },
    );
  };
