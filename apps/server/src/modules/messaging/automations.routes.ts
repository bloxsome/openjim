import { api } from '@openjim/contracts';
import { and, asc, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import type { Tx } from '../../db/client.js';
import { automationRuns, automations, messageTemplates, people } from '../../db/schema.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { checkPlans } from './audience.js';
import { dryRun, type AutomationRow } from './automations.js';
import { cancelQueued } from './broadcasts.js';
import { countMessages } from './counts.js';
import { CALLED_OFF } from './objections.js';
import { PRESETS } from './presets.js';

const OrgParams = z.object({ orgId: z.uuid() });
const AutomationParams = OrgParams.extend({ automationId: z.uuid() });
const Page = api.ListMessagesQuery.pick({ limit: true, offset: true });
const errors = { 400: api.ErrorResponse, 403: api.ErrorResponse, 404: api.ErrorResponse };

async function toAutomations(tx: Tx, rows: AutomationRow[]) {
  const ids = rows.map((r) => r.id);
  const counts = await countMessages(tx, 'automationId', ids);
  const active = sql<number>`(count(*) filter (where ${eq(automationRuns.status, 'active')}))::int`;
  const runs = ids.length
    ? await tx
        .select({ id: automationRuns.automationId, active, all: sql<number>`count(*)::int` })
        .from(automationRuns)
        .where(inArray(automationRuns.automationId, ids))
        .groupBy(automationRuns.automationId)
    : [];
  return rows.map((a) => {
    const n = runs.find((r) => r.id === a.id) ?? { active: 0, all: 0 };
    return {
      id: a.id,
      name: a.name,
      status: a.status,
      trigger: a.trigger,
      conditions: a.conditions,
      steps: a.steps,
      createdAt: a.createdAt.toISOString(),
      // Over is over: those who left early count as finished here; the list of runs tells them apart.
      runs: { active: n.active, finished: n.all - n.active },
      counts: counts(a.id),
    };
  });
}

const view = async (tx: Tx, row: AutomationRow) => (await toAutomations(tx, [row]))[0]!;

async function create(tx: Tx, values: Pick<typeof automations.$inferInsert, 'orgId' | 'name' | 'trigger' | 'conditions' | 'steps'>) {
  const [row] = await tx.insert(automations).values(values).returning();
  return view(tx, row!);
}

/** Refuse steps with templates that are not the gym's own, and keep the templates from being deleted until this commits. */
async function checkTemplates(tx: Tx, steps: AutomationRow['steps']): Promise<void> {
  const wanted = [...new Set(steps.map((s) => s.templateId))].sort();
  const found = await tx
    .select({ id: messageTemplates.id })
    .from(messageTemplates)
    .where(and(inArray(messageTemplates.id, wanted), isNull(messageTemplates.key)))
    .orderBy(asc(messageTemplates.id))
    .for('share');
  if (found.length < wanted.length) throw badRequest('One of the steps uses a template that does not exist');
}

const definitionRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/automations',
      { schema: { tags: ['messaging'], summary: 'Automations', params: OrgParams, response: { 200: z.array(api.Automation), ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        return db.withOrg(ctx.orgId, async (tx) => toAutomations(tx, await tx.select().from(automations).orderBy(asc(automations.createdAt), asc(automations.id))));
      },
    );

    app.post(
      '/orgs/:orgId/automations',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Create an automation, paused',
          params: OrgParams,
          body: api.CreateAutomationBody,
          response: { 201: api.Automation, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const { name, trigger, conditions, steps } = req.body;
        const created = await db.withOrg(ctx.orgId, async (tx) => {
          await checkTemplates(tx, steps);
          await checkPlans(tx, conditions.planIds);
          return create(tx, { orgId: ctx.orgId, name, trigger, conditions, steps });
        });
        return reply.code(201).send(created);
      },
    );

    app.get(
      '/orgs/:orgId/automations/:automationId',
      { schema: { tags: ['messaging'], summary: 'One automation', params: AutomationParams, response: { 200: api.Automation, ...errors } } },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          const [row] = await tx.select().from(automations).where(eq(automations.id, req.params.automationId));
          if (!row) throw notFound('Automation not found');
          return view(tx, row);
        });
      },
    );

    app.patch(
      '/orgs/:orgId/automations/:automationId',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Change an automation, or switch it on or off',
          description:
            'People already in it go on with the step at their place in the new list. Pausing cancels its messages that have not gone out; ' +
            'when it is switched on again people go on where they were, and steps more than a day late are passed over.',
          params: AutomationParams,
          body: api.UpdateAutomationBody,
          response: { 200: api.Automation, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const { name, trigger, conditions, steps, status } = req.body;
        return db.withOrg(ctx.orgId, async (tx) => {
          const [row] = await tx.select().from(automations).where(eq(automations.id, req.params.automationId)).for('update');
          if (!row) throw notFound('Automation not found');
          if (steps) await checkTemplates(tx, steps);
          if (conditions) await checkPlans(tx, conditions.planIds);
          const next = {
            name: name ?? row.name,
            trigger: trigger ?? row.trigger,
            conditions: conditions ?? row.conditions,
            steps: steps ?? row.steps,
            status: status ?? row.status,
          };
          const switchedOn = next.status === 'active' && row.status === 'paused';
          const [saved] = await tx
            .update(automations)
            .set({ ...next, ...(switchedOn ? { activatedAt: sql`now()` } : {}) })
            .where(eq(automations.id, row.id))
            .returning();
          if (next.status === 'paused' && row.status === 'active') await cancelQueued(tx, { automationId: row.id }, CALLED_OFF.automation);
          if (steps) {
            // Nothing is left for people who are past the end of a shortened list.
            await tx
              .update(automationRuns)
              .set({ status: 'finished', nextStepAt: null, endedAt: sql`now()` })
              .where(and(eq(automationRuns.automationId, row.id), eq(automationRuns.status, 'active'), gte(automationRuns.stepsDone, steps.length)));
          }
          return view(tx, saved!);
        });
      },
    );

    app.delete(
      '/orgs/:orgId/automations/:automationId',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Delete an automation and stop what it has not sent yet',
          params: AutomationParams,
          response: { 204: z.null(), ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        await db.withOrg(ctx.orgId, async (tx) => {
          const [row] = await tx.select({ id: automations.id }).from(automations).where(eq(automations.id, req.params.automationId)).for('update');
          if (!row) throw notFound('Automation not found');
          await cancelQueued(tx, { automationId: row.id }, CALLED_OFF.deleted);
          await tx.delete(automations).where(eq(automations.id, row.id));
        });
        return reply.code(204).send(null);
      },
    );
  };

