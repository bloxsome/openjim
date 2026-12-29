import type { api } from '@openjim/contracts';
import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Config } from '../../config.js';
import type { Db, Tx } from '../../db/client.js';
import { documentVersions, locations, orgs, people, plans, subscriptions, trialLinks, trials } from '../../db/schema.js';
import { emit } from '../../events/outbox.js';
import { hashToken, newSessionToken } from '../../lib/crypto.js';
import { formatClock, formatDay } from '../../lib/format.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { localDate } from '../../lib/time.js';
import { book, cancelReservation, upcomingReservations } from '../attendance.service.js';
import { addLocalDays } from '../billing/periods.js';
import { coveredBy, missingRequiredDocuments } from '../eligibility.js';
import type { MessageRow, Messenger } from '../messaging/messenger.js';
import { getSessionsByIds, listSessions, lockSession, MAX_LIST_RANGE_DAYS, type SessionView } from '../schedule.service.js';
import { orgTimezone } from '../timezone.js';
import { setStage, type PersonRow } from './pipeline.js';
import { trialPlan } from './settings.js';

/**
 * Free trials. The first booking gives the lead a drop-in at no cost (the
 * gym's trial plan); everything after that is ordinary booking and coverage.
 */

export interface TrialDeps {
  config: Config;
  messenger: Messenger;
}

const LINK_DAYS = 30;
type Refusal = NonNullable<z.infer<typeof api.Trial>['refusal']>;
type PlanRow = typeof plans.$inferSelect;
type Held = typeof subscriptions.$inferSelect;

const REFUSALS: Record<Refusal['reason'], string> = {
  trial_off: 'This gym does not offer free trials at the moment.',
  trial_member: 'Free trials are for people who are new to this gym.',
  trial_used: 'The free trial has been used.',
  trial_ended: 'The free trial has ended.',
};

/** One mailbox, however it is written: capitals and a "+tag" make no difference to where mail arrives. */
const mailboxOf = (email: string): string => email.trim().toLowerCase().replace(/\+[^@]*@/, '@');

type State =
  /** `held` is missing until the first booking. */
  | { plan: PlanRow; held?: Held | undefined; reason?: undefined }
  | { reason: Refusal['reason']; held?: Held };

/** Where a person stands with their one free trial. */
export async function trialState(tx: Tx, person: PersonRow, now: Date): Promise<State> {
  const plan = await trialPlan(tx);
  // Also someone who was a member and has been put back to lead.
  if (person.status !== 'lead' || person.leadConvertedAt) return { reason: 'trial_member' };
  const [held] = plan ? await tx.select().from(subscriptions).where(and(eq(subscriptions.personId, person.id), eq(subscriptions.planId, plan.id))) : [];
  if (plan && held) {
    if (held.creditsRemaining === 0) return { reason: 'trial_used', held };
    if (held.status !== 'active' || held.currentPeriodEnd! <= now) return { reason: 'trial_ended', held };
    return { plan, held };
  }
  if (!plan?.active) return { reason: 'trial_off' };
  const [used] = person.email ? await tx.select({ personId: trials.personId }).from(trials).where(eq(trials.emailKey, mailboxOf(person.email))) : [];
  return used ? { reason: 'trial_used' } : { plan };
}

const refused = (reason: Refusal['reason']) => new HttpError(409, reason, REFUSALS[reason]);

/** The state of someone who can book with their trial; refuses everyone else. */
export async function assertTrial(tx: Tx, person: PersonRow, now: Date): Promise<Extract<State, { plan: PlanRow }>> {
  const state = await trialState(tx, person, now);
  if (state.reason) throw refused(state.reason);
  return state;
}

