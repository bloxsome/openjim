import { randomUUID } from 'node:crypto';
import type { DomainEvent } from '@openjim/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addStaff, registerOwner, startHarness, unique, type Actor, type Harness } from '../../test/harness.js';
import { holdCredit, releaseCredit } from '../eligibility.js';
import { handleTrigger } from './automations.js';
import { PRESETS } from './presets.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const inFuture = (ms: number) => new Date(Date.now() + ms);
const JOB = 'messages.automations';

const call = (actor: Actor, method: string, path: string, payload?: object) =>
  h.app.inject({ method: method as 'GET', url: `/v1/orgs/${actor.orgId}${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });

async function addPerson(owner: Actor, status = 'lead', fields: object = {}) {
  const res = await call(owner, 'POST', '/people', { firstName: 'Pat', lastName: 'Person', email: `pat-${unique()}@example.com`, status, ...fields });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

async function template(owner: Actor, name = 'Hello', channel = 'email') {
  const res = await call(owner, 'POST', '/message-templates', { name, channel, category: 'transactional', ...(channel === 'email' ? { subject: name } : {}), body: 'Hi {{person.firstName}}' });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

/** An automation with one step per delay, using templates "Step 1", "Step 2"… Switched on unless told otherwise. */
async function automation(owner: Actor, trigger: object, delays: number[] = [0], opts: { conditions?: object; status?: string; channel?: string } = {}) {
  const steps = [];
  for (const [i, delayHours] of delays.entries()) steps.push({ delayHours, templateId: await template(owner, `Step ${i + 1}`, opts.channel) });
  const res = await call(owner, 'POST', '/automations', { name: 'Test', trigger, conditions: opts.conditions ?? {}, steps });
  expect(res.statusCode).toBe(201);
  expect(res.json().status).toBe('paused');
  const id = res.json().id as string;
  if (opts.status !== 'paused') await patch(owner, id, { status: 'active' });
  return { id, steps };
}

async function patch(owner: Actor, id: string, payload: object) {
  const res = await call(owner, 'PATCH', `/automations/${id}`, payload);
  expect(res.statusCode).toBe(200);
  return res.json();
}

const runs = async (owner: Actor, id: string) => (await call(owner, 'GET', `/automations/${id}/runs`)).json() as Array<Record<string, unknown> & { personId: string }>;
/** Subjects written for a person by this automation, in order. */
const subjects = async (id: string, personId: string) =>
  (await h.db.pool.query('select subject from messages where automation_id = $1 and person_id = $2 order by created_at, idempotency_key', [id, personId])).rows.map((r) => r.subject as string);

async function addPlan(owner: Actor, kind: 'recurring' | 'pack' = 'recurring', credits = 10) {
  const res = await h.db.pool.query(
    `insert into plans (org_id, name, kind, price_amount, currency, interval_unit, interval_count, class_credits)
     values ($1, 'Plan', $2, 0, 'USD', case when $2 = 'recurring' then 'month' end, case when $2 = 'recurring' then 1 end, case when $2 = 'pack' then $3::int end) returning id`,
    [owner.orgId, kind, credits],
  );
  return res.rows[0].id as string;
}
async function buy(owner: Actor, personId: string, planId: string) {
  const res = await call(owner, 'POST', `/people/${personId}/subscriptions`, { requestId: randomUUID(), planId, payment: { type: 'manual' } });
  expect(res.statusCode).toBe(201);
  const { rows } = await h.db.pool.query('select id from subscriptions where person_id = $1 order by created_at desc limit 1', [personId]);
  return rows[0].id as string;
}
const endNow = async (owner: Actor, id: string) => expect((await call(owner, 'POST', `/subscriptions/${id}/cancel`, { atPeriodEnd: false })).statusCode).toBeLessThan(300);

async function addLocation(owner: Actor) {
  const { rows } = await h.db.pool.query("insert into locations (org_id, name, timezone) values ($1, 'Main', 'UTC') returning id", [owner.orgId]);
  return rows[0].id as string;
}
const visit = (owner: Actor, personId: string, locationId: string, at: Date) =>
  h.db.pool.query("insert into checkins (org_id, person_id, location_id, method, checked_in_at) values ($1, $2, $3, 'staff', $4)", [owner.orgId, personId, locationId, at]);

describe('steps', () => {
  it('sends the first at once and the next when due, once each however often it is asked', async () => {
    const owner = await registerOwner(h);
    const { id } = await automation(owner, { type: 'lead_created' }, [0, 48]);
    const person = await addPerson(owner);
    await h.processEvents(owner.orgId);
    expect(await subjects(id, person)).toEqual(['Step 1']);

    // The same event delivered again, twice at once.
    const { rows: [row] } = await h.db.pool.query("select * from outbox_events where org_id = $1 and type = 'person.created'", [owner.orgId]);
    const event = { id: row.id, type: row.type, orgId: owner.orgId, occurredAt: row.occurred_at.toISOString(), payload: row.payload } as DomainEvent;
    await Promise.all([handleTrigger(h, event), handleTrigger(h, event)]);
    await h.runJob(JOB, inFuture(47 * HOUR));
    expect(await subjects(id, person)).toEqual(['Step 1']);
    expect(await runs(owner, id)).toMatchObject([{ personId: person, personName: 'Pat Person', status: 'active', stepsDone: 1 }]);

    await Promise.all([h.runJob(JOB, inFuture(49 * HOUR)), h.runJob(JOB, inFuture(49 * HOUR))]);
    expect(await subjects(id, person)).toEqual(['Step 1', 'Step 2']);
    // Over, and the event still does not start it again.
    await handleTrigger(h, event);
    expect(await runs(owner, id)).toMatchObject([{ status: 'finished', stepsDone: 2, nextStepAt: null }]);
    await h.deliverMessages(owner.orgId);
    expect((await call(owner, 'GET', `/automations/${id}`)).json()).toMatchObject({ runs: { active: 0, finished: 1 }, counts: { sent: 2, pending: 0 } });
    expect((await call(owner, 'GET', `/messages?automationId=${id}`)).json()).toHaveLength(2);
  });

  it('stops following up a lead who becomes a member', async () => {
    const owner = await registerOwner(h);
    const preset = (await call(owner, 'POST', '/automations/from-preset', { preset: 'lead_follow_up' })).json();
    expect(preset).toMatchObject({ status: 'paused', conditions: { personStatus: ['lead'] } });
    await patch(owner, preset.id, { status: 'active' });
    const person = await addPerson(owner);
    const member = await addPerson(owner, 'active');
    await h.processEvents(owner.orgId);
    await call(owner, 'PATCH', `/people/${person}`, { status: 'active' });
    await h.runJob(JOB, inFuture(49 * HOUR));
    expect(await subjects(preset.id, person)).toHaveLength(1);
    expect(await subjects(preset.id, member)).toEqual([]);
    expect(await runs(owner, preset.id)).toMatchObject([{ personId: person, status: 'stopped', stepsDone: 1, detail: 'Is now an active member' }]);
  });

  it('stops following up a lead who has booked a trial or is lost', async () => {
    const owner = await registerOwner(h);
    const { id } = await automation(owner, { type: 'lead_created' }, [0, 48], { conditions: { personStatus: ['lead'] } });
    const [open, booked, lost] = [await addPerson(owner), await addPerson(owner), await addPerson(owner)];
    await h.processEvents(owner.orgId);
    for (const [person, stage] of [[booked, 'trial_booked'], [lost, 'lost']]) expect((await call(owner, 'PATCH', `/people/${person}/lead`, { stage })).statusCode).toBe(200);
    await h.runJob(JOB, inFuture(49 * HOUR));
    expect(await subjects(id, open)).toEqual(['Step 1', 'Step 2']);
    const why = new Map((await runs(owner, id)).map((r) => [r.personId, r.detail]));
    expect([why.get(open), why.get(booked), why.get(lost)]).toEqual([null, 'Has booked a free trial', 'Was marked as lost']);
  });

  it('stops when they no longer hold one of the chosen plans', async () => {
    const owner = await registerOwner(h);
    const [plan, other] = [await addPlan(owner), await addPlan(owner)];
    const [kept, left] = [await addPerson(owner, 'active'), await addPerson(owner, 'active')];
    await buy(owner, kept, plan);
    const membership = await buy(owner, left, plan);
    await h.processEvents(owner.orgId);
    const { id } = await automation(owner, { type: 'first_checkin' }, [0, 24], { conditions: { planIds: [plan] } });
    const location = await addLocation(owner);
    for (const personId of [kept, left]) expect((await call(owner, 'POST', '/checkins', { personId, locationId: location, override: true, reason: 'Trial visit' })).statusCode).toBe(201);
    await h.processEvents(owner.orgId);
    await endNow(owner, membership);
    await buy(owner, left, other);
    await h.runJob(JOB, inFuture(25 * HOUR));
    expect([await subjects(id, kept), await subjects(id, left)]).toEqual([['Step 1', 'Step 2'], ['Step 1']]);
    expect((await runs(owner, id)).find((r) => r.personId === left)).toMatchObject({ status: 'stopped', detail: 'Does not have one of the chosen plans' });
  });

  it('goes on at the same place after an edit and never repeats a step', async () => {
    const owner = await registerOwner(h);
    const { id, steps } = await automation(owner, { type: 'lead_created' }, [0, 24]);
    const person = await addPerson(owner);
    await h.processEvents(owner.orgId);
    const added = await template(owner, 'Added');
    await patch(owner, id, { steps: [{ delayHours: 0, templateId: added }, { delayHours: 24, templateId: added }, { delayHours: 1, templateId: steps[1]!.templateId }] });
    await h.runJob(JOB, inFuture(25 * HOUR));
    expect(await subjects(id, person)).toEqual(['Step 1', 'Added']);
    await patch(owner, id, { steps: [steps[0]!] });
    expect(await runs(owner, id)).toMatchObject([{ status: 'finished', stepsDone: 2 }]);
  });

  it('passes over a step whose template is switched off', async () => {
    const owner = await registerOwner(h);
    const { id, steps } = await automation(owner, { type: 'lead_created' }, [0, 0]);
    await call(owner, 'PATCH', `/message-templates/${steps[0]!.templateId}`, { enabled: false });
    const person = await addPerson(owner);
    await h.processEvents(owner.orgId);
    expect(await subjects(id, person)).toEqual(['Step 2']);
    expect((await runs(owner, id))[0]).toMatchObject({ status: 'finished', detail: 'Message 1 was not sent because it uses a template that is switched off' });
  });
});

describe('when something fails', () => {
  /** Fail whatever this gym's automations do for one person. */
  async function failingFor(personId: string, run: () => Promise<unknown>) {
    const enqueue = h.messenger.enqueue;
    h.messenger.enqueue = async (tx, orgId, m) => {
      if (m.personId === personId) throw new Error('template exploded');
      return enqueue(tx, orgId, m);
    };
    await run().finally(() => (h.messenger.enqueue = enqueue));
  }

  it('one automation that fails is tried again without repeating the others', async () => {
    const owner = await registerOwner(h);
    const [first, second] = [await automation(owner, { type: 'lead_created' }), await automation(owner, { type: 'lead_created' })];
    const person = await addPerson(owner);
    const { rows: [row] } = await h.db.pool.query("select * from outbox_events where org_id = $1 and type = 'person.created'", [owner.orgId]);
    const event = { id: row.id, type: row.type, orgId: owner.orgId, occurredAt: row.occurred_at.toISOString(), payload: row.payload } as DomainEvent;
    const enqueue = h.messenger.enqueue;
    let calls = 0;
    h.messenger.enqueue = async (tx, orgId, m) => {
      if (++calls === 1) throw new Error('template exploded');
      return enqueue(tx, orgId, m);
    };
    try {
      await expect(handleTrigger(h, event)).rejects.toThrow('1 automation(s) could not handle person.created');
    } finally {
      h.messenger.enqueue = enqueue;
    }
    const written = async () => [await subjects(first.id, person), await subjects(second.id, person)].flat();
    expect(await written()).toEqual(['Step 1']);
    await handleTrigger(h, event);
    expect(await written()).toEqual(['Step 1', 'Step 1']);
  });

  it('one person’s failure does not keep the job from the others', async () => {
    const owner = await registerOwner(h);
    const lapse = await automation(owner, { type: 'no_checkin', days: 10 });
    const [ann, bob] = [await addPerson(owner, 'active'), await addPerson(owner, 'active')];
    const locationId = await addLocation(owner);
    for (const p of [ann, bob]) await visit(owner, p, locationId, new Date());
    const later = inFuture(10 * DAY + HOUR);
    await failingFor(ann, () => h.runJob(JOB, later));
    expect([await subjects(lapse.id, ann), await subjects(lapse.id, bob)]).toEqual([[], ['Step 1']]);
    expect(h.errors).toContainEqual({ obj: expect.objectContaining({ automationId: lapse.id, personId: ann }), msg: 'automation item failed' });
    await h.runJob(JOB, later);
    expect(await subjects(lapse.id, ann)).toEqual(['Step 1']);
  });
});

describe('switching on and off', () => {
  it('starts only for what happens while it is on', async () => {
    const owner = await registerOwner(h);
    const { id } = await automation(owner, { type: 'lead_created' }, [0], { status: 'paused' });
    await addPerson(owner);
    await h.processEvents(owner.orgId);
    await addPerson(owner); // Its event is handled only after the automation is switched on.
    await patch(owner, id, { status: 'active' });
    const person = await addPerson(owner);
    await h.processEvents(owner.orgId);
    expect((await runs(owner, id)).map((r) => r.personId)).toEqual([person]);
  });

  it('cancels waiting messages when paused, then goes on without sending what is long overdue', async () => {
    const owner = await registerOwner(h);
    // Quiet all day, so the text stays in the queue.
    await call(owner, 'PATCH', '/messaging', { quietStart: '00:00', quietEnd: '23:59' });
    const { id } = await automation(owner, { type: 'lead_created' }, [0, 24, 72, 24], { channel: 'sms' });
    const person = await addPerson(owner, 'lead', { phone: '+15550101234' });
    await h.processEvents(owner.orgId);
    expect((await patch(owner, id, { status: 'paused' })).counts).toMatchObject({ pending: 0, canceled: 1 });
    await h.runJob(JOB, inFuture(25 * HOUR));
    expect(await runs(owner, id)).toMatchObject([{ status: 'active', stepsDone: 1 }]);

    // On again on day 3: step 2 was due on day 1 and is passed over; step 3 keeps its time, day 4.
    await patch(owner, id, { status: 'active' });
    await h.runJob(JOB, inFuture(3 * DAY));
    expect(await runs(owner, id)).toMatchObject([{ status: 'active', stepsDone: 2, detail: 'Message 2 was not sent because it was more than a day late' }]);
    await h.runJob(JOB, inFuture(4 * DAY + HOUR));
    const { rows } = await h.db.pool.query('select idempotency_key as key, status from messages where automation_id = $1 and person_id = $2 order by created_at', [id, person]);
    expect(rows.map((r) => [r.key.split(':')[2], r.status])).toEqual([['0', 'canceled'], ['2', 'queued']]);
  });

  it('stops and forgets the people in it when deleted, but keeps the log', async () => {
    const owner = await registerOwner(h);
    const { id } = await automation(owner, { type: 'lead_created' }, [0, 24]);
    const person = await addPerson(owner);
    await h.processEvents(owner.orgId);
    expect((await call(owner, 'DELETE', `/automations/${id}`)).statusCode).toBe(204);
    await h.runJob(JOB, inFuture(25 * HOUR));
    const log = (await call(owner, 'GET', `/messages?personId=${person}`)).json();
    expect(log).toMatchObject([{ status: 'canceled', detail: 'The automation was deleted' }]);
    expect((await call(owner, 'GET', `/automations/${id}/runs`)).statusCode).toBe(404);
  });
});

describe('triggers', () => {
  it('no_checkin takes people as they lapse, not everyone who left long ago', async () => {
    const owner = await registerOwner(h);
    const location = await addLocation(owner);
    const [justNow, longAgo, soon, never, former] = [await addPerson(owner, 'active'), await addPerson(owner, 'active'), await addPerson(owner, 'active'), await addPerson(owner, 'active'), await addPerson(owner, 'inactive')];
    await visit(owner, justNow, location, inFuture(-14 * DAY - HOUR));
    await visit(owner, justNow, location, inFuture(-20 * DAY));
    await visit(owner, longAgo, location, inFuture(-60 * DAY));
    await visit(owner, soon, location, inFuture(-12 * DAY));
    await visit(owner, former, location, inFuture(-14 * DAY - HOUR));
    const away = await addPerson(owner, 'active');
    await visit(owner, away, location, inFuture(-14 * DAY - HOUR));
    const plan = await addPlan(owner);
    const hold = async (personId: string) => {
      const body = { requestId: randomUUID(), startsOn: inFuture(0).toISOString().slice(0, 10), reason: 'travel' };
      expect((await call(owner, 'POST', `/subscriptions/${await buy(owner, personId, plan)}/holds`, body)).statusCode).toBe(200);
    };
    await hold(away);
    const trigger = { type: 'no_checkin', days: 14 };
    const dry = (await call(owner, 'POST', '/automations/dry-run', { trigger, conditions: {} })).json();
    expect(dry).toEqual({ total: 1, basis: 'now', sample: [{ personId: justNow, name: 'Pat Person' }] });

    const { id } = await automation(owner, trigger, [0, 72]);
    await Promise.all([h.runJob(JOB), h.runJob(JOB)]);
    expect((await runs(owner, id)).map((r) => r.personId)).toEqual([justNow]);
    await h.runJob(JOB, inFuture(2 * DAY + HOUR));
    expect((await runs(owner, id)).map((r) => r.personId).sort()).toEqual([justNow, soon].sort());
    // Back before the second message, so it is not sent; staying away again later is a new lapse.
    await visit(owner, justNow, location, inFuture(2 * DAY));
    await h.runJob(JOB, inFuture(3 * DAY + HOUR));
    expect((await runs(owner, id)).find((r) => r.personId === justNow)).toMatchObject({ status: 'stopped', detail: 'Has checked in again' });
    // On hold before the second message, so it is not sent either.
    await hold(soon);
    await h.runJob(JOB, inFuture(16 * DAY + HOUR));
    expect((await runs(owner, id)).find((r) => r.personId === soon)).toMatchObject({ status: 'stopped', detail: 'Has put their membership on hold' });
    expect(await subjects(id, soon)).toEqual(['Step 1']);
    expect(await subjects(id, justNow)).toEqual(['Step 1', 'Step 1']);
    for (const other of [longAgo, never, former, away]) expect(await subjects(id, other)).toEqual([]);
  });

  it('credits_left fires once per pack, on the way down', async () => {
    const owner = await registerOwner(h);
    const person = await addPerson(owner);
    const pack = await buy(owner, person, await addPlan(owner, 'pack', 3));
    const { id } = await automation(owner, { type: 'credits_left', credits: 2 });
    const use = () => h.db.withOrg(owner.orgId, (tx) => holdCredit(tx, pack));
    await use();
    await h.processEvents(owner.orgId);
    expect(await subjects(id, person)).toHaveLength(1);
    // A canceled booking gives the credit back; using it again is not news.
    await h.db.withOrg(owner.orgId, (tx) => releaseCredit(tx, pack));
    await use();
    await use();
    await h.processEvents(owner.orgId);
    expect(await subjects(id, person)).toHaveLength(1);
    // A pack that starts at the number has not dropped to it.
    await buy(owner, person, await addPlan(owner, 'pack', 2));
    await h.processEvents(owner.orgId);
    expect(await subjects(id, person)).toHaveLength(1);
    expect((await call(owner, 'POST', '/automations/dry-run', { trigger: { type: 'credits_left', credits: 2 }, conditions: {} })).json()).toMatchObject({ total: 1, basis: 'last_30_days' });
  });

  it('membership_ended ignores a free trial, which is not a membership', async () => {
    const owner = await registerOwner(h);
    const { id } = await automation(owner, { type: 'membership_ended' });
    const person = await addPerson(owner);
    const trial = await addPlan(owner, 'pack', 1);
    const sub = await buy(owner, person, trial);
    await h.db.pool.query('update plans set trial = true where id = $1', [trial]);
    await endNow(owner, sub);
    await h.processEvents(owner.orgId);
    expect(await runs(owner, id)).toEqual([]);
  });

  it('membership_ended waits for the last membership, and stops when they come back', async () => {
    const owner = await registerOwner(h);
    const person = await addPerson(owner);
    const [plan, other] = [await addPlan(owner), await addPlan(owner)];
    const [first, second] = [await buy(owner, person, plan), await buy(owner, person, other)];
    const { id } = await automation(owner, { type: 'membership_ended' }, [0, 24]);
    const elsewhere = await automation(owner, { type: 'membership_ended' }, [0], { conditions: { planIds: [plan] } });
    await endNow(owner, first);
    await h.processEvents(owner.orgId);
    expect(await runs(owner, id)).toEqual([]);
    await endNow(owner, second);
    await h.processEvents(owner.orgId);
    expect(await subjects(id, person)).toEqual(['Step 1']);
    // The one that ended last was on another plan.
    expect(await runs(owner, elsewhere.id)).toEqual([]);
    await buy(owner, person, plan);
    await h.runJob(JOB, inFuture(25 * HOUR));
    expect(await runs(owner, id)).toMatchObject([{ status: 'stopped', detail: 'Has a membership again' }]);
  });

  it('tells joining, starting a membership and a first visit apart from later changes', async () => {
    const owner = await registerOwner(h);
    const location = await addLocation(owner);
    const plan = await addPlan(owner);
    const joined = await automation(owner, { type: 'member_joined' });
    const started = await automation(owner, { type: 'membership_started' }, [0], { conditions: { planIds: [plan] } });
    const firstVisit = await automation(owner, { type: 'first_checkin' });
    const person = await addPerson(owner);
    const direct = await addPerson(owner, 'active');
    const returning = await addPerson(owner, 'inactive');
    await call(owner, 'PATCH', `/people/${person}`, { phone: '555 010 1234' });
    await buy(owner, person, plan); // Turns the lead into a member.
    await buy(owner, person, await addPlan(owner)); // Not one of the chosen plans.
    await call(owner, 'PATCH', `/people/${person}`, { phone: '555 010 9999' });
    await call(owner, 'PATCH', `/people/${returning}`, { status: 'active' });
    // Two locations, because a second check-in at the same one so soon is the same visit.
    for (const locationId of [location, await addLocation(owner)]) {
      const res = await call(owner, 'POST', `/checkins`, { personId: person, locationId, override: true, reason: 'Trial visit' });
      expect(res.statusCode).toBe(201);
    }
    await h.processEvents(owner.orgId);
    expect((await runs(owner, joined.id)).map((r) => r.personId).sort()).toEqual([person, direct].sort());
    expect((await runs(owner, started.id)).map((r) => r.personId)).toEqual([person]);
    expect((await runs(owner, firstVisit.id)).map((r) => r.personId)).toEqual([person]);
    const dry = async (trigger: object, conditions: object = {}) => (await call(owner, 'POST', '/automations/dry-run', { trigger, conditions })).json().total;
    expect(await dry({ type: 'member_joined' })).toBe(2);
    // They have joined since, but were a lead when they would have entered.
    expect(await dry({ type: 'lead_created' }, { personStatus: ['lead'] })).toBe(1);
    expect(await dry({ type: 'membership_started' }, { planIds: [plan] })).toBe(1);
    expect(await dry({ type: 'first_checkin' }, { personStatus: ['lead'] })).toBe(0);
  });
});

describe('templates, presets and access', () => {
  it('accepts only the gym’s own templates and plans, and keeps a template in use', async () => {
    const owner = await registerOwner(h);
    const other = await registerOwner(h);
    const { id, steps } = await automation(owner, { type: 'lead_created' });
    const { templateId } = steps[0]!;
    const refused = await call(owner, 'DELETE', `/message-templates/${templateId}`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.message).toContain('“Test”');
    const body = { name: 'X', trigger: { type: 'lead_created' }, conditions: {}, steps };
    expect((await call(other, 'POST', '/automations', body)).statusCode).toBe(400);
    await call(owner, 'PATCH', '/message-templates/billing.receipt', { subject: 'Thanks' });
    const builtIn = (await call(owner, 'GET', '/message-templates')).json().find((t: { key: string }) => t.key === 'billing.receipt');
    expect((await call(owner, 'PATCH', `/automations/${id}`, { steps: [{ delayHours: 0, templateId: builtIn.id }] })).statusCode).toBe(400);
    expect((await call(owner, 'POST', '/automations', { ...body, conditions: { planIds: [randomUUID()] } })).statusCode).toBe(400);
    await call(owner, 'DELETE', `/automations/${id}`);
    expect((await call(owner, 'DELETE', `/message-templates/${templateId}`)).statusCode).toBe(204);
  });

  it('every preset makes templates the gym can edit', async () => {
    const owner = await registerOwner(h);
    expect((await call(owner, 'GET', '/automation-presets')).json()).toHaveLength(PRESETS.length);
    for (const { key } of PRESETS) expect((await call(owner, 'POST', '/automations/from-preset', { preset: key })).json()).toMatchObject({ status: 'paused' });
    const mine = (await call(owner, 'GET', '/message-templates')).json().filter((t: { key: string | null }) => t.key === null);
    expect(mine).toHaveLength(PRESETS.flatMap((p) => p.steps).length);
    // Saving the text unchanged runs the same checks as writing it by hand.
    for (const t of mine) expect((await call(owner, 'PATCH', `/message-templates/${t.id}`, { subject: t.subject, body: t.body })).statusCode).toBe(200);
    expect((await call(owner, 'POST', '/automations/from-preset', { preset: 'nope' })).statusCode).toBe(404);
  });

  it('checks permissions and keeps gyms apart', async () => {
    const owner = await registerOwner(h);
    const other = await registerOwner(h);
    const desk = await addStaff(h, owner, 'Front desk');
    const coach = await addStaff(h, owner, 'Coach');
    const { id } = await automation(owner, { type: 'lead_created' });
    const theirs = await automation(other, { type: 'lead_created' });
    await addPerson(owner);
    await h.processEvents(owner.orgId);
    expect(await runs(owner, id)).toHaveLength(1);
    expect(await runs(other, theirs.id)).toEqual([]);
    expect((await call(other, 'GET', '/automations')).json()).toHaveLength(1);
    expect((await call(other, 'PATCH', `/automations/${id}`, { status: 'paused' })).statusCode).toBe(404);
    expect((await call(other, 'DELETE', `/automations/${id}`)).statusCode).toBe(404);
    expect((await call(desk, 'GET', `/automations/${id}`)).statusCode).toBe(200);
    expect((await call(desk, 'PATCH', `/automations/${id}`, { status: 'paused' })).statusCode).toBe(403);
    expect((await call(desk, 'POST', '/automations/from-preset', { preset: 'welcome' })).statusCode).toBe(403);
    expect((await call(coach, 'GET', '/automations')).statusCode).toBe(403);
  });
});
