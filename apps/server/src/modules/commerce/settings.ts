import type { api } from '@openjim/contracts';
import { CommerceAccessError, type CommerceProvider, type OutsideAccount } from '@openjim/provider-kit';
import { and, count, desc, eq, inArray, isNotNull, isNull, ne, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Database, Tx } from '../../db/client.js';
import { commerceConnections, commerceLinks, commerceLocations, commerceLog, commerceVariants, locations, orgs, products, users } from '../../db/schema.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { foresee, hereNow } from './catalogue.js';
import { connectionOf, lookNow } from './connection.js';

type Settings = z.infer<typeof api.CommerceSettingsBody>;

/** Ask the outside till something while a person waits for the answer. */
export async function ask<T>(provider: CommerceProvider, question: Promise<T>): Promise<T> {
  try {
    return await question;
  } catch (err) {
    if (err instanceof CommerceAccessError) throw badRequest(err.message);
    throw new HttpError(502, 'commerce_unavailable', `${provider.displayName} did not answer. Try again in a moment.`);
  }
}

/** Check the settings against both sides. Returns the account and the names of its locations. */
async function check(db: Database, orgId: string, provider: CommerceProvider, { locations: wanted }: Settings): Promise<{ account: OutsideAccount; nameOf: Map<string, string> }> {
  for (const side of ['locationId', 'externalId'] as const) {
    if (new Set(wanted.map((l) => l[side])).size !== wanted.length) throw badRequest('Each location can be chosen once');
  }
  const { currency, own } = await db.withOrg(orgId, async (tx) => ({
    currency: (await tx.select({ currency: orgs.defaultCurrency }).from(orgs))[0]!.currency,
    own: await tx.select({ id: locations.id }).from(locations).where(inArray(locations.id, wanted.map((l) => l.locationId))),
  }));
  if (own.length !== wanted.length) throw badRequest('Unknown location');
  const account = await ask(provider, provider.readAccount(orgId));
  for (const { externalId } of wanted) {
    const there = account.locations.find((l) => l.id === externalId);
    if (!there?.active) throw badRequest(`${there?.name ?? 'That location'} is not open in ${provider.displayName}. Choose another one`);
    if (there.currency !== currency) throw badRequest(`${there.name} sells in ${there.currency} in ${provider.displayName}, and your gym’s prices are in ${currency}`);
  }
  return { account, nameOf: new Map(account.locations.map((l) => [l.id, l.name])) };
}

type Pair = Settings['locations'][number];
const samePair = (a: Pair, b: Pair) => a.locationId === b.locationId && a.externalId === b.externalId;

export async function previewSettings(db: Database, orgId: string, provider: CommerceProvider, settings: Settings) {
  await check(db, orgId, provider, settings);
  const items = await ask(provider, provider.listItems(orgId, settings.locations.map((l) => l.externalId)));
  const { currency, ...here } = await db.withOrg(orgId, hereNow);
  return foresee(settings.owner, provider.displayName, currency, here, items);
}

export async function saveSettings(db: Database, orgId: string, userId: string, provider: CommerceProvider, settings: Settings): Promise<void> {
  const { account, nameOf } = await check(db, orgId, provider, settings);
  await db.withOrg(orgId, async (tx) => {
    const [before] = await tx.select().from(commerceConnections).for('update');
    if (before && (before.provider !== provider.id || before.accountId !== account.accountId)) {
      throw conflict(`This gym is connected to another ${provider.displayName} account. Disconnect that one first`);
    }
    const now = new Date();
    const values = { owner: settings.owner, settingsId: randomUUID(), catalogueDueAt: now, stockDueAt: now, syncingUntil: null, failedAttempts: 0 };
    await tx
      .insert(commerceConnections)
      .values({ orgId, provider: provider.id, accountId: account.accountId, connectedByUserId: userId, ...values })
      .onConflictDoUpdate({ target: commerceConnections.orgId, set: values });

    // A location that is paired differently has nothing left of what was agreed about the old pair.
    const known = await tx.select().from(commerceLocations);
    const dropped = known.filter((k) => !settings.locations.some((l) => samePair(k, l))).map((k) => k.locationId);
    if (dropped.length) await tx.delete(commerceLocations).where(inArray(commerceLocations.locationId, dropped));
    const added = settings.locations.filter((l) => !known.some((k) => samePair(k, l)));
    if (added.length) {
      await tx.insert(commerceLocations).values(added.map(({ locationId, externalId }) => ({ orgId, locationId, externalId, externalName: nameOf.get(externalId)! })));
    }

    // What was to be added was meant for the other direction, and everything has to be compared with the new locations.
    if (before && before.owner !== settings.owner) await tx.delete(commerceLinks).where(eq(commerceLinks.state, 'create'));
    await tx.update(commerceLinks).set({ agreed: null });
  });
}

/** Forget the other side. Products, stock and its history stay as they are. */
export async function disconnect(tx: Tx): Promise<void> {
  const gone = await tx.delete(commerceConnections).returning();
  if (!gone.length) throw notFound('Nothing is connected');
}

