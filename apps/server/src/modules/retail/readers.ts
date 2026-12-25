import type { api } from '@openjim/contracts';
import type { CardReader } from '@openjim/provider-kit';
import { and, asc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { cardReaders, locations, orgs } from '../../db/schema.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { account, type BillingDeps } from '../billing/provider.js';
import { readerProvider, type ReaderProvider } from '../billing/reader-payments.js';
import { assertLocation } from '../schedule.service.js';

/** The payment provider in use, if it can take a card on a reader. */
export async function readersOf(deps: BillingDeps, orgId: string): Promise<ReaderProvider | undefined> {
  const [org] = await deps.db.withOrg(orgId, (tx) => tx.select({ provider: orgs.paymentProvider }).from(orgs));
  return readerProvider(deps, orgId, org?.provider);
}

/** Readers connected through this provider. The ones of a provider used before are kept, for when the gym goes back to it. */
export const connectedReaders = (tx: Tx, providerId: string, locationId?: string) =>
  tx
    .select({ reader: cardReaders, location: { id: locations.id, name: locations.name } })
    .from(cardReaders)
    .innerJoin(locations, eq(locations.id, cardReaders.locationId))
    .where(and(eq(cardReaders.provider, providerId), locationId ? eq(cardReaders.locationId, locationId) : undefined))
    .orderBy(asc(cardReaders.label), asc(cardReaders.createdAt));

export async function readerSettings(deps: BillingDeps, orgId: string) {
  const provider = await readersOf(deps, orgId);
  if (!provider) return { supported: false, readers: [], available: [] };
  const connected = await deps.db.withOrg(orgId, (tx) => connectedReaders(tx, provider.id));
  const known: CardReader[] | undefined = await provider.listReaders(account(orgId)).catch(() => undefined);
  const mine = new Set(connected.map((c) => c.reader.providerReaderId));
  return {
    supported: true,
    readers: connected.map(({ reader, location }) => ({
      id: reader.id,
      label: reader.label,
      location,
      online: known?.find((k) => k.providerReaderId === reader.providerReaderId)?.online ?? null,
    })),
    available: (known ?? []).filter((k) => !mine.has(k.providerReaderId)).map(({ providerReaderId, label }) => ({ providerReaderId, label })),
  };
}

export async function connectReader(deps: BillingDeps, orgId: string, input: z.infer<typeof api.ConnectReaderBody>): Promise<void> {
  const provider = await readersOf(deps, orgId);
  if (!provider) throw conflict('The payment provider in use cannot take cards in person');
  await deps.db.withOrg(orgId, (tx) => assertLocation(tx, input.locationId));
  let providerReaderId: string;
  if ('providerReaderId' in input.reader) {
    ({ providerReaderId } = input.reader);
    if (!(await provider.listReaders(account(orgId))).some((r) => r.providerReaderId === providerReaderId)) throw badRequest('The payment provider does not know this reader');
  } else {
    // The adapter says in words what is wrong with a code; there is nothing to add to that.
    ({ providerReaderId } = await provider.registerReader(account(orgId), { registrationCode: input.reader.registrationCode, label: input.label }).catch((err: unknown) => {
      throw badRequest(err instanceof Error ? err.message : String(err));
    }));
  }
  try {
    await deps.db.withOrg(orgId, (tx) => tx.insert(cardReaders).values({ orgId, locationId: input.locationId, provider: provider.id, providerReaderId, label: input.label }));
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('This reader is already connected');
    throw err;
  }
}

export async function disconnectReader(tx: Tx, readerId: string): Promise<void> {
  const [gone] = await tx.delete(cardReaders).where(eq(cardReaders.id, readerId)).returning({ id: cardReaders.id });
  if (!gone) throw notFound('Card reader not found');
}
