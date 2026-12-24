import { randomBytes } from 'node:crypto';
import type { api } from '@openjim/contracts';
import { asc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { leadSettings, orgMembers, orgs, planClassTypes, plans, roles } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { badRequest } from '../../lib/errors.js';
import { setClassTypes } from '../plans.routes.js';

type Settings = z.infer<typeof api.LeadSettings>;
type PlanRow = typeof plans.$inferSelect;

/** The plan that stands for the gym's free trial, also after trials have been switched off. */
export async function trialPlan(tx: Tx): Promise<PlanRow | undefined> {
  const [plan] = await tx.select().from(plans).where(eq(plans.trial, true));
  return plan;
}

export async function getLeadSettings(tx: Tx): Promise<Settings> {
  const [row] = await tx.select().from(leadSettings);
  const plan = await trialPlan(tx);
  const types = plan?.allClasses === false ? await tx.select({ id: planClassTypes.classTypeId }).from(planClassTypes).where(eq(planClassTypes.planId, plan.id)) : null;
  const owners = row
    ? []
    : await tx
        .select({ id: orgMembers.userId })
        .from(orgMembers)
        .innerJoin(roles, eq(roles.id, orgMembers.roleId))
        .where(eq(roles.isOwner, true))
        .orderBy(asc(orgMembers.createdAt));
  return {
    formEnabled: row?.formEnabled ?? false,
    phoneField: row?.phoneField ?? 'optional',
    messageField: row?.messageField ?? 'optional',
    embedOrigins: row?.embedOrigins ?? [],
    notifyUserIds: row?.notifyUserIds ?? owners.map((o) => o.id),
    trial: plan?.active ? { classes: plan.classCredits!, days: plan.expiresAfterDays!, classTypeIds: types && types.map((t) => t.id) } : null,
  };
}

/**
 * A website as browsers name it in an Origin header. What comes out goes into a
 * Content-Security-Policy, so it is one exact site: no path, no wildcard.
 */
export function toOrigin(address: string): string {
  let origin = '';
  try {
    ({ origin } = new URL(address.includes('://') ? address : `https://${address}`));
  } catch {
    // Not an address; refused below.
  }
  if (!/^(https:\/\/([a-z0-9-]+\.)+[a-z0-9-]+|https?:\/\/localhost)(:\d+)?$/.test(origin)) {
    throw badRequest(`“${address}” is not the address of a website. Write it like https://www.example.com.`);
  }
  return origin;
}

async function saveTrial(tx: Tx, orgId: string, trial: Settings['trial']): Promise<void> {
  const current = await trialPlan(tx);
  if (!trial) {
    if (current) await tx.update(plans).set({ active: false }).where(eq(plans.id, current.id));
    return;
  }
  const rules = { classCredits: trial.classes, expiresAfterDays: trial.days, allClasses: trial.classTypeIds === null, active: true };
  let [plan] = current ? await tx.update(plans).set(rules).where(eq(plans.id, current.id)).returning() : [];
  if (!plan) {
    const [org] = await tx.select({ currency: orgs.defaultCurrency }).from(orgs);
    [plan] = await tx
      .insert(plans)
      .values({ orgId, name: 'Free trial', kind: 'drop_in', trial: true, priceAmount: 0, currency: org!.currency, openGym: false, ...rules })
      .returning();
  }
  await setClassTypes(tx, plan!, trial.classTypeIds);
}

export async function updateLeadSettings(tx: Tx, orgId: string, change: Partial<Settings>): Promise<Settings> {
  const { trial, ...form } = change;
  const { trial: _, ...defaults } = await getLeadSettings(tx);
  await tx.insert(leadSettings).values({ orgId, ...defaults, formSecret: randomBytes(32).toString('base64url') }).onConflictDoNothing();
  // From here on the row is locked, so two people saving at once do not both create the trial.
  await tx.update(leadSettings).set({ orgId, ...form, ...(form.embedOrigins ? { embedOrigins: [...new Set(form.embedOrigins.map(toOrigin))] } : {}) });
  if (trial !== undefined) await saveTrial(tx, orgId, trial);
  await emit(tx, orgId, 'lead_settings.updated', { orgId });
  return getLeadSettings(tx);
}
