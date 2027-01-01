import type { api } from '@openjim/contracts';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lte, ne, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { checkins, classSessions, conversationMessages, conversations, locations, messages, orgMembers, people, personActivities, plans, reservations, subscriptions, users } from '../../db/schema.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { uniquely } from '../../lib/pg.js';
import { assertSameRequest, requestHash } from '../../lib/requests.js';
import { localDate } from '../../lib/time.js';
import { orgTimezone } from '../timezone.js';
import { leadContacted, setStage, type PersonRow } from './pipeline.js';

type Lead = z.infer<typeof api.Lead>;
type TimelineEntry = z.infer<typeof api.TimelineEntry>;

const TIMELINE_LIMIT = 100;

const stageOf = (p: PersonRow): Lead['stage'] => (p.status === 'lead' ? p.leadStage : p.leadConvertedAt ? 'won' : null);

const OPEN = and(eq(people.status, 'lead'), ne(people.leadStage, 'lost'))!;
const WON = and(ne(people.status, 'lead'), isNotNull(people.leadConvertedAt))!;

function matching(query: z.infer<typeof api.LeadSummaryQuery>): SQL | undefined {
  const { source, ownerId } = query;
  return and(
    source ? eq(people.leadSource, source) : undefined,
    ownerId === 'none' ? isNull(people.leadOwnerUserId) : ownerId ? eq(people.leadOwnerUserId, ownerId) : undefined,
  );
}

const today = async (tx: Tx, orgId: string) => localDate(new Date(), await orgTimezone(tx, orgId));

/** The end of a phone number, which is the same however its country and spacing are written. */
const digits = (alias: string) => sql.raw(`right(regexp_replace(${alias}.phone, '\\D', '', 'g'), 9)`);

/** Leads with what staff need to work them without opening each profile. */
async function toLeads(tx: Tx, rows: PersonRow[]): Promise<Lead[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const ownerIds = rows.flatMap((r) => r.leadOwnerUserId ?? []);
  const owners = ownerIds.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds)) : [];
  const enquiries = await tx
    .selectDistinctOn([personActivities.personId], { personId: personActivities.personId, at: personActivities.createdAt, message: personActivities.body })
    .from(personActivities)
    .where(and(eq(personActivities.kind, 'enquiry'), inArray(personActivities.personId, ids)))
    .orderBy(personActivities.personId, desc(personActivities.createdAt));
  const trials = await tx
    .selectDistinctOn([reservations.personId], {
      personId: reservations.personId,
      sessionId: classSessions.id,
      name: classSessions.name,
      startsAt: classSessions.startsAt,
      timezone: locations.timezone,
      status: reservations.status,
      checkedIn: isNotNull(checkins.id).mapWith(Boolean),
    })
    .from(reservations)
    .innerJoin(subscriptions, eq(subscriptions.id, reservations.subscriptionId))
    .innerJoin(plans, and(eq(plans.id, subscriptions.planId), eq(plans.trial, true)))
    .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .leftJoin(checkins, and(eq(checkins.sessionId, reservations.sessionId), eq(checkins.personId, reservations.personId)))
    .where(inArray(reservations.personId, ids))
    // A canceled booking matters only when there is no other.
    .orderBy(reservations.personId, sql`${reservations.status} = 'canceled'`, desc(classSessions.startsAt));
  const { rows: others } = await tx.execute<{ of: string; id: string; name: string }>(sql`
    select p.id as "of", o.id, o.first_name || ' ' || o.last_name as name
    from people p
    join people o on o.org_id = p.org_id and o.id <> p.id and o.phone is not null and ${digits('o')} = ${digits('p')}
    where p.id = any(${sql.param(ids)}::uuid[]) and length(${digits('p')}) >= 7
    order by o.created_at, o.id`);

  return rows.map((p) => {
    const enquiry = enquiries.find((e) => e.personId === p.id);
    const trial = trials.find((t) => t.personId === p.id);
    return {
      id: p.id,
      firstName: p.firstName,
      lastName: p.lastName,
      email: p.email,
      phone: p.phone,
      status: p.status,
      stage: stageOf(p),
      source: p.leadSource,
      campaign: p.leadCampaign,
      owner: owners.find((o) => o.id === p.leadOwnerUserId) ?? null,
      lostReason: p.leadLostReason,
      followUpOn: p.followUpOn,
      createdAt: p.createdAt.toISOString(),
      convertedAt: p.leadConvertedAt?.toISOString() ?? null,
      enquiry: enquiry ? { at: enquiry.at.toISOString(), message: enquiry.message } : null,
      trial: trial ? { ...trial, startsAt: trial.startsAt.toISOString() } : null,
      samePhone: others.filter((o) => o.of === p.id).map(({ id, name }) => ({ id, name })),
    };
  });
}

