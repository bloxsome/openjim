import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, type Actor, type Harness } from '../test/harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

const DAY = 86_400_000;
type Json = Record<string, any>;
type Gym = Actor & { locationId: string };

async function call(actor: Actor, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) {
  const res = await h.app.inject({ method, url: `/v1${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() as any };
}

async function made(actor: Actor, path: string, payload: object): Promise<Json> {
  const { status, body } = await call(actor, 'POST', path, payload);
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}

async function gym(timezone = 'UTC'): Promise<Gym> {
  const owner = await registerOwner(h);
  return { ...owner, locationId: (await made(owner, `/orgs/${owner.orgId}/locations`, { name: 'Main', timezone })).id };
}

const classType = async (g: Gym, name: string): Promise<string> => (await made(g, `/orgs/${g.orgId}/class-types`, { name })).id;

const session = async (g: Gym, classTypeId?: string, overrides: object = {}): Promise<string> =>
  (
    await made(g, `/orgs/${g.orgId}/class-sessions`, {
      locationId: g.locationId,
      name: 'Class',
      startsAt: new Date(Date.now() + DAY).toISOString(),
      durationMinutes: 60,
      capacity: 10,
      ...(classTypeId ? { classTypeId } : {}),
      ...overrides,
    })
  ).id;

const membership = { kind: 'recurring', priceAmount: 10000, intervalUnit: 'month' };
const pack = { kind: 'pack', priceAmount: 10000, classCredits: 10 };
const plan = (g: Gym, name: string, body: object = {}) => made(g, `/orgs/${g.orgId}/plans`, { name, ...membership, ...body });

/** Sell a plan for cash; returns the subscription's id. */
const sell = async (g: Gym, personId: string, planId: string): Promise<string> =>
  (await made(g, `/orgs/${g.orgId}/people/${personId}/subscriptions`, { requestId: randomUUID(), planId, payment: { type: 'manual' } })).subscription.id;

const book = (member: Actor, sessionId: string) => call(member, 'POST', `/my/orgs/${member.orgId}/reservations`, { sessionId });
const accessTo = async (member: Actor, sessionId: string) => (await call(member, 'GET', `/my/orgs/${member.orgId}/class-sessions/${sessionId}`)).body.access;
const openGym = (g: Gym, personId: string) => call(g, 'POST', `/orgs/${g.orgId}/checkins`, { personId, locationId: g.locationId });

async function paidBy(reservationId: string): Promise<string | null> {
  const { rows } = await h.db.pool.query('select subscription_id from reservations where id = $1', [reservationId]);
  return rows[0].subscription_id;
}

describe('class types', () => {
  it('are created, renamed and retired by people who manage the schedule', async () => {
    const g = await gym();
    const coach = await addStaff(h, g, 'Coach');
    const base = `/orgs/${g.orgId}/class-types`;
    const yoga = await made(g, base, { name: ' Yoga ' });
    expect(yoga).toEqual({ id: yoga.id, orgId: g.orgId, name: 'Yoga', active: true });

    expect((await call(coach, 'POST', base, { name: 'Boxing' })).status).toBe(403);
    expect((await call(coach, 'PATCH', `${base}/${yoga.id}`, { name: 'Boxing' })).status).toBe(403);
    expect((await call(coach, 'GET', base)).body).toEqual([yoga]);
    expect((await call(g, 'POST', base, { name: 'yoga' })).status).toBe(409);
    expect((await call(g, 'POST', base, { name: '  ' })).status).toBe(400);
    expect((await call(g, 'PATCH', `${base}/${g.orgId}`, { name: 'X' })).status).toBe(404);

    // A retired type frees its name, and then cannot come back while the name is taken.
    expect((await call(g, 'PATCH', `${base}/${yoga.id}`, { active: false })).body).toMatchObject({ name: 'Yoga', active: false });
    await classType(g, 'Yoga');
    const back = await call(g, 'PATCH', `${base}/${yoga.id}`, { active: true });
    expect(back).toMatchObject({ status: 409, body: { error: { message: 'There is already a class type with this name' } } });
  });

  it('go on classes and plans only while in use, and stay where they are afterwards', async () => {
    const g = await gym();
    const yoga = await classType(g, 'Yoga');
    const series = await made(g, `/orgs/${g.orgId}/class-series`, {
      locationId: g.locationId, classTypeId: yoga, name: 'Morning yoga', weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '07:00', durationMinutes: 60, capacity: 10,
      startsOn: new Date().toISOString().slice(0, 10),
    });
    expect(series.classType).toEqual({ id: yoga, name: 'Yoga' });
    const limited = await plan(g, 'Yoga only', { classTypeIds: [yoga] });

    await call(g, 'PATCH', `/orgs/${g.orgId}/class-types/${yoga}`, { active: false });
    for (const [path, body] of [
      ['plans', { name: 'New', ...membership, classTypeIds: [yoga] }],
      ['class-sessions', { locationId: g.locationId, name: 'X', classTypeId: yoga, startsAt: new Date().toISOString(), durationMinutes: 60, capacity: 1 }],
    ] as const) {
      expect((await call(g, 'POST', `/orgs/${g.orgId}/${path}`, body)).body.error.message).toBe('Unknown or inactive class type');
    }
    // Saving a plan or class that already has it still works.
    expect((await call(g, 'PATCH', `/orgs/${g.orgId}/plans/${limited.id}`, { classTypeIds: [yoga] })).body.classTypes).toEqual([{ id: yoga, name: 'Yoga' }]);
    expect((await call(g, 'PATCH', `/orgs/${g.orgId}/class-series/${series.id}`, { classTypeId: yoga })).status).toBe(200);
  });

  it("cannot be another gym's", async () => {
    const [a, b] = [await gym(), await gym()];
    const yoga = await classType(a, 'Yoga');
    expect((await call(b, 'POST', `/orgs/${b.orgId}/plans`, { name: 'X', ...membership, classTypeIds: [yoga] })).status).toBe(400);
    expect((await call(b, 'PATCH', `/orgs/${b.orgId}/class-types/${yoga}`, { name: 'Mine' })).status).toBe(404);
    expect((await call(b, 'GET', `/orgs/${b.orgId}/class-types`)).body).toEqual([]);
    expect((await call(b, 'GET', `/orgs/${a.orgId}/class-types`)).status).toBe(404);
  });
});

describe('what a plan covers', () => {
  it('is everything unless chosen otherwise, also for plans made before there were rules', async () => {
    const g = await gym();
    const yoga = await classType(g, 'Yoga');
    const { rows } = await h.db.pool.query(
      "insert into plans (org_id, name, kind, price_amount, currency, interval_unit, interval_count) values ($1, 'Old', 'recurring', 0, 'USD', 'month', 1) returning id",
      [g.orgId],
    );
    expect(await plan(g, 'New')).toMatchObject({ classTypes: null, openGym: true });
    const member = await addMemberWithAccount(h, g.orgId);
    await sell(g, member.personId, rows[0].id);
    for (const id of [await session(g, yoga), await session(g)]) expect((await book(member, id)).status).toBe(201);
    expect((await openGym(g, member.personId)).status).toBe(201);
    expect((await call(g, 'POST', `/orgs/${g.orgId}/plans`, { name: 'Nothing', ...membership, classTypeIds: [], openGym: false })).status).toBe(400);
  });

  it('can be chosen class types, and a refusal says why and what would admit', async () => {
    const g = await gym();
    const [yoga, boxing] = [await classType(g, 'Yoga'), await classType(g, 'Boxing')];
    const yogaOnly = await plan(g, 'Yoga only', { classTypeIds: [yoga, yoga] });
    expect(yogaOnly.classTypes).toEqual([{ id: yoga, name: 'Yoga' }]);
    const everything = await plan(g, 'Everything');
    const fight = await plan(g, 'Fight club', { classTypeIds: [boxing], openGym: false });
    const retired = await plan(g, 'Founders');
    await call(g, 'PATCH', `/orgs/${g.orgId}/plans/${retired.id}`, { active: false });
    const member = await addMemberWithAccount(h, g.orgId);
    await sell(g, member.personId, yogaOnly.id);
    const [yogaClass, boxingClass, untyped] = [await session(g, yoga), await session(g, boxing), await session(g)];

    expect(await accessTo(member, yogaClass)).toMatchObject({ covered: true, coveredBy: { planName: 'Yoga only', usesCredit: false }, refusal: null });
    expect((await book(member, yogaClass)).status).toBe(201);

    expect(await book(member, boxingClass)).toEqual({
      status: 403,
      body: { error: { code: 'no_membership', message: 'Yoga only does not cover Boxing. Plans that cover it: Everything, Fight club.' } },
    });
    expect(await accessTo(member, boxingClass)).toEqual({
      covered: false,
      coveredBy: null,
      refusal: {
        reason: 'not_covered',
        message: 'Yoga only does not cover Boxing. Plans that cover it: Everything, Fight club.',
        plans: [{ id: everything.id, name: 'Everything' }, { id: fight.id, name: 'Fight club' }],
      },
    });
    // A class without a type needs a plan that covers every class. Staff are told the same.
    const byStaff = await call(g, 'POST', `/orgs/${g.orgId}/class-sessions/${untyped}/reservations`, { personId: member.personId });
    expect(byStaff.body.error.message).toBe('Yoga only does not cover this class. Plans that cover it: Everything.');
  });

  it('includes open gym or not, whatever classes it covers', async () => {
    const g = await gym();
    const yoga = await classType(g, 'Yoga');
    const withGym = await plan(g, 'Yoga and open gym', { classTypeIds: [yoga] });
    const without = await plan(g, 'Classes only', { openGym: false });
    const [a, b] = [await addMemberWithAccount(h, g.orgId), await addMemberWithAccount(h, g.orgId)];
    await sell(g, a.personId, withGym.id);
    await sell(g, b.personId, without.id);
    expect((await openGym(g, a.personId)).status).toBe(201);
    expect(await openGym(g, b.personId)).toMatchObject({
      status: 403,
      body: { error: { code: 'no_membership', message: 'Classes only does not cover open gym. Plans that cover it: Yoga and open gym.' } },
    });
  });

  it('names at most four plans', async () => {
    const g = await gym();
    for (const name of ['A', 'B', 'C', 'D', 'E', 'F']) await plan(g, name);
    const member = await addMemberWithAccount(h, g.orgId);
    const { refusal } = await accessTo(member, await session(g));
    expect(refusal.message).toBe('No active membership or class credits cover this class. Plans that cover it: A, B, C, D, 2 more.');
    expect(refusal.plans).toHaveLength(6);
  });
});

describe('changing the rules', () => {
  it('keeps existing bookings and applies to the next one', async () => {
    const g = await gym();
    const [yoga, boxing] = [await classType(g, 'Yoga'), await classType(g, 'Boxing')];
    const all = await plan(g, 'All');
    const member = await addMemberWithAccount(h, g.orgId);
    await sell(g, member.personId, all.id);
    const booked = await book(member, await session(g, boxing));
    const next = await session(g, boxing);

    const url = `/orgs/${g.orgId}/plans/${all.id}`;
    expect((await call(g, 'PATCH', url, { classTypeIds: [yoga] })).body.classTypes).toEqual([{ id: yoga, name: 'Yoga' }]);
    expect((await call(member, 'GET', `/my/orgs/${g.orgId}/reservations`)).body).toMatchObject([{ id: booked.body.id, status: 'booked' }]);
    expect((await book(member, next)).status).toBe(403);
    // An edit that does not mention the rules leaves them alone; null covers everything again.
    expect((await call(g, 'PATCH', url, { name: 'Renamed' })).body.classTypes).toHaveLength(1);
    expect((await call(g, 'PATCH', url, { classTypeIds: null })).body.classTypes).toBeNull();
    expect((await book(member, next)).status).toBe(201);
  });

  it('moves upcoming classes of a series to its new type without touching who is booked', async () => {
    const g = await gym();
    const [yoga, boxing] = [await classType(g, 'Yoga'), await classType(g, 'Boxing')];
    const yogaOnly = await plan(g, 'Yoga only', { classTypeIds: [yoga] });
    const member = await addMemberWithAccount(h, g.orgId);
    await sell(g, member.personId, yogaOnly.id);
    const series = await made(g, `/orgs/${g.orgId}/class-series`, {
      locationId: g.locationId, classTypeId: yoga, name: 'Mornings', weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '07:00', durationMinutes: 60, capacity: 10,
      startsOn: new Date(Date.now() + DAY).toISOString().slice(0, 10),
    });
    const window = `from=${new Date().toISOString()}&to=${new Date(Date.now() + 10 * DAY).toISOString()}`;
    const upcoming = async () => (await call(member, 'GET', `/my/orgs/${g.orgId}/class-sessions?${window}`)).body as Json[];
    const [first] = await upcoming();
    expect(first).toMatchObject({ classType: { id: yoga }, access: { covered: true } });
    expect((await book(member, first!.id)).status).toBe(201);

    await call(g, 'PATCH', `/orgs/${g.orgId}/class-series/${series.id}`, { classTypeId: boxing });
    const after = await upcoming();
    expect(after.every((s) => s.classType.name === 'Boxing' && !s.access.covered)).toBe(true);
    expect(after[0]).toMatchObject({ id: first!.id, bookedCount: 1 });
    expect((await call(g, 'PATCH', `/orgs/${g.orgId}/class-series/${series.id}`, { classTypeId: null })).body.classType).toBeNull();
  });

  it('is respected when a waitlist moves up: someone no longer covered keeps their place and the next one gets the spot', async () => {
    const g = await gym();
    const [yoga, boxing] = [await classType(g, 'Yoga'), await classType(g, 'Boxing')];
    const [narrowing, all] = [await plan(g, 'Narrowing'), await plan(g, 'All')];
    const people = [];
    for (const p of [all, narrowing, all]) {
      const member = await addMemberWithAccount(h, g.orgId);
      await sell(g, member.personId, p.id);
      people.push(member);
    }
    const id = await session(g, boxing, { capacity: 1 });
    const [first, second, third] = [await book(people[0]!, id), await book(people[1]!, id), await book(people[2]!, id)];
    expect([first, second, third].map((r) => r.body.status)).toEqual(['booked', 'waitlisted', 'waitlisted']);

    await call(g, 'PATCH', `/orgs/${g.orgId}/plans/${narrowing.id}`, { classTypeIds: [yoga] });
    await call(people[0]!, 'DELETE', `/my/orgs/${g.orgId}/reservations/${first.body.id}`);
    const roster = (await call(g, 'GET', `/orgs/${g.orgId}/class-sessions/${id}/roster`)).body;
    expect(roster).toMatchObject([
      { id: third.body.id, status: 'booked' },
      { id: second.body.id, status: 'waitlisted', waitlistPosition: 1 },
    ]);
  });
});

describe('choosing what pays', () => {
  it('takes one that admits, unlimited first, then credits that expire soonest, then the narrower plan', async () => {
    const g = await gym();
    const [yoga, boxing] = [await classType(g, 'Yoga'), await classType(g, 'Boxing')];
    const member = await addMemberWithAccount(h, g.orgId);
    const hold = async (name: string, body: object) => sell(g, member.personId, (await plan(g, name, body)).id);
    const anyForever = await hold('Any, never expires', pack);
    const yogaForever = await hold('Yoga, never expires', { ...pack, classTypeIds: [yoga] });
    const anySoon = await hold('Any, 30 days', { ...pack, expiresAfterDays: 30 });
    const boxingUnlimited = await hold('Boxing unlimited', { classTypeIds: [boxing] });

    const uses = async (sessionId: string) => {
      const access = await accessTo(member, sessionId);
      const booked = await book(member, sessionId);
      expect(booked.status).toBe(201);
      const subscriptionId = await paidBy(booked.body.id);
      expect(access.coveredBy.subscriptionId).toBe(subscriptionId);
      return subscriptionId;
    };
    expect(await uses(await session(g, boxing))).toBe(boxingUnlimited);
    expect(await uses(await session(g, yoga))).toBe(anySoon);
    await h.db.pool.query('update subscriptions set credits_remaining = 0 where id = $1', [anySoon]);
    expect(await uses(await session(g, yoga))).toBe(yogaForever);
    expect(await uses(await session(g))).toBe(anyForever);
  });

  it('explains each way a membership can fall short, in the time zone of the class', async () => {
    const g = await gym('Pacific/Auckland');
    const everything = await plan(g, 'Everything');
    const tenPack = await plan(g, 'Ten pack', { ...pack, expiresAfterDays: 90 });
    const id = await session(g);
    const refusalFor = async (planId: string, change: string) => {
      const member = await addMemberWithAccount(h, g.orgId);
      const subscriptionId = await sell(g, member.personId, planId);
      await h.db.pool.query(`update subscriptions set ${change} where id = $1`, [subscriptionId]);
      const { refusal } = await accessTo(member, id);
      expect((await book(member, id)).body.error.message).toBe(refusal.message);
      return refusal;
    };
    const soon = `current_period_end = '${new Date(Date.now() + 60_000).toISOString()}'`;
    const day = new Intl.DateTimeFormat('en-US', { timeZone: 'Pacific/Auckland', weekday: 'long', month: 'long', day: 'numeric' }).format(Date.now() + 60_000);

    expect(await refusalFor(everything.id, soon)).toEqual({
      reason: 'period_ends',
      message: `Everything is paid until ${day}. Later classes can be booked once it has renewed.`,
      plans: [],
    });
    expect(await refusalFor(everything.id, `cancel_at_period_end = true, ${soon}`)).toMatchObject({
      reason: 'period_ends',
      message: `Everything ends on ${day}, before this class. Plans that cover it: Everything, Ten pack.`,
    });
    expect(await refusalFor(tenPack.id, 'credits_remaining = 0')).toMatchObject({
      reason: 'no_credits',
      message: 'Ten pack has no credits left. Plans that cover it: Everything, Ten pack.',
    });
    expect(await refusalFor(everything.id, "status = 'past_due'")).toEqual({
      reason: 'past_due',
      message: 'The payment for Everything is overdue. Booking opens again once it is paid.',
      plans: [],
    });
  });
});