/** Give a lead their trial. Of several attempts at once, for one person or one mailbox, the database lets one through. */
async function startTrial(tx: Tx, person: PersonRow, plan: PlanRow, now: Date): Promise<void> {
  const { orgId, id: personId } = person;
  const [first] = await tx
    .insert(trials)
    .values({ orgId, personId, emailKey: person.email && mailboxOf(person.email) })
    .onConflictDoNothing()
    .returning();
  if (!first) {
    // Theirs was started a moment ago, or this throws.
    await assertTrial(tx, person, now);
    return;
  }
  const zone = await orgTimezone(tx, orgId);
  const [sub] = await tx
    .insert(subscriptions)
    .values({
      orgId,
      personId,
      planId: plan.id,
      status: 'active',
      priceAmount: 0,
      currency: plan.currency,
      startedAt: now,
      currentPeriodStart: now,
      currentPeriodEnd: addLocalDays(now, plan.expiresAfterDays!, zone),
      creditsRemaining: plan.classCredits,
      billingTimezone: zone,
    })
    .returning();
  await emit(tx, orgId, 'trial.started', { personId, subscriptionId: sub!.id });
}

// Links -----------------------------------------------------------------------

/** A new link for a lead. Earlier ones keep working, because people open whichever message they find first. */
async function issueLink(tx: Tx, config: Config, person: PersonRow, now: Date): Promise<string> {
  const { token, tokenHash } = newSessionToken();
  await tx.delete(trialLinks).where(and(eq(trialLinks.personId, person.id), lt(trialLinks.expiresAt, now)));
  await tx.insert(trialLinks).values({
    tokenHash,
    orgId: person.orgId,
    personId: person.id,
    email: person.email && person.email.toLowerCase(),
    expiresAt: new Date(now.getTime() + LINK_DAYS * 86_400_000),
  });
  // After the #, so that it reaches neither server logs nor other sites.
  return `${config.publicWebUrl}/trial#${token}`;
}

/** A link for a lead to spend what is left of the trial they have begun, or nothing if they cannot book with it. */
export async function linkToHeldTrial(tx: Tx, config: Config, person: PersonRow, now: Date): Promise<string | undefined> {
  const state = await trialState(tx, person, now);
  return state.held && !state.reason ? issueLink(tx, config, person, now) : undefined;
}

/** Send a lead the link to choose a class with. */
export async function inviteToTrial(
  tx: Tx,
  { config, messenger }: TrialDeps,
  person: PersonRow,
  opts: { now: Date; key?: string; sentByUserId?: string },
): Promise<{ url: string; message: MessageRow }> {
  const url = await issueLink(tx, config, person, opts.now);
  const message = await messenger.enqueue(tx, person.orgId, {
    template: { key: 'lead.trial_invite' },
    personId: person.id,
    data: { link: { url, expires: `${LINK_DAYS} days` } },
    key: opts.key ?? `lead.trial_invite:${hashToken(url)}`,
    ...(opts.sentByUserId ? { sentByUserId: opts.sentByUserId } : {}),
  });
  // Defined because the template cannot be switched off.
  return { url, message: message! };
}

/** Whose link this is. */
export async function findLink(system: Db, token: string): Promise<{ orgId: string; personId: string }> {
  const [link] = await system
    .select({ orgId: trialLinks.orgId, personId: trialLinks.personId })
    .from(trialLinks)
    .innerJoin(people, eq(people.id, trialLinks.personId))
    .where(
      and(
        eq(trialLinks.tokenHash, hashToken(token)),
        gt(trialLinks.expiresAt, new Date()),
        sql`${trialLinks.email} is not distinct from lower(${people.email})`,
      ),
    );
  if (!link) throw notFound('This link has expired or is not complete. Ask the gym for a new one.');
  return link;
}

/** The lead behind a link. A link does no more for someone who has become a member, whose account has a password. */
export async function leadOfLink(tx: Tx, personId: string): Promise<PersonRow> {
  const [person] = await tx.select().from(people).where(eq(people.id, personId));
  if (person?.status !== 'lead') throw new HttpError(409, 'trial_member', 'You are a member now. Sign in to book your classes.');
  return person;
}

// What a lead can do ------------------------------------------------------------