export async function listLeads(tx: Tx, orgId: string, query: z.infer<typeof api.ListLeadsQuery>): Promise<Lead[]> {
  const { stage, due, limit, offset } = query;
  const inStage = stage === 'won' ? WON : stage ? and(eq(people.status, 'lead'), eq(people.leadStage, stage)) : due ? undefined : OPEN;
  const rows = await tx
    .select()
    .from(people)
    .where(and(matching(query), inStage, due ? lte(people.followUpOn, await today(tx, orgId)) : undefined))
    .orderBy(...(due ? [asc(people.followUpOn)] : stage === 'won' ? [desc(people.leadConvertedAt)] : []), desc(people.createdAt), asc(people.id))
    .limit(limit)
    .offset(offset);
  return toLeads(tx, rows);
}

export async function leadSummary(tx: Tx, orgId: string, query: z.infer<typeof api.LeadSummaryQuery>): Promise<z.infer<typeof api.LeadSummary>> {
  const date = await today(tx, orgId);
  const where = matching(query);
  const byStage = await tx.select({ stage: people.leadStage, n: count() }).from(people).where(and(where, eq(people.status, 'lead'))).groupBy(people.leadStage);
  const [won] = await tx.select({ n: count() }).from(people).where(and(where, WON));
  const [due] = await tx.select({ n: count() }).from(people).where(and(where, lte(people.followUpOn, date)));
  const sources = await tx.selectDistinct({ source: people.leadSource }).from(people).where(isNotNull(people.leadSource)).orderBy(asc(people.leadSource)).limit(200);
  const inStage = (stage: PersonRow['leadStage']) => byStage.find((s) => s.stage === stage)?.n ?? 0;
  return {
    today: date,
    stages: { new: inStage('new'), contacted: inStage('contacted'), trial_booked: inStage('trial_booked'), lost: inStage('lost'), won: won!.n },
    due: due!.n,
    sources: sources.map((s) => s.source!),
  };
}

export async function loadPerson(tx: Tx, personId: string, lock = false): Promise<PersonRow> {
  const query = tx.select().from(people).where(eq(people.id, personId));
  const [person] = await (lock ? query.for('update') : query);
  if (!person) throw notFound('Person not found');
  return person;
}

export const getLead = async (tx: Tx, personId: string): Promise<Lead> => (await toLeads(tx, [await loadPerson(tx, personId)]))[0]!;

export async function updateLead(tx: Tx, personId: string, change: z.infer<typeof api.UpdateLeadBody>, byUserId: string): Promise<Lead> {
  const person = await loadPerson(tx, personId, true);
  const { stage, lostReason, source, ownerUserId, followUpOn } = change;
  if (stage && person.status !== 'lead') throw conflict('This person is not a lead');
  if (lostReason && (stage ?? person.leadStage) !== 'lost') throw badRequest('Only a lost lead has a reason for it');
  if (ownerUserId) {
    const [member] = await tx.select({ id: orgMembers.userId }).from(orgMembers).where(eq(orgMembers.userId, ownerUserId));
    if (!member) throw badRequest('The owner must be a staff member');
  }
  if (stage || lostReason !== undefined) {
    const to = stage ?? person.leadStage;
    const reason = to !== 'lost' ? null : lostReason === undefined ? person.leadLostReason : lostReason || null;
    await setStage(tx, person, to, { byUserId, reason });
  }
  const fields = {
    ...(source !== undefined ? { leadSource: source } : {}),
    ...(ownerUserId !== undefined ? { leadOwnerUserId: ownerUserId } : {}),
    ...(followUpOn !== undefined ? { followUpOn } : {}),
  };
  if (Object.keys(fields).length) await tx.update(people).set(fields).where(eq(people.id, personId));
  return getLead(tx, personId);
}

export async function logActivity(tx: Tx, personId: string, entry: z.infer<typeof api.LogActivityBody>, byUserId: string): Promise<void> {
  const { orgId } = await loadPerson(tx, personId, true);
  const { requestId, ...asked } = entry;
  const { kind, body, followUpOn } = asked;
  const hash = requestHash(asked);
  // An enquiry has ids of its own. The person is locked, so the same request sent twice at once finds the first here.
  const [earlier] = await tx.select().from(personActivities).where(and(eq(personActivities.requestId, requestId), inArray(personActivities.kind, ['note', 'call'])));
  if (earlier) {
    if (earlier.personId !== personId) throw conflict('This request id was already used for something else');
    return assertSameRequest(earlier, hash);
  }
  await uniquely('This request id was already used for something else', tx.insert(personActivities).values({ orgId, personId, kind, body, byUserId, requestId, requestHash: hash }));
  if (followUpOn !== undefined) await tx.update(people).set({ followUpOn }).where(eq(people.id, personId));
  if (kind === 'call') await leadContacted(tx, personId, byUserId);
}

