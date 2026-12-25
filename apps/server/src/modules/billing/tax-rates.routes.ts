import { api } from '@openjim/contracts';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { appointmentTypes, plans, products, productVariants, taxRates } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { conflict, notFound } from '../../lib/errors.js';
import { uniquely } from '../../lib/pg.js';
import { toAppliedTax, type TaxRateRow } from './invoices.js';
import { toRatePpm } from './tax.js';

const OrgParams = z.object({ orgId: z.uuid() });
const errors = { 403: api.ErrorResponse, 404: api.ErrorResponse };

const toTaxRate = (rate: TaxRateRow) => ({ ...toAppliedTax(rate), orgId: rate.orgId, active: rate.active });

const NAME_TAKEN = 'There is already a tax rate with this name';

export const taxRateRoutes =
  ({ db, auth }: AppDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/orgs/:orgId/tax-rates',
      {
        schema: { tags: ['tax'], summary: 'List tax rates, including inactive ones', params: OrgParams, response: { 200: z.array(api.TaxRate), ...errors } },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId);
        const rows = await db.withOrg(ctx.orgId, (tx) => tx.select().from(taxRates).orderBy(asc(taxRates.name), asc(taxRates.id)));
        return rows.map(toTaxRate);
      },
    );

    app.post(
      '/orgs/:orgId/tax-rates',
      {
        schema: {
          tags: ['tax'],
          summary: 'Create a tax rate',
          description: 'It is charged once it is chosen on a plan or a product.',
          params: OrgParams,
          body: api.CreateTaxRateBody,
          response: { 201: api.TaxRate, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req, reply) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'org.update');
        const { name, percentage, inclusive } = req.body;
        const rate = await uniquely(
          NAME_TAKEN,
          db.withOrg(ctx.orgId, async (tx) => {
            const [created] = await tx.insert(taxRates).values({ orgId: ctx.orgId, name, ratePpm: toRatePpm(percentage), inclusive }).returning();
            await emit(tx, ctx.orgId, 'tax_rate.created', { taxRateId: created!.id, name, percentage, inclusive });
            return created!;
          }),
        );
        return reply.code(201).send(toTaxRate(rate));
      },
    );

    app.patch(
      '/orgs/:orgId/tax-rates/:taxRateId',
      {
        schema: {
          tags: ['tax'],
          summary: 'Change a tax rate, or stop or resume using it',
          description: 'Applies to sales and renewals from now on. Invoices keep the rate they were written with. A rate cannot be retired while a plan, a product or an appointment type uses it.',
          params: OrgParams.extend({ taxRateId: z.uuid() }),
          body: api.UpdateTaxRateBody,
          response: { 200: api.TaxRate, 409: api.ErrorResponse, ...errors },
        },
      },
      async (req) => {
        const ctx = await auth.orgContext(req, req.params.orgId, 'org.update');
        const { name, percentage, inclusive, active } = req.body;
        const rate = await uniquely(
          NAME_TAKEN,
          db.withOrg(ctx.orgId, async (tx) => {
            const [current] = await tx.select().from(taxRates).where(eq(taxRates.id, req.params.taxRateId)).for('update');
            if (!current) throw notFound('Tax rate not found');
            if (active === false) {
              const users = await tx.select({ name: plans.name }).from(plans).where(eq(plans.taxRateId, current.id)).orderBy(asc(plans.name));
              if (users.length) throw conflict(`Choose another tax for these plans first: ${users.map((p) => p.name).join(', ')}`);
              const sold = await tx
                .selectDistinct({ name: products.name })
                .from(productVariants)
                .innerJoin(products, eq(products.id, productVariants.productId))
                .where(and(eq(productVariants.taxRateId, current.id), eq(productVariants.active, true), eq(products.active, true)))
                .orderBy(asc(products.name));
              if (sold.length) throw conflict(`Choose another tax for these products first: ${sold.map((p) => p.name).join(', ')}`);
              const types = await tx
                .select({ name: appointmentTypes.name })
                .from(appointmentTypes)
                .where(eq(appointmentTypes.taxRateId, current.id))
                .orderBy(asc(appointmentTypes.name));
              if (types.length) throw conflict(`Choose another tax for these appointment types first: ${types.map((t) => t.name).join(', ')}`);
            }
            const [updated] = await tx
              .update(taxRates)
              .set({
                name: name ?? current.name,
                ratePpm: percentage === undefined ? current.ratePpm : toRatePpm(percentage),
                inclusive: inclusive ?? current.inclusive,
                active: active ?? current.active,
              })
              .where(eq(taxRates.id, current.id))
              .returning();
            const { id, ...changed } = toAppliedTax(updated!);
            await emit(tx, ctx.orgId, 'tax_rate.updated', { taxRateId: id, ...changed, active: updated!.active });
            return updated!;
          }),
        );
        return toTaxRate(rate);
      },
    );
  };
