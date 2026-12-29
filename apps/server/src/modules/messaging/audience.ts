import type { api } from '@openjim/contracts';
import { and, asc, eq, exists, gt, inArray, isNull, notExists, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { checkins, people, plans, subscriptions } from '../../db/schema.js';
import { badRequest } from '../../lib/errors.js';
import { nameOf } from '../families/relations.js';
import type { Channel, Messenger } from './messenger.js';

export type AudienceFilter = z.infer<typeof api.AudienceFilter>;

const DAY_MS = 86_400_000;

/** Statuses in which someone holds a plan. Past due still counts: they are a member with a payment to sort out. */
export const HELD = ['active', 'past_due'] as const;

/** The person in the surrounding query holds one of these plans. */
export const holdsPlan = (tx: Tx, planIds: string[]): SQL =>
  exists(
    tx
      .select({ one: sql`1` })
      .from(subscriptions)
      .where(and(eq(subscriptions.personId, people.id), inArray(subscriptions.status, [...HELD]), inArray(subscriptions.planId, planIds))),
  );

/** A filter as a condition on `people`. An empty list is the same as leaving it out: no condition. */
export function matches(tx: Tx, filter: AudienceFilter, now: Date): SQL | undefined {
  const since = (days: number) =>
    tx
      .select({ one: sql`1` })
      .from(checkins)
      .where(and(eq(checkins.orgId, people.orgId), eq(checkins.personId, people.id), gt(checkins.checkedInAt, new Date(now.getTime() - days * DAY_MS))));
  return and(
    isNull(people.deletedAt),
    filter.personStatus?.length ? inArray(people.status, filter.personStatus) : undefined,
    filter.planIds?.length ? holdsPlan(tx, filter.planIds) : undefined,
    filter.noCheckinDays ? notExists(since(filter.noCheckinDays)) : undefined,
    filter.checkedInWithinDays ? exists(since(filter.checkedInWithinDays)) : undefined,
  );
}

export const addressee = { id: people.id, userId: people.userId, firstName: people.firstName, lastName: people.lastName, email: people.email, phone: people.phone };

/** Refuse ids that are not plans of this gym: a condition on one would quietly match nobody. */
export async function checkPlans(tx: Tx, planIds: string[] | undefined): Promise<void> {
  const wanted = [...new Set(planIds)];
  if (!wanted.length) return;
  const found = await tx.select({ id: plans.id }).from(plans).where(inArray(plans.id, wanted));
  if (found.length < wanted.length) throw badRequest('One of the chosen plans does not exist');
}

/** Who a broadcast would go to if it were made now, and why the others would not get it. */
export async function previewAudience(
  { db, messenger }: { db: { withOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> }; messenger: Messenger },
  orgId: string,
  channel: Channel,
  filter: AudienceFilter,
  now = new Date(),
) {
  const { org, screened } = await db.withOrg(orgId, async (tx) => {
    await checkPlans(tx, filter.planIds);
    const context = await messenger.orgContext(tx, orgId);
    const group = await tx.select(addressee).from(people).where(matches(tx, filter, now)).orderBy(asc(people.lastName), asc(people.firstName), asc(people.id));
    return { org: context, screened: await messenger.screen(tx, context, channel, group, new Set()) };
  });
  const open = screened.flatMap((s) => (s.reason ? [] : [s.recipient!]));
  const shared = await messenger.sharedBlocks(org, channel, open);
  const skipped = new Map<string, number>();
  for (const s of screened) {
    const reason = s.reason ?? shared.get(s.recipient!);
    if (reason) skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  }
  return {
    total: screened.length,
    reachable: screened.length - [...skipped.values()].reduce((a, b) => a + b, 0),
    skipped: [...skipped].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    sample: screened.slice(0, 5).map(({ person }) => ({ personId: person.id, name: nameOf(person) })),
  };
}
