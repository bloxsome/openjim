import type { api } from '@openjim/contracts';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { billingSettings } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';

export type BillingSettings = z.infer<typeof api.BillingSettings>;

const DEFAULTS: BillingSettings = { billingDay: null, memberHolds: 'off', memberHoldMaxDays: 90, memberHoldsPerYear: 2, memberPlanChanges: 'off' };

export async function getBillingSettings(tx: Tx): Promise<BillingSettings> {
  const [row] = await tx.select().from(billingSettings);
  if (!row) return DEFAULTS;
  const { orgId: _, ...settings } = row;
  return settings;
}

export async function updateBillingSettings(tx: Tx, orgId: string, change: Partial<BillingSettings>): Promise<BillingSettings> {
  await tx.insert(billingSettings).values({ orgId, ...DEFAULTS }).onConflictDoNothing();
  if (Object.keys(change).length > 0) await tx.update(billingSettings).set(change);
  await emit(tx, orgId, 'billing_settings.updated', { orgId });
  return getBillingSettings(tx);
}