export async function describeConnection(tx: Tx, displayName: (provider: string) => string, now: Date) {
  const connection = await connectionOf(tx);
  if (!connection) return null;
  const { provider, owner, syncingUntil, catalogueDueAt, stockDueAt, failedAttempts, lastSyncedAt } = connection;
  const isDue = (at: Date | null) => at !== null && at <= now;
  const [problems] = await tx.select({ n: count() }).from(commerceLog).where(and(isNotNull(commerceLog.problemKey), isNull(commerceLog.resolvedAt)));
  const [linked] = await tx.select({ n: count() }).from(commerceLinks).where(eq(commerceLinks.state, 'linked'));
  return {
    provider,
    displayName: displayName(provider),
    owner,
    locations: (await tx.select().from(commerceLocations)).map(({ locationId, externalId, externalName }) => ({ locationId, externalId, externalName })),
    busy: isDue(catalogueDueAt) || isDue(stockDueAt) || (syncingUntil !== null && syncingUntil > now),
    lastSyncedAt: lastSyncedAt?.toISOString() ?? null,
    nextAttemptAt: failedAttempts ? (stockDueAt?.toISOString() ?? null) : null,
    problems: problems!.n,
    linked: linked!.n,
  };
}

// The log --------------------------------------------------------------------------

export async function listLog(tx: Tx, openOnly: boolean, limit: number, offset: number) {
  const isOpen = and(isNotNull(commerceLog.problemKey), isNull(commerceLog.resolvedAt));
  const rows = await tx
    .select({ entry: commerceLog, product: products.name, by: users.name })
    .from(commerceLog)
    .leftJoin(products, eq(products.id, commerceLog.productId))
    .leftJoin(users, eq(users.id, commerceLog.resolvedByUserId))
    .where(openOnly ? isOpen : undefined)
    .orderBy(desc(commerceLog.createdAt), desc(commerceLog.id))
    .limit(limit)
    .offset(offset);
  return rows.map(({ entry: e, product, by }) => ({
    id: e.id,
    scope: e.scope,
    message: e.message,
    product: e.productId ? { id: e.productId, name: product! } : null,
    createdAt: e.createdAt.toISOString(),
    problem: e.problemKey ? { resolvedAt: e.resolvedAt?.toISOString() ?? null, resolvedBy: by, actions: e.actions, candidates: e.candidates } : null,
  }));
}

/** Do what a person decided about a problem. The next sync, which is due at once, acts on it. */
export async function resolve(tx: Tx, orgId: string, userId: string, entryId: string, decision: z.infer<typeof api.ResolveCommerceProblemBody>): Promise<void> {
  const [problem] = await tx.select().from(commerceLog).where(eq(commerceLog.id, entryId)).for('update');
  if (!problem?.problemKey) throw notFound('Problem not found');
  if (problem.resolvedAt) throw conflict('This has been settled already');
  const { action } = decision;
  if (!problem.actions.includes(action)) throw badRequest('That does not help with this problem');
  const { productId, externalId } = problem;
  const name = problem.subject ?? '';

  if (action === 'exclude') await exclude(tx, orgId, linkOf(productId, externalId), { productId, externalId, name });
  else {
    // What was linked is gone from the other side, or there was no link yet.
    await tx.delete(commerceLinks).where(linkOf(productId, externalId));
    const candidateId = action === 'link' ? decision.candidateId : undefined;
    if (candidateId && !problem.candidates.some((c) => c.id === candidateId)) throw badRequest('Choose one of the products listed');
    const pair = externalId ? { externalId, productId: candidateId ?? null } : { productId, externalId: candidateId ?? null };
    try {
      await tx.insert(commerceLinks).values({ orgId, state: candidateId ? 'linked' : 'create', ...pair, name });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('That one has been linked with something else meanwhile');
      throw err;
    }
  }
  await tx.update(commerceLog).set({ resolvedAt: new Date(), resolvedByUserId: userId }).where(eq(commerceLog.id, entryId));
  await lookNow(tx);
}

/** The link of a product, or else of an item. */
const linkOf = (productId: string | null, externalId: string | null): SQL => (productId ? eq(commerceLinks.productId, productId) : eq(commerceLinks.externalId, externalId!));

async function exclude(tx: Tx, orgId: string, which: SQL, about?: { productId: string | null; externalId: string | null; name: string }): Promise<void> {
  const [link] = await tx.update(commerceLinks).set({ state: 'excluded', agreed: null }).where(which).returning();
  if (link) await tx.delete(commerceVariants).where(eq(commerceVariants.linkId, link.id));
  else if (about) await tx.insert(commerceLinks).values({ orgId, state: 'excluded', ...about });
  else throw notFound('Link not found');
}

export async function listLinks(tx: Tx) {
  const rows = await tx.select({ link: commerceLinks, product: products.name }).from(commerceLinks).leftJoin(products, eq(products.id, commerceLinks.productId)).orderBy(commerceLinks.name);
  return rows.map(({ link, product }) => ({ id: link.id, state: link.state, name: link.name, product: link.productId ? { id: link.productId, name: product! } : null }));
}

/** Stop keeping one product alike, or start again: then it is matched anew, as on the first day. */
export async function setExcluded(tx: Tx, orgId: string, linkId: string, excluded: boolean): Promise<void> {
  if (excluded) await exclude(tx, orgId, eq(commerceLinks.id, linkId));
  else {
    const gone = await tx.delete(commerceLinks).where(and(eq(commerceLinks.id, linkId), ne(commerceLinks.state, 'linked'))).returning();
    if (!gone.length) throw notFound('Link not found');
  }
  await lookNow(tx);
}
