import { api } from '@openjim/contracts';
import { and, asc, eq, inArray, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Tx } from '../db/client.js';
import { appointmentTypes, classTypes, orgs, planClassTypes, plans, taxRates } from '../db/schema.js';
import { emit } from '../events/outbox.js';
import { badRequest, notFound } from '../lib/errors.js';
import { toAppliedTax, type TaxRateRow } from './billing/invoices.js';
import { assertCharges, findProvider } from './billing/provider.js';
import { taxOn, totalOf } from './billing/tax.js';
import { assertClassTypes } from './schedule.service.js';

const OrgParams = z.object({ orgId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };

type PlanRow = typeof plans.$inferSelect;
type Named = { id: string; name: string };

const toPlan = (p: PlanRow, tax: TaxRateRow | null, types: Named[], appointments: Named[]) => ({
  id: p.id,
  orgId: p.orgId,
  name: p.name,
  description: p.description,
  kind: p.kind,
  priceAmount: p.priceAmount,
  tax: tax && toAppliedTax(tax),
  taxAmount: taxOn(p.priceAmount, tax),
  totalAmount: totalOf(p.priceAmount, tax),
  currency: p.currency,
  intervalUnit: p.intervalUnit,
  intervalCount: p.intervalCount,
  classCredits: p.classCredits,
  expiresAfterDays: p.expiresAfterDays,
  classTypes: p.allClasses ? null : types,
  appointmentTypes: appointments.filter((t) => p.appointmentTypeIds.includes(t.id)),
  openGym: p.openGym,
  holdFeeAmount: p.holdFeeAmount,
  membersMayChoose: p.membersMayChoose,
  active: p.active,
});

async function loadPlans(tx: Tx, where?: SQL) {
  const rows = await tx
    .select({ plan: plans, tax: taxRates })
    .from(plans)
    .leftJoin(taxRates, eq(taxRates.id, plans.taxRateId))
    .where(where)
    .orderBy(asc(plans.name), asc(plans.createdAt));
  const types = rows.length
    ? await tx
        .select({ planId: planClassTypes.planId, id: classTypes.id, name: classTypes.name })
        .from(planClassTypes)
        .innerJoin(classTypes, eq(classTypes.id, planClassTypes.classTypeId))
        .where(inArray(planClassTypes.planId, rows.map((r) => r.plan.id)))
        .orderBy(asc(classTypes.name))
    : [];
  const appointments = await tx.select({ id: appointmentTypes.id, name: appointmentTypes.name }).from(appointmentTypes).orderBy(asc(appointmentTypes.name));
  return rows.map(({ plan, tax }) => toPlan(plan, tax, types.filter((t) => t.planId === plan.id).map(({ id, name }) => ({ id, name })), appointments));
}

const loadPlan = async (tx: Tx, planId: string) => (await loadPlans(tx, eq(plans.id, planId)))[0]!;

/** Set which class types a plan covers; null = every class. The plan row must be locked or new. */
export async function setClassTypes(tx: Tx, plan: PlanRow, classTypeIds: string[] | null): Promise<void> {
  const current = await tx.select({ id: planClassTypes.classTypeId }).from(planClassTypes).where(eq(planClassTypes.planId, plan.id));
  const kept = new Set(current.map((t) => t.id));
  const wanted = [...new Set(classTypeIds ?? [])];
  await assertClassTypes(tx, wanted.filter((id) => !kept.has(id)));
  await tx.delete(planClassTypes).where(eq(planClassTypes.planId, plan.id));
  if (wanted.length) await tx.insert(planClassTypes).values(wanted.map((classTypeId) => ({ orgId: plan.orgId, planId: plan.id, classTypeId })));
}

/** Types a plan is to cover from now on must exist and be offered. */
async function assertAppointmentTypes(tx: Tx, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const known = await tx.select({ id: appointmentTypes.id }).from(appointmentTypes).where(and(inArray(appointmentTypes.id, ids), eq(appointmentTypes.active, true)));
  if (known.length !== new Set(ids).size) throw badRequest('Unknown or inactive appointment type');
}

/** Nobody could use a plan that covers nothing. Open gym on its own is something. */
function assertCoversSomething(plan: Pick<PlanRow, 'allClasses' | 'openGym' | 'appointmentTypeIds'>, classTypeIds: readonly string[]): void {
  if (!plan.allClasses && !classTypeIds.length && !plan.appointmentTypeIds.length && !plan.openGym) {
    throw badRequest('Choose what this plan covers: classes, appointments or open gym');
  }
}

/** The lock keeps the rate from being retired while it is being put on a plan. */
async function assertTaxRate(tx: Tx, taxRateId: string): Promise<void> {
  const [rate] = await tx.select({ active: taxRates.active }).from(taxRates).where(eq(taxRates.id, taxRateId)).for('share');
  if (!rate?.active) throw badRequest('Unknown or inactive tax rate');
}

const staffPlanRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { db, auth, payments }) => {
  app.get(
    '/orgs/:orgId/plans',
    {
      schema: {
        tags: ['plans'],
        summary: 'List plans, including ones no longer for sale',
        params: OrgParams,
        response: { 200: z.array(api.Plan), ...errors },
      },
    },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId);
      return db.withOrg(ctx.orgId, (tx) => loadPlans(tx, eq(plans.trial, false)));
    },
  );

  app.post(
    '/orgs/:orgId/plans',
    {
      schema: {
        tags: ['plans'],
        summary: 'Create a membership plan, class pack or drop-in',
        description: 'Currency defaults to the organization default. A recurring plan bills every intervalCount (default 1) intervalUnit.',
        params: OrgParams,
        body: api.CreatePlanBody,
        response: { 201: api.Plan, ...errors },
      },
    },
    async (req, reply) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'plan.manage');
      const body = req.body;
      if (body.currency) {
        const [org] = await db.withOrg(ctx.orgId, (tx) => tx.select({ provider: orgs.paymentProvider }).from(orgs));
        const provider = org?.provider ? findProvider(payments, org.provider) : undefined;
        if (provider) await assertCharges(provider, ctx.orgId, body.currency);
      }
      const recurring = body.kind === 'recurring';
      const plan = await db.withOrg(ctx.orgId, async (tx) => {
        const [org] = await tx.select({ defaultCurrency: orgs.defaultCurrency }).from(orgs);
        if (!org) throw notFound();
        if (body.taxRateId) await assertTaxRate(tx, body.taxRateId);
        await assertAppointmentTypes(tx, body.appointmentTypeIds);
        const [created] = await tx
          .insert(plans)
          .values({
            orgId: ctx.orgId,
            name: body.name,
            description: body.description ?? null,
            kind: body.kind,
            priceAmount: body.priceAmount,
            currency: body.currency ?? org.defaultCurrency,
            // Billing intervals belong to recurring plans and expiry to packs; the other kind's fields are not stored.
            intervalUnit: recurring ? body.intervalUnit! : null,
            intervalCount: recurring ? (body.intervalCount ?? 1) : null,
            classCredits: body.classCredits ?? null,
            expiresAfterDays: recurring ? null : (body.expiresAfterDays ?? null),
            allClasses: !body.classTypeIds,
            openGym: body.openGym,
            appointmentTypeIds: [...new Set(body.appointmentTypeIds)],
            taxRateId: body.taxRateId ?? null,
            holdFeeAmount: recurring ? body.holdFeeAmount : 0,
            membersMayChoose: recurring && body.membersMayChoose,
          })
          .returning();
        assertCoversSomething(created!, body.classTypeIds ?? []);
        if (body.classTypeIds) await setClassTypes(tx, created!, body.classTypeIds);
        await emit(tx, ctx.orgId, 'plan.created', { planId: created!.id, name: created!.name, kind: created!.kind });
        return loadPlan(tx, created!.id);
      });
      return reply.code(201).send(plan);
    },
  );

  app.patch(
    '/orgs/:orgId/plans/:planId',
    {
      schema: {
        tags: ['plans'],
        summary: 'Update a plan',
        description:
          'A new price applies to future purchases only: a subscription keeps the price it was sold at. ' +
          'What the plan covers changes for its current members too, from their next booking, and so does its tax, from their next renewal. Set active to false to stop selling a plan.',
        params: OrgParams.extend({ planId: z.uuid() }),
        body: api.UpdatePlanBody,
        response: { 200: api.Plan, ...errors },
      },
    },
    async (req) => {
      const ctx = await auth.orgContext(req, req.params.orgId, 'plan.manage');
      const body = req.body;
      return db.withOrg(ctx.orgId, async (tx) => {
        const [current] = await tx.select().from(plans).where(eq(plans.id, req.params.planId)).for('update');
        if (!current || current.trial) throw notFound('Plan not found');
        if (body.classCredits === null && current.kind !== 'recurring') throw badRequest('A pack or drop-in needs classCredits');
        if (body.taxRateId) await assertTaxRate(tx, body.taxRateId);
        await assertAppointmentTypes(tx, (body.appointmentTypeIds ?? []).filter((id) => !current.appointmentTypeIds.includes(id)));
        const [plan] = await tx
          .update(plans)
          .set({
            name: body.name ?? current.name,
            description: body.description === undefined ? current.description : body.description,
            priceAmount: body.priceAmount ?? current.priceAmount,
            classCredits: body.classCredits === undefined ? current.classCredits : body.classCredits,
            allClasses: body.classTypeIds === undefined ? current.allClasses : body.classTypeIds === null,
            openGym: body.openGym ?? current.openGym,
            appointmentTypeIds: body.appointmentTypeIds ? [...new Set(body.appointmentTypeIds)] : current.appointmentTypeIds,
            taxRateId: body.taxRateId === undefined ? current.taxRateId : body.taxRateId,
            holdFeeAmount: current.kind === 'recurring' ? (body.holdFeeAmount ?? current.holdFeeAmount) : 0,
            membersMayChoose: current.kind === 'recurring' && (body.membersMayChoose ?? current.membersMayChoose),
            active: body.active ?? current.active,
          })
          .where(eq(plans.id, current.id))
          .returning();
        if (body.classTypeIds !== undefined) await setClassTypes(tx, plan!, body.classTypeIds);
        assertCoversSomething(plan!, (await loadPlan(tx, plan!.id)).classTypes?.map((t) => t.id) ?? []);
        await emit(tx, ctx.orgId, 'plan.updated', { planId: plan!.id, name: plan!.name, kind: plan!.kind });
        return loadPlan(tx, plan!.id);
      });
    },
  );
};

const myPlanRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { db, auth }) => {
  app.get(
    '/my/orgs/:orgId/plans',
    {
      schema: {
        tags: ['plans'],
        summary: 'Plans a member can buy',
        params: OrgParams,
        response: { 200: z.array(api.Plan), 404: api.ErrorResponse },
      },
    },
    async (req) => {
      const ctx = await auth.personContext(req, req.params.orgId);
      return db.withOrg(ctx.orgId, (tx) => loadPlans(tx, and(eq(plans.active, true), eq(plans.trial, false))));
    },
  );
};

export const planRoutes =
  (deps: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    await staffPlanRoutes(app, deps);
    await myPlanRoutes(app, deps);
  };
