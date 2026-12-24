import type { api } from '@openjim/contracts';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { checkinSettings } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';

export type CheckinSettings = z.infer<typeof api.CheckinSettings>;

const DEFAULTS: CheckinSettings = {
  opensMinutesBefore: 30,
  waiverPolicy: 'block',
  membershipPolicy: 'block',
  pastDuePolicy: 'block',
  appCheckin: 'anywhere',
  kioskLookup: true,
  kioskOpenGym: true,
  repeatMinutes: 60,
};

export async function getCheckinSettings(tx: Tx): Promise<CheckinSettings> {
  const [row] = await tx.select().from(checkinSettings);
  if (!row) return DEFAULTS;
  const { orgId: _, ...settings } = row;
  return settings;
}

export async function updateCheckinSettings(tx: Tx, orgId: string, change: Partial<CheckinSettings>): Promise<CheckinSettings> {
  await tx.insert(checkinSettings).values({ orgId, ...DEFAULTS }).onConflictDoNothing();
  if (Object.keys(change).length > 0) await tx.update(checkinSettings).set(change);
  await emit(tx, orgId, 'checkin_settings.updated', { orgId });
  return getCheckinSettings(tx);
}