/** Who is in an automation, and who one would pick. */
const runRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/automations/:automationId/runs',
      {
        schema: {
          tags: ['messaging'],
          summary: 'People in an automation and people who have been, latest first',
          params: AutomationParams,
          querystring: Page,
          response: { 200: z.array(api.AutomationRun), ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        return db.withOrg(ctx.orgId, async (tx) => {
          const [automation] = await tx.select({ id: automations.id }).from(automations).where(eq(automations.id, req.params.automationId));
          if (!automation) throw notFound('Automation not found');
          const rows = await tx
            .select({ run: automationRuns, firstName: people.firstName, lastName: people.lastName })
            .from(automationRuns)
            .innerJoin(people, eq(people.id, automationRuns.personId))
            .where(eq(automationRuns.automationId, automation.id))
            .orderBy(desc(automationRuns.startedAt), desc(automationRuns.id))
            .limit(req.query.limit)
            .offset(req.query.offset);
          return rows.map(({ run, firstName, lastName }) => ({
            id: run.id,
            personId: run.personId,
            personName: `${firstName} ${lastName}`,
            status: run.status,
            detail: run.detail,
            stepsDone: run.stepsDone,
            nextStepAt: run.nextStepAt?.toISOString() ?? null,
            startedAt: run.startedAt.toISOString(),
          }));
        });
      },
    );

    app.post(
      '/orgs/:orgId/automations/dry-run',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Who an automation would pick, without sending anything',
          params: OrgParams,
          body: api.AutomationDryRunBody,
          response: { 200: api.AutomationDryRun, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.read');
        const { trigger, conditions } = req.body;
        return db.withOrg(ctx.orgId, async (tx) => {
          await checkPlans(tx, conditions.planIds);
          return dryRun(tx, trigger, conditions, new Date());
        });
      },
    );
  };

const presetRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/automation-presets',
      { schema: { tags: ['messaging'], summary: 'Ready-made automations', params: OrgParams, response: { 200: z.array(api.AutomationPreset), ...errors } } },
      async (req) => {
        await auth.orgContext(req, req.params.orgId, 'message.read');
        return PRESETS.map(({ key, name, description }) => ({ key, name, description }));
      },
    );

    app.post(
      '/orgs/:orgId/automations/from-preset',
      {
        schema: {
          tags: ['messaging'],
          summary: 'Copy a ready-made automation with its templates, paused',
          params: OrgParams,
          body: api.CreateFromPresetBody,
          response: { 201: api.Automation, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'message.manage');
        const preset = PRESETS.find((p) => p.key === req.body.preset);
        if (!preset) throw notFound('There is no such ready-made automation');
        const created = await db.withOrg(ctx.orgId, async (tx) => {
          const templates = await tx
            .insert(messageTemplates)
            .values(preset.steps.map((s) => ({ orgId: ctx.orgId, channel: 'email' as const, ...s.template })))
            .returning({ id: messageTemplates.id });
          const steps = preset.steps.map((s, i) => ({ delayHours: s.delayHours, templateId: templates[i]!.id }));
          const { name, trigger, conditions } = preset;
          return create(tx, { orgId: ctx.orgId, name, trigger, conditions, steps });
        });
        return reply.code(201).send(created);
      },
    );
  };

export const automationRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await app.register(definitionRoutes(deps));
    await app.register(runRoutes(deps));
    await app.register(presetRoutes(deps));
  };
