import type { api, DomainEvent, EventType } from '@openjim/contracts';
import { and, eq, gt, inArray, lte, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database, Tx } from '../../db/client.js';
import { automationRuns, automations, checkins, messageTemplates, people, subscriptions } from '../../db/schema.js';
import type { EventSubscriber, SubscriberDeps } from '../../events/subscribers.js';
import { HELD, holdsPlan } from './audience.js';
import type { Messenger } from './messenger.js';
import { CALLED_OFF } from './objections.js';

/**
 * The automation engine. A trigger starts a run for one person; the run holds
 * its place and when its next step is due, and only then is a message written.
 * That is why edits, pausing and conditions apply to people already in one.
 *
 * What is due is decided here and nowhere else, by two callers: the event
 * subscriber (at once) and the `messages.automations` job (every five minutes).
 *
 * Locks are always taken automation first, then run. Pausing, editing and
 * deleting lock the automation too, so a step is either written before they
 * begin, and then canceled by them, or not at all.
 */

export type AutomationRow = typeof automations.$inferSelect;
type RunRow = typeof automationRuns.$inferSelect;
export type Trigger = z.infer<typeof api.AutomationTrigger>;
export type Conditions = z.infer<typeof api.AutomationConditions>;
export interface EngineDeps {
  db: Database;
  messenger: Messenger;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/**
 * A step this late (the automation was paused, or the server was down) is passed
 * over: a welcome a week after the fact is worse than none. The steps after it
 * keep the times they would have had.
 */
const TOO_LATE_MS = DAY_MS;
/** How long after someone reaches the "no check-in" threshold they can still enter. See `lapsed`. */
const LAPSE_WINDOW_MS = DAY_MS;

// Who a trigger picks -----------------------------------------------------------

/** Which event each trigger comes from; no_checkin is the absence of one, so the job looks for it. */
const EVENTS: Record<Exclude<Trigger['type'], 'no_checkin'>, EventType[]> = {
  lead_created: ['person.created'],
  member_joined: ['person.created', 'person.updated'],
  membership_started: ['subscription.started'],
  membership_ended: ['subscription.ended'],
  first_checkin: ['checkin.created'],
  credits_left: ['subscription.credit_used'],
};

/** A free trial is held like a membership but is none: its end calls for no win-back. */
const TRIALS = sql`(select id from plans where trial)`;

/** What must be true of an event `e` (and its subscription `s`) for it to be this trigger. */
function isTrigger(trigger: Exclude<Trigger, { type: 'no_checkin' }>): SQL {
  switch (trigger.type) {
    case 'lead_created':
      return sql`e.payload ->> 'status' = 'lead'`;
    case 'member_joined':
      // person.updated is sent for any change to a profile, so look at what the person was before it.
      return sql`e.payload ->> 'status' = 'active' and (e.type = 'person.created' or (
        select b.payload ->> 'status' from outbox_events b
        where b.type in ('person.created', 'person.updated') and b.payload ->> 'personId' = e.payload ->> 'personId' and b.occurred_at < e.occurred_at
        order by b.occurred_at desc limit 1) = 'lead')`;
    case 'membership_started':
      return sql`s.id is not null`;
    case 'membership_ended':
      // The last one to end counts. Comparing (time, id) picks exactly one of several that ended together.
      return sql`s.ended_at is not null and s.plan_id not in ${TRIALS} and not exists (
        select 1 from subscriptions o
        where o.plan_id not in ${TRIALS} and o.person_id = s.person_id and o.id <> s.id and o.started_at <= s.ended_at
          and (o.ended_at is null or (o.ended_at, o.id) > (s.ended_at, s.id)))`;
    case 'first_checkin':
      return sql`exists (
        select 1 from checkins c
        where c.id = (e.payload ->> 'checkinId')::uuid and not exists (
          select 1 from checkins f where f.person_id = c.person_id and (f.checked_in_at, f.id) < (c.checked_in_at, c.id)))`;
    case 'credits_left':
      return sql`(e.payload ->> 'creditsRemaining')::int = ${trigger.credits} and exists (select 1 from plans k where k.id = s.plan_id and k.kind = 'pack')`;
  }
}

/** Events that are this trigger, with the person and, if it is about one, the subscription. */
const occurrences = (trigger: Exclude<Trigger, { type: 'no_checkin' }>, which: SQL): SQL => sql`
  select (e.payload ->> 'personId')::uuid as person_id, s.id as subscription_id, s.plan_id
  from outbox_events e
  left join subscriptions s on s.id = (e.payload ->> 'subscriptionId')::uuid
  where e.type in ${EVENTS[trigger.type]} and ${which} and ${isTrigger(trigger)}`;

const onHold = (personId: SQL, now: Date): SQL => sql`exists (
  select 1 from membership_holds h join subscriptions s on s.id = h.subscription_id
  where s.person_id = ${personId} and h.status in ('scheduled', 'active') and h.starts_at <= ${now.toISOString()}::timestamptz)`;

/**
 * Active members whose last check-in was `days` days ago, give or take: they
 * reached the threshold within the last day. Someone who lapsed before that
 * never enters, so switching an automation on does not write to everyone who
 * left last year, while a job that runs late (up to a day) misses nobody. A
 * person who has never checked in has no last visit and does not enter, nor
 * does one whose membership is on hold: they said that they would not come.
 */
const lapsed = (days: number, now: Date): SQL => {
  const until = new Date(now.getTime() - days * DAY_MS);
  const after = new Date(until.getTime() - LAPSE_WINDOW_MS);
  return sql`
    select c.person_id, null::uuid as subscription_id, null::uuid as plan_id, c.id as checkin_id
    from checkins c
    join people a on a.id = c.person_id and a.status = 'active'
    where c.checked_in_at > ${after.toISOString()}::timestamptz and c.checked_in_at <= ${until.toISOString()}::timestamptz
      and not exists (select 1 from checkins l where l.org_id = c.org_id and l.person_id = c.person_id and (l.checked_in_at, l.id) > (c.checked_in_at, c.id))
      and not ${onHold(sql`c.person_id`, now)}`;
};

/**
 * How many people an automation would pick, without creating anything. For
 * triggers that are events: those who would have entered in the last 30 days.
 * For no_checkin: those who would enter in the minutes after switching it on,
 * i.e. who reached the threshold in the last day (see `lapsed`).
 *
 * Conditions are judged on how people are today, because the past is not kept,
 * except the status that the trigger itself implies: a lead who has since
 * joined did enter a lead follow-up. For credits_left, only credits used since
 * the server began recording subscription.credit_used are known.
 */
export async function dryRun(tx: Tx, trigger: Trigger, conditions: Conditions, now: Date) {
  const recent = sql`e.occurred_at > ${new Date(now.getTime() - 30 * DAY_MS).toISOString()}::timestamptz`;
  const picked = trigger.type === 'no_checkin' ? lapsed(trigger.days, now) : occurrences(trigger, recent);
  const implied = { lead_created: 'lead', member_joined: 'active' } as Partial<Record<Trigger['type'], string>>;
  const status = implied[trigger.type] ? sql`${implied[trigger.type]}` : sql`${people.status}`;
  const { personStatus, planIds } = conditions;
  const where = and(
    personStatus?.length ? sql`${status} in ${personStatus}` : undefined,
    planIds?.length ? sql`case when t.plan_id is null then ${holdsPlan(tx, planIds)} else t.plan_id in ${planIds} end` : undefined,
  );
  const { rows } = await tx.execute<{ personId: string; name: string; total: number }>(sql`
    select ${people.id} as "personId", ${people.firstName} || ' ' || ${people.lastName} as name, (count(*) over ())::int as total
    from ${people}
    where ${people.deletedAt} is null and exists (select 1 from (${picked}) t where t.person_id = ${people.id} and ${where ?? sql`true`})
    order by ${people.lastName}, ${people.firstName}, ${people.id}
    limit 5`);
  return {
    total: rows[0]?.total ?? 0,
    basis: trigger.type === 'no_checkin' ? ('now' as const) : ('last_30_days' as const),
    sample: rows.map(({ personId, name }) => ({ personId, name })),
  };
}

// Whether someone may be in it ----------------------------------------------------

const IS_NOW = { lead: 'Is now a lead', active: 'Is now an active member', inactive: 'Is no longer an active member' } as const;

/**
 * Why this person should not be in the automation (any more), in words for
 * staff. Asked when they enter and again before every step.
 *
 * Besides the gym's own conditions, a trigger's own premise has to last: "we
 * miss you" makes no sense to someone who came back or is on hold, nor does a win-back to
 * someone who has rejoined.
 *
 * For a trigger about one membership, `planIds` is about that membership's
 * plan. After it has ended, nobody holds it, so then that is all it is about.
 */
async function reasonToLeave(
  tx: Tx,
  conditions: Conditions,
  run: Pick<RunRow, 'personId' | 'triggerType' | 'subscriptionId' | 'startedAt'>,
  now: Date,
): Promise<string | undefined> {
  const [person] = await tx.select({ status: people.status, leadStage: people.leadStage, deletedAt: people.deletedAt }).from(people).where(eq(people.id, run.personId));
  if (!person) return 'The profile no longer exists';
  if (person.deletedAt) return CALLED_OFF.account;
  if (conditions.personStatus?.length && !conditions.personStatus.includes(person.status)) return IS_NOW[person.status];

  const mine = await tx
    .select({ id: subscriptions.id, planId: subscriptions.planId, status: subscriptions.status, startedAt: subscriptions.startedAt })
    .from(subscriptions)
    .where(and(eq(subscriptions.personId, run.personId), sql`${subscriptions.planId} not in ${TRIALS}`));
  const held = mine.filter((s) => (HELD as readonly string[]).includes(s.status));
  if (conditions.planIds?.length) {
    const wanted = (s: { planId: string }) => conditions.planIds!.includes(s.planId);
    const about = mine.find((s) => s.id === run.subscriptionId);
    if (about && !wanted(about)) return 'The membership is not on one of the chosen plans';
    if (run.triggerType !== 'membership_ended' && !held.some(wanted)) return 'Does not have one of the chosen plans';
  }

  switch (run.triggerType) {
    case 'lead_created':
      // Someone who has booked needs no nudge to book, and "lost" means leave them be.
      if (person.status !== 'lead') return undefined;
      return person.leadStage === 'lost' ? 'Was marked as lost' : person.leadStage === 'trial_booked' ? 'Has booked a free trial' : undefined;
    case 'membership_started':
      return held.length ? undefined : 'The membership has ended';
    case 'membership_ended':
      return held.length ? 'Has a membership again' : undefined;
    case 'credits_left':
      return held.some((s) => s.startedAt > run.startedAt) ? 'Has a new membership or pack' : undefined;
    case 'no_checkin': {
      if (person.status !== 'active') return IS_NOW[person.status];
      const [back] = await tx
        .select({ id: checkins.id })
        .from(checkins)
        .where(and(eq(checkins.orgId, sql`app_org_id()`), eq(checkins.personId, run.personId), gt(checkins.checkedInAt, run.startedAt)))
        .limit(1);
      if (back) return 'Has checked in again';
      const { rows } = await tx.execute<{ held: boolean }>(sql`select ${onHold(sql`${run.personId}::uuid`, now)} as held`);
      return rows[0]!.held ? 'Has put their membership on hold' : undefined;
    }
    default:
      return undefined;
  }
}

// Running ---------------------------------------------------------------------------

/** Lock an automation against being changed; undefined unless it is active. */
async function lockActive(tx: Tx, automationId: string): Promise<AutomationRow | undefined> {
  const [row] = await tx.select().from(automations).where(eq(automations.id, automationId)).for('share');
  return row?.status === 'active' ? row : undefined;
}

/**
 * Do every step of a run that is due. The run must be locked or new.
 *
 * A run remembers how many steps it has done, not which ones. After an edit it
 * goes on with whatever stands at its place in the new list, at the time
 * already set; new delays count from the step after that. Nothing done is
 * repeated, because each place in the list has one message key per run.
 */
async function advance(tx: Tx, messenger: Messenger, automation: AutomationRow, run: RunRow, now: Date): Promise<void> {
  const due = (at: Date) => at.getTime() <= now.getTime();
  if (!run.nextStepAt || !due(run.nextStepAt)) return;
  const reason = await reasonToLeave(tx, automation.conditions, run, now);
  if (reason) {
    await tx.update(automationRuns).set({ status: 'stopped', detail: reason, nextStepAt: null, endedAt: now }).where(eq(automationRuns.id, run.id));
    return;
  }

  let { stepsDone, detail } = run;
  let next: Date | null = run.nextStepAt;
  while (next && due(next)) {
    const step = automation.steps[stepsDone];
    // The rest of the steps were removed by an edit.
    if (!step) {
      next = null;
      break;
    }
    const [template] = await tx.select({ enabled: messageTemplates.enabled }).from(messageTemplates).where(eq(messageTemplates.id, step.templateId));
    const passedOver: string | undefined =
      now.getTime() - next.getTime() > TOO_LATE_MS ? 'was more than a day late' : template?.enabled ? undefined : 'uses a template that is switched off';
    if (passedOver) detail = `Message ${stepsDone + 1} was not sent because it ${passedOver}`;
    else {
      await messenger.enqueue(tx, run.orgId, {
        template: { id: step.templateId },
        personId: run.personId,
        key: `automation:${run.id}:${stepsDone}`,
        automation: { id: automation.id, runId: run.id },
      });
    }
    stepsDone += 1;
    const following = automation.steps[stepsDone];
    // After a message, from when it was really written, so that two never go out back to back because the first was late.
    next = following ? new Date((passedOver ? next : now).getTime() + following.delayHours * HOUR_MS) : null;
  }
  await tx
    .update(automationRuns)
    .set({ stepsDone, detail, nextStepAt: next, ...(next ? {} : { status: 'finished' as const, endedAt: now }) })
    .where(eq(automationRuns.id, run.id));
}

/** Start a run, unless this occurrence already did or the person is still in one, and do the steps that are due at once. */
async function enter(
  tx: Tx,
  messenger: Messenger,
  automation: AutomationRow,
  who: { personId: string; subscriptionId: string | null; fact: string; at: Date },
  now: Date,
): Promise<void> {
  // The database's clock can be a moment ahead of ours, and a first step without a delay must not wait for the next job.
  const startedAt = who.at < now ? who.at : now;
  const triggerType = automation.trigger.type;
  const { personId, subscriptionId } = who;
  if (await reasonToLeave(tx, automation.conditions, { personId, subscriptionId, triggerType, startedAt }, now)) return;
  const [run] = await tx
    .insert(automationRuns)
    .values({
      orgId: automation.orgId,
      automationId: automation.id,
      personId,
      triggerType,
      subscriptionId,
      occurrenceKey: `${triggerType}:${who.fact}`,
      nextStepAt: new Date(startedAt.getTime() + (automation.steps[0]?.delayHours ?? 0) * HOUR_MS),
      startedAt,
    })
    .onConflictDoNothing()
    .returning();
  if (run) await advance(tx, messenger, automation, run, now);
}

/** Start the automations an event triggers. Each has its own transaction, so one that fails does not undo the others. */
export async function handleTrigger({ db, messenger }: EngineDeps, event: DomainEvent, now = new Date()): Promise<void> {
  const types = Object.entries(EVENTS).flatMap(([type, events]) => (events.includes(event.type) ? [type] : []));
  const listening = await db.withOrg(event.orgId, (tx) =>
    tx
      .select({ id: automations.id })
      .from(automations)
      .where(and(eq(automations.status, 'active'), inArray(sql`${automations.trigger} ->> 'type'`, types))),
  );
  const at = new Date(event.occurredAt);
  const failures: unknown[] = [];
  for (const { id } of listening) {
    try {
      await db.withOrg(event.orgId, async (tx) => {
        const automation = await lockActive(tx, id);
        if (!automation || automation.trigger.type === 'no_checkin' || !types.includes(automation.trigger.type)) return;
        // It happened before the automation was switched on.
        if (!automation.activatedAt || at < automation.activatedAt) return;
        const { rows } = await tx.execute<{ person_id: string; subscription_id: string | null }>(occurrences(automation.trigger, sql`e.id = ${event.id}`));
        for (const row of rows) {
          // These happen once per membership or pack, the others once per person.
          await enter(tx, messenger, automation, { personId: row.person_id, subscriptionId: row.subscription_id, fact: row.subscription_id ?? 'once', at }, now);
        }
      });
    } catch (err) {
      failures.push(err);
    }
  }
  // The event is delivered again; those that worked will not start twice.
  if (failures.length) throw new AggregateError(failures, `${failures.length} automation(s) could not handle ${event.type}`);
}

export const automationSubscriber = (deps: SubscriberDeps): EventSubscriber => ({
  name: 'automations',
  events: [...new Set(Object.values(EVENTS).flat())],
  handle: (event) => handleTrigger(deps, event),
});

/** People who have now stayed away long enough for an automation, one transaction each. */
export async function enterLapsed({ db, messenger }: EngineDeps, orgId: string, automationId: string, now: Date, failed: (err: unknown, personId: string) => void): Promise<void> {
  const found = await db.withOrg(orgId, async (tx) => {
    const automation = await lockActive(tx, automationId);
    if (automation?.trigger.type !== 'no_checkin') return [];
    const { rows } = await tx.execute<{ person_id: string; checkin_id: string }>(sql`
      select t.* from (${lapsed(automation.trigger.days, now)}) t
      where not exists (
        select 1 from automation_runs r
        where r.automation_id = ${automationId} and r.person_id = t.person_id and (r.status = 'active' or r.occurrence_key = 'no_checkin:' || t.checkin_id))`);
    return rows;
  });
  for (const row of found) {
    try {
      await db.withOrg(orgId, async (tx) => {
        const automation = await lockActive(tx, automationId);
        if (automation?.trigger.type !== 'no_checkin') return;
        // The lapse is known by the visit it dates from, so there is one run per lapse.
        await enter(tx, messenger, automation, { personId: row.person_id, subscriptionId: null, fact: row.checkin_id, at: now }, now);
      });
    } catch (err) {
      failed(err, row.person_id);
    }
  }
}

/** Do what is due in one run. Finds nothing to do if another worker has it or the automation was paused. */
export async function advanceRun({ db, messenger }: EngineDeps, orgId: string, run: { id: string; automationId: string }, now: Date): Promise<void> {
  await db.withOrg(orgId, async (tx) => {
    const automation = await lockActive(tx, run.automationId);
    if (!automation) return;
    const [row] = await tx
      .select()
      .from(automationRuns)
      .where(and(eq(automationRuns.id, run.id), eq(automationRuns.status, 'active'), lte(automationRuns.nextStepAt, now)))
      .for('update', { skipLocked: true });
    if (row) await advance(tx, messenger, automation, row, now);
  });
}