export async function trialView(tx: Tx, person: PersonRow, now: Date): Promise<z.infer<typeof api.Trial>> {
  const state = await trialState(tx, person, now);
  const [org] = await tx.select({ name: orgs.name, slug: orgs.slug, brandColor: orgs.brandColor }).from(orgs);
  const timezone = await orgTimezone(tx, person.orgId);
  const places = new Map((await tx.select().from(locations)).map((l) => [l.id, l.name]));
  const toSession = (s: SessionView) => ({
    id: s.id,
    name: s.name,
    classType: s.classType?.name ?? null,
    startsAt: s.startsAt.toISOString(),
    endsAt: s.endsAt.toISOString(),
    location: places.get(s.locationId)!,
    timezone: s.timezone,
  });

  const booked = (await upcomingReservations(tx, person.id, now)).filter((r) => r.status === 'booked');
  const bookedSessions = await getSessionsByIds(tx, booked.map((r) => r.sessionId));
  const bookings = booked.map((r) => ({ reservationId: r.id, checkedIn: r.checkedIn, session: toSession(bookedSessions.get(r.sessionId)!) }));

  let sessions: SessionView[] = [];
  if (!state.reason) {
    const until = state.held?.currentPeriodEnd ?? addLocalDays(now, state.plan.expiresAfterDays!, timezone);
    const latest = new Date(Math.min(until.getTime(), now.getTime() + MAX_LIST_RANGE_DAYS * 86_400_000));
    const upcoming = await listSessions(tx, { from: now.toISOString(), to: latest.toISOString() }, { scheduledOnly: true });
    const free = upcoming.filter((s) => s.startsAt > now && s.bookedCount < s.capacity && !bookedSessions.has(s.id));
    sessions = await coveredBy(tx, state.plan, free);
  }

  const missing = await missingRequiredDocuments(tx, person.id);
  const texts = missing.length
    ? await tx.select().from(documentVersions).where(inArray(documentVersions.documentId, missing.map((d) => d.id))).orderBy(asc(documentVersions.version))
    : [];
  return {
    gym: { ...org!, timezone },
    firstName: person.firstName,
    refusal: state.reason ? { reason: state.reason, message: REFUSALS[state.reason] } : null,
    classesLeft: state.reason ? 0 : (state.held?.creditsRemaining ?? state.plan.classCredits!),
    endsAt: state.held?.currentPeriodEnd?.toISOString() ?? null,
    documents: missing.map((d) => ({ ...d, body: texts.find((t) => t.documentId === d.id && t.version === d.version)!.body })),
    bookings,
    sessions: sessions.map(toSession),
  };
}

/** Book a class with a lead's free trial, by the rules of any other booking, and tell them. */
export async function bookTrial(
  tx: Tx,
  { config, messenger }: TrialDeps,
  input: { person: PersonRow; sessionId: string; byUserId: string | null; signLater: boolean; now: Date },
): Promise<void> {
  const { sessionId, now } = input;
  const session = await lockSession(tx, sessionId);
  if (!session) throw notFound('Class not found');
  const state = await assertTrial(tx, input.person, now);
  if (!state.held) await startTrial(tx, input.person, state.plan, now);
  const reservation = await book(tx, session, input.person.id, { override: false, signLater: input.signLater, now });
  // Someone without an account would not see that a place came free.
  if (reservation.status === 'waitlisted') throw new HttpError(409, 'class_full', 'This class is full. Choose another one.');

  const [person] = await tx.select().from(people).where(eq(people.id, input.person.id)).for('update');
  await setStage(tx, person!, 'trial_booked', { byUserId: input.byUserId });
  const [location] = await tx.select().from(locations).where(eq(locations.id, session.locationId));
  await messenger.enqueue(tx, session.orgId, {
    template: { key: 'lead.trial_booked' },
    personId: person!.id,
    data: {
      class: { name: session.name, date: formatDay(session.startsAt, location!.timezone), time: formatClock(session.startsAt, location!.timezone), location: location!.name },
      link: { url: await issueLink(tx, config, person!, now) },
    },
    key: trialBookedKey(reservation.id),
    ...(input.byUserId ? { sentByUserId: input.byUserId } : {}),
  });
}

/** The key of the message about a trial booking, which stands in for the usual confirmation. */
export const trialBookedKey = (reservationId: string) => `lead.trial_booked:${reservationId}`;

/** The lead takes a booking back. The class returns to their trial, and staff are reminded to ask. */
export async function cancelTrialBooking(tx: Tx, person: PersonRow, reservationId: string, now: Date): Promise<void> {
  await cancelReservation(tx, reservationId, { asPersonId: person.id, now });
  await tx.update(people).set({ followUpOn: localDate(now, await orgTimezone(tx, person.orgId)) }).where(eq(people.id, person.id));
}