/** What has happened with a person, newest first. */
export async function timeline(tx: Tx, personId: string, opts: { withMessages: boolean; withInbox: boolean }): Promise<TimelineEntry[]> {
  await loadPerson(tx, personId);
  const blank = { by: null, body: null, enquiry: null, stage: null, message: null, session: null };
  const activities = await tx
    .select({ activity: personActivities, by: users.name })
    .from(personActivities)
    .leftJoin(users, eq(users.id, personActivities.byUserId))
    .where(eq(personActivities.personId, personId))
    .orderBy(desc(personActivities.createdAt))
    .limit(TIMELINE_LIMIT);
  const sent = opts.withMessages
    ? await tx
        // Not whole rows: an email carries its text and HTML.
        .select({
          message: { id: messages.id, createdAt: messages.createdAt, channel: messages.channel, subject: messages.subject, status: messages.status },
          by: users.name,
        })
        .from(messages)
        .leftJoin(users, eq(users.id, messages.sentByUserId))
        .where(eq(messages.personId, personId))
        .orderBy(desc(messages.createdAt))
        .limit(TIMELINE_LIMIT)
    : [];
  // What they wrote. The gym's emails and texts are above; its answers in the app are only here.
  const inbox = opts.withInbox
    ? await tx
        .select({ entry: conversationMessages, by: users.name })
        .from(conversationMessages)
        .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
        .leftJoin(users, eq(users.id, conversationMessages.authorUserId))
        .where(and(eq(conversations.personId, personId), isNull(conversationMessages.messageId)))
        .orderBy(desc(conversationMessages.createdAt))
        .limit(TIMELINE_LIMIT)
    : [];
  const booked = await tx
    .select({ reservation: reservations, session: classSessions, timezone: locations.timezone, trial: plans.trial })
    .from(reservations)
    .innerJoin(classSessions, eq(classSessions.id, reservations.sessionId))
    .innerJoin(locations, eq(locations.id, classSessions.locationId))
    .leftJoin(subscriptions, eq(subscriptions.id, reservations.subscriptionId))
    .leftJoin(plans, eq(plans.id, subscriptions.planId))
    .where(eq(reservations.personId, personId))
    .orderBy(desc(reservations.createdAt))
    .limit(TIMELINE_LIMIT);
  const visits = await tx
    .select({ checkin: checkins, session: classSessions, timezone: locations.timezone })
    .from(checkins)
    .innerJoin(locations, eq(locations.id, checkins.locationId))
    .leftJoin(classSessions, eq(classSessions.id, checkins.sessionId))
    .where(eq(checkins.personId, personId))
    .orderBy(desc(checkins.checkedInAt))
    .limit(TIMELINE_LIMIT);

  const entries: TimelineEntry[] = [
    ...activities.map(({ activity: a, by }) => ({
      ...blank,
      id: a.id,
      kind: a.kind,
      at: a.createdAt.toISOString(),
      by,
      body: a.body,
      enquiry: a.kind === 'enquiry' ? (a.data as TimelineEntry['enquiry']) : null,
      stage: a.kind === 'stage' ? (a.data as TimelineEntry['stage']) : null,
    })),
    ...sent.map(({ message: m, by }) => ({
      ...blank,
      id: m.id,
      kind: 'message' as const,
      at: m.createdAt.toISOString(),
      by,
      message: { channel: m.channel, subject: m.subject, status: m.status },
    })),
    ...inbox.map(({ entry: e, by }) => ({
      ...blank,
      id: e.id,
      kind: e.fromGym ? ('message' as const) : ('received' as const),
      at: e.createdAt.toISOString(),
      by,
      body: e.fromGym ? null : e.body.slice(0, 200).toWellFormed(),
      message: { channel: e.channel, subject: e.subject, status: e.fromGym ? 'sent' : 'received' },
    })),
    ...booked.map(({ reservation: r, session: s, timezone, trial }) => ({
      ...blank,
      id: r.id,
      kind: 'booking' as const,
      at: r.createdAt.toISOString(),
      session: { id: s.id, name: s.name, startsAt: s.startsAt.toISOString(), timezone, status: r.status, trial: trial ?? false },
    })),
    ...visits.map(({ checkin: c, session: s, timezone }) => ({
      ...blank,
      id: c.id,
      kind: 'checkin' as const,
      at: c.checkedInAt.toISOString(),
      session: s && { id: s.id, name: s.name, startsAt: s.startsAt.toISOString(), timezone, status: null, trial: false },
    })),
  ];
  return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, TIMELINE_LIMIT);
}
