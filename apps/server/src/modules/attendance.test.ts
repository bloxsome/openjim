import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, unique, type Actor, type Harness } from '../test/harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

// Local helpers ---------------------------------------------------------------

type Owner = Awaited<ReturnType<typeof registerOwner>>;
type Member = Awaited<ReturnType<typeof addMemberWithAccount>>;

async function addLocation(owner: Actor): Promise<string> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/v1/orgs/${owner.orgId}/locations`,
    headers: owner.headers,
    payload: { name: 'Main floor', timezone: 'UTC' },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id;
}

/** A gym with one location. */
async function gym(): Promise<Owner & { locationId: string }> {
  const owner = await registerOwner(h);
  return { ...owner, locationId: await addLocation(owner) };
}

/** A session starting `startsInMs` from now (negative: already started), 60 minutes long unless told otherwise. */
async function addSession(g: Owner & { locationId: string }, startsInMs: number, capacity = 10, durationMinutes = 60): Promise<string> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/v1/orgs/${g.orgId}/class-sessions`,
    headers: g.headers,
    payload: { locationId: g.locationId, name: 'WOD', startsAt: new Date(Date.now() + startsInMs).toISOString(), durationMinutes, capacity },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id;
}

interface SubscriptionOptions {
  /** Null means unlimited. */
  credits: number | null;
  status?: 'active' | 'past_due' | 'canceled' | 'expired';
  periodEnd?: Date | null;
}

/** A membership or pack created straight in the database; the billing module is not involved. */
async function addSubscription(orgId: string, personId: string, opts: SubscriptionOptions): Promise<string> {
  const unlimited = opts.credits === null;
  const plan = await h.db.pool.query(
    `insert into plans (org_id, name, kind, price_amount, currency, interval_unit, interval_count, class_credits)
     values ($1, $2, $3, 1000, 'USD', $4, $5, $6) returning id`,
    [orgId, unlimited ? 'Unlimited' : '10-class pack', unlimited ? 'recurring' : 'pack', unlimited ? 'month' : null, unlimited ? 1 : null, unlimited ? null : 10],
  );
  const sub = await h.db.pool.query(
    `insert into subscriptions (org_id, person_id, plan_id, status, price_amount, currency, credits_remaining, current_period_end)
     values ($1, $2, $3, $4, 1000, 'USD', $5, $6) returning id`,
    [orgId, personId, plan.rows[0].id, opts.status ?? 'active', opts.credits, opts.periodEnd ?? null],
  );
  return sub.rows[0].id;
}

async function creditsOf(subscriptionId: string): Promise<number | null> {
  const res = await h.db.pool.query('select credits_remaining from subscriptions where id = $1', [subscriptionId]);
  return res.rows[0].credits_remaining;
}

async function memberWith(orgId: string, credits: number | null): Promise<Member & { subscriptionId: string }> {
  const member = await addMemberWithAccount(h, orgId);
  return { ...member, subscriptionId: await addSubscription(orgId, member.personId, { credits }) };
}

/** A profile without a sign-in account, as staff would create at the front desk. */
async function addPerson(orgId: string): Promise<string> {
  const res = await h.db.pool.query(
    `insert into people (org_id, first_name, last_name, email, status) values ($1, 'Walt', 'Walkin', $2, 'active') returning id`,
    [orgId, `walkin-${unique()}@example.com`],
  );
  return res.rows[0].id;
}

async function addDocument(orgId: string, name: string, opts: { required?: boolean; active?: boolean } = {}): Promise<string> {
  const doc = await h.db.pool.query('insert into documents (org_id, name, required, active) values ($1, $2, $3, $4) returning id', [
    orgId,
    name,
    opts.required ?? true,
    opts.active ?? true,
  ]);
  await h.db.pool.query("insert into document_versions (org_id, document_id, version, body) values ($1, $2, 1, 'I accept the risks.')", [
    orgId,
    doc.rows[0].id,
  ]);
  return doc.rows[0].id;
}

async function sign(orgId: string, documentId: string, personId: string, version = 1): Promise<void> {
  await h.db.pool.query("insert into signatures (org_id, document_id, version, person_id, signed_name) values ($1, $2, $3, $4, 'Mia Member')", [
    orgId,
    documentId,
    version,
    personId,
  ]);
}

async function publishNewVersion(orgId: string, documentId: string): Promise<void> {
  await h.db.pool.query("insert into document_versions (org_id, document_id, version, body) values ($1, $2, 2, 'I accept the new risks.')", [orgId, documentId]);
  await h.db.pool.query('update documents set version = 2 where id = $1', [documentId]);
}

async function eventsOf(orgId: string, type: string): Promise<Array<Record<string, unknown>>> {
  const res = await h.db.pool.query('select payload from outbox_events where org_id = $1 and type = $2 order by occurred_at, id', [orgId, type]);
  return res.rows.map((r) => r.payload);
}

async function reservationRow(id: string) {
  const res = await h.db.pool.query('select status, subscription_id, credit_held, canceled_at from reservations where id = $1', [id]);
  return res.rows[0];
}

const bookSelf = (member: Actor, sessionId: string) =>
  h.app.inject({ method: 'POST', url: `/v1/my/orgs/${member.orgId}/reservations`, headers: member.headers, payload: { sessionId } });

const bookFor = (staff: Actor, sessionId: string, personId: string, override?: boolean) =>
  h.app.inject({
    method: 'POST',
    url: `/v1/orgs/${staff.orgId}/class-sessions/${sessionId}/reservations`,
    headers: staff.headers,
    payload: { personId, ...(override === undefined ? {} : { override }) },
  });

const cancelSelf = (member: Actor, reservationId: string) =>
  h.app.inject({ method: 'DELETE', url: `/v1/my/orgs/${member.orgId}/reservations/${reservationId}`, headers: member.headers });

const cancelFor = (staff: Actor, reservationId: string) =>
  h.app.inject({ method: 'DELETE', url: `/v1/orgs/${staff.orgId}/reservations/${reservationId}`, headers: staff.headers });

const checkInFor = (staff: Actor, payload: Record<string, unknown>) =>
  h.app.inject({
    method: 'POST',
    url: `/v1/orgs/${staff.orgId}/checkins`,
    headers: staff.headers,
    payload: { ...(payload.override ? { reason: 'Coach said yes' } : {}), ...payload },
  });

const checkInSelf = (member: Actor, sessionId: string) =>
  h.app.inject({ method: 'POST', url: `/v1/my/orgs/${member.orgId}/checkins`, headers: member.headers, payload: { sessionId } });

async function roster(g: Actor, sessionId: string): Promise<Array<{ id: string; personId: string; status: string; waitlistPosition: number | null; checkedIn: boolean }>> {
  const res = await h.app.inject({ url: `/v1/orgs/${g.orgId}/class-sessions/${sessionId}/roster`, headers: g.headers });
  expect(res.statusCode).toBe(200);
  return res.json();
}

// Booking ---------------------------------------------------------------------

describe('booking', () => {
  it('books a member with an unlimited membership and holds no credit', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY);
    const member = await memberWith(g.orgId, null);

    const res = await bookSelf(member, sessionId);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ sessionId, personId: member.personId, status: 'booked', waitlistPosition: null, checkedIn: false });
    expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
    expect(Math.abs(Date.now() - Date.parse(body.createdAt))).toBeLessThan(MINUTE);

    expect(await reservationRow(body.id)).toMatchObject({ status: 'booked', subscription_id: member.subscriptionId, credit_held: false, canceled_at: null });
    expect(await creditsOf(member.subscriptionId)).toBeNull();
    expect(await eventsOf(g.orgId, 'reservation.booked')).toEqual([{ reservationId: body.id, sessionId, personId: member.personId }]);

    const mine = await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/reservations`, headers: member.headers });
    expect(mine.statusCode).toBe(200);
    expect(mine.json()).toMatchObject([{ id: body.id, status: 'booked', session: { id: sessionId, name: 'WOD', bookedCount: 1, waitlistCount: 0 } }]);
  });

  it('holds a credit when booking with a pack and returns it on cancel', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY);
    const member = await memberWith(g.orgId, 5);

    const booked = (await bookSelf(member, sessionId)).json();
    expect(booked.status).toBe('booked');
    expect(await creditsOf(member.subscriptionId)).toBe(4);
    expect(await reservationRow(booked.id)).toMatchObject({ subscription_id: member.subscriptionId, credit_held: true });

    const canceled = await cancelSelf(member, booked.id);
    expect(canceled.statusCode).toBe(200);
    expect(canceled.json()).toMatchObject({ id: booked.id, status: 'canceled', waitlistPosition: null });
    expect(await creditsOf(member.subscriptionId)).toBe(5);
    const row = await reservationRow(booked.id);
    expect(row).toMatchObject({ status: 'canceled', credit_held: false });
    expect(row.canceled_at).toBeInstanceOf(Date);
    expect(await eventsOf(g.orgId, 'reservation.canceled')).toEqual([{ reservationId: booked.id, sessionId, personId: member.personId }]);

    // Canceling again changes nothing, and the spot can be booked again.
    expect((await cancelSelf(member, booked.id)).statusCode).toBe(200);
    expect(await creditsOf(member.subscriptionId)).toBe(5);
    expect(await eventsOf(g.orgId, 'reservation.canceled')).toHaveLength(1);
    expect((await bookSelf(member, sessionId)).statusCode).toBe(201);
    expect(await creditsOf(member.subscriptionId)).toBe(4);
    expect((await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/reservations`, headers: member.headers })).json()).toHaveLength(1);
  });

  it('prefers an unlimited membership over spending a pack credit', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY);
    const member = await memberWith(g.orgId, 3);
    const unlimited = await addSubscription(g.orgId, member.personId, { credits: null, periodEnd: new Date(Date.now() + 20 * DAY) });
    const booked = (await bookSelf(member, sessionId)).json();
    expect(await reservationRow(booked.id)).toMatchObject({ subscription_id: unlimited, credit_held: false });
    expect(await creditsOf(member.subscriptionId)).toBe(3);
  });

  it('refuses a canceled session, a started session and a second booking', async () => {
    const g = await gym();
    const member = await memberWith(g.orgId, null);

    const canceled = await addSession(g, DAY);
    await h.app.inject({ method: 'POST', url: `/v1/orgs/${g.orgId}/class-sessions/${canceled}/cancel`, headers: g.headers });
    const r1 = await bookSelf(member, canceled);
    expect(r1.statusCode).toBe(409);
    expect(r1.json().error.code).toBe('session_canceled');

    const started = await addSession(g, -5 * MINUTE);
    const r2 = await bookSelf(member, started);
    expect(r2.statusCode).toBe(409);
    expect(r2.json().error.code).toBe('session_started');
    const r2staff = await bookFor(g, started, member.personId);
    expect(r2staff.json().error.code).toBe('session_started');

    const open = await addSession(g, DAY);
    expect((await bookSelf(member, open)).statusCode).toBe(201);
    const r3 = await bookSelf(member, open);
    expect(r3.statusCode).toBe(409);
    expect(r3.json().error).toEqual({ code: 'already_booked', message: 'Already booked into this class' });
    expect((await bookFor(g, open, member.personId, true)).json().error.code).toBe('already_booked');

    expect((await bookSelf(member, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await h.db.pool.query('select count(*)::int as n from reservations where person_id = $1', [member.personId])).rows[0].n).toBe(1);
  });

  it('refuses until every required document is signed in its current version', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY);
    const member = await memberWith(g.orgId, null);
    const waiver = await addDocument(g.orgId, 'Liability waiver');
    const rules = await addDocument(g.orgId, 'House rules');
    await addDocument(g.orgId, 'Photo consent', { required: false });
    await addDocument(g.orgId, 'Old waiver', { active: false });

    const refused = await bookSelf(member, sessionId);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toEqual({ code: 'waiver_required', message: 'These documents must be signed first: House rules, Liability waiver' });

    await sign(g.orgId, rules, member.personId);
    const stillRefused = await bookSelf(member, sessionId);
    expect(stillRefused.json().error.message).toBe('These documents must be signed first: Liability waiver');
    expect((await bookFor(g, sessionId, member.personId)).json().error.code).toBe('waiver_required');

    await sign(g.orgId, waiver, member.personId);
    const booked = await bookSelf(member, sessionId);
    expect(booked.statusCode).toBe(201);

    // A new version must be signed again before the next booking.
    await publishNewVersion(g.orgId, waiver);
    const next = await addSession(g, 2 * DAY);
    expect((await bookSelf(member, next)).json().error.code).toBe('waiver_required');
    await sign(g.orgId, waiver, member.personId, 2);
    expect((await bookSelf(member, next)).statusCode).toBe(201);
  });

  it('refuses without a membership that covers the class', async () => {
    const g = await gym();
    const sessionId = await addSession(g, 2 * DAY);
    const expectRefused = async (member: Actor, code = 'no_membership') => {
      const res = await bookSelf(member, sessionId);
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe(code);
    };

    const none = await addMemberWithAccount(h, g.orgId);
    await expectRefused(none);

    const pastDue = await addMemberWithAccount(h, g.orgId);
    await addSubscription(g.orgId, pastDue.personId, { credits: null, status: 'past_due' });
    await expectRefused(pastDue, 'past_due');

    const canceled = await addMemberWithAccount(h, g.orgId);
    await addSubscription(g.orgId, canceled.personId, { credits: null, status: 'canceled' });
    await expectRefused(canceled);

    const emptyPack = await addMemberWithAccount(h, g.orgId);
    await addSubscription(g.orgId, emptyPack.personId, { credits: 0 });
    await expectRefused(emptyPack, 'no_credits');

    // The pack expires tomorrow; the class is the day after.
    const expiring = await addMemberWithAccount(h, g.orgId);
    await addSubscription(g.orgId, expiring.personId, { credits: 5, periodEnd: new Date(Date.now() + DAY) });
    await expectRefused(expiring);

    // Someone else's membership does not help.
    await memberWith(g.orgId, null);
    await expectRefused(none);

    expect((await h.db.pool.query('select count(*)::int as n from reservations where session_id = $1', [sessionId])).rows[0].n).toBe(0);
    // Once the past-due membership is paid, the same person can book.
    await h.db.pool.query("update subscriptions set status = 'active' where person_id = $1", [pastDue.personId]);
    expect((await bookSelf(pastDue, sessionId)).statusCode).toBe(201);
  });

  it('never oversells: five concurrent bookings for one spot give one booking and a waitlist of four', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY, 1);
    const members = [];
    for (let i = 0; i < 5; i++) members.push(await memberWith(g.orgId, 3));

    const responses = await Promise.all(members.map((m) => bookSelf(m, sessionId)));
    expect(responses.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
    const bodies = responses.map((r) => r.json());
    expect(bodies.filter((b) => b.status === 'booked')).toHaveLength(1);
    expect(bodies.filter((b) => b.status === 'waitlisted')).toHaveLength(4);

    const list = await roster(g, sessionId);
    expect(list.map((r) => r.status)).toEqual(['booked', 'waitlisted', 'waitlisted', 'waitlisted', 'waitlisted']);
    expect(list.map((r) => r.waitlistPosition)).toEqual([null, 1, 2, 3, 4]);

    // Only the person with the spot paid a credit.
    const winner = members.find((m) => m.personId === list[0]!.personId)!;
    for (const m of members) expect(await creditsOf(m.subscriptionId)).toBe(m === winner ? 2 : 3);
    const held = await h.db.pool.query('select count(*)::int as n from reservations where session_id = $1 and credit_held', [sessionId]);
    expect(held.rows[0].n).toBe(1);
    expect(await eventsOf(g.orgId, 'reservation.booked')).toHaveLength(1);
    expect(await eventsOf(g.orgId, 'reservation.waitlisted')).toHaveLength(4);

    const session = await h.app.inject({ url: `/v1/orgs/${g.orgId}/class-sessions/${sessionId}`, headers: g.headers });
    expect(session.json()).toMatchObject({ capacity: 1, bookedCount: 1, waitlistCount: 4 });
  });

  it('does not spend one credit twice when the same member books two classes at once', async () => {
    const g = await gym();
    const sessions = [await addSession(g, DAY), await addSession(g, 2 * DAY), await addSession(g, 3 * DAY)];
    const member = await memberWith(g.orgId, 1);
    const responses = await Promise.all(sessions.map((s) => bookSelf(member, s)));
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 403, 403]);
    expect(await creditsOf(member.subscriptionId)).toBe(0);
  });
});

// Waitlist --------------------------------------------------------------------

describe('waitlist', () => {
  it('promotes the first person waiting when a spot opens and holds their credit then', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY, 1);
    const first = await memberWith(g.orgId, 2);
    const second = await memberWith(g.orgId, 2);
    const third = await memberWith(g.orgId, 2);

    const a = (await bookSelf(first, sessionId)).json();
    const b = (await bookSelf(second, sessionId)).json();
    const c = (await bookSelf(third, sessionId)).json();
    expect([a.status, b.status, c.status]).toEqual(['booked', 'waitlisted', 'waitlisted']);
    expect([b.waitlistPosition, c.waitlistPosition]).toEqual([1, 2]);
    expect(await reservationRow(b.id)).toMatchObject({ subscription_id: null, credit_held: false });
    expect(await creditsOf(second.subscriptionId)).toBe(2);
    expect(await eventsOf(g.orgId, 'reservation.waitlisted')).toHaveLength(2);
    const waiting = await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/reservations`, headers: third.headers });
    expect(waiting.json()).toMatchObject([{ id: c.id, status: 'waitlisted', waitlistPosition: 2 }]);

    expect((await cancelSelf(first, a.id)).statusCode).toBe(200);

    expect(await creditsOf(first.subscriptionId)).toBe(2);
    expect(await creditsOf(second.subscriptionId)).toBe(1);
    expect(await creditsOf(third.subscriptionId)).toBe(2);
    expect(await reservationRow(b.id)).toMatchObject({ status: 'booked', subscription_id: second.subscriptionId, credit_held: true });
    expect(await eventsOf(g.orgId, 'reservation.promoted')).toEqual([{ reservationId: b.id, sessionId, personId: second.personId }]);
    const list = await roster(g, sessionId);
    expect(list.map((r) => [r.personId, r.status, r.waitlistPosition])).toEqual([
      [second.personId, 'booked', null],
      [third.personId, 'waitlisted', 1],
    ]);

    // Leaving the waitlist frees no spot and promotes nobody.
    expect((await cancelSelf(third, c.id)).statusCode).toBe(200);
    expect(await eventsOf(g.orgId, 'reservation.promoted')).toHaveLength(1);
    expect(await creditsOf(third.subscriptionId)).toBe(2);
  });

  it('skips someone whose pack ran out while they waited, and keeps their place', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY, 1);
    const holder = await memberWith(g.orgId, null);
    const ranOut = await memberWith(g.orgId, 1);
    const lapsed = await memberWith(g.orgId, null);
    const entitled = await memberWith(g.orgId, 1);

    const a = (await bookSelf(holder, sessionId)).json();
    const b = (await bookSelf(ranOut, sessionId)).json();
    const c = (await bookSelf(lapsed, sessionId)).json();
    const d = (await bookSelf(entitled, sessionId)).json();
    expect([b.waitlistPosition, c.waitlistPosition, d.waitlistPosition]).toEqual([1, 2, 3]);

    // While waiting, one spends their last credit elsewhere and another stops paying.
    const other = await addSession(g, 2 * DAY);
    expect((await bookSelf(ranOut, other)).statusCode).toBe(201);
    expect(await creditsOf(ranOut.subscriptionId)).toBe(0);
    await h.db.pool.query("update subscriptions set status = 'past_due' where id = $1", [lapsed.subscriptionId]);

    expect((await cancelFor(g, a.id)).statusCode).toBe(200);

    expect(await reservationRow(d.id)).toMatchObject({ status: 'booked', subscription_id: entitled.subscriptionId, credit_held: true });
    expect(await creditsOf(entitled.subscriptionId)).toBe(0);
    expect(await reservationRow(b.id)).toMatchObject({ status: 'waitlisted', credit_held: false });
    expect(await reservationRow(c.id)).toMatchObject({ status: 'waitlisted', credit_held: false });
    expect(await eventsOf(g.orgId, 'reservation.promoted')).toEqual([{ reservationId: d.id, sessionId, personId: entitled.personId }]);
    const list = await roster(g, sessionId);
    expect(list.map((r) => [r.personId, r.status, r.waitlistPosition])).toEqual([
      [entitled.personId, 'booked', null],
      [ranOut.personId, 'waitlisted', 1],
      [lapsed.personId, 'waitlisted', 2],
    ]);
  });

  it('leaves the spot empty when nobody waiting is entitled, and promotes nobody once the class has started', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY, 1);
    const holder = await memberWith(g.orgId, null);
    const waiting = await memberWith(g.orgId, null);
    const a = (await bookSelf(holder, sessionId)).json();
    const b = (await bookSelf(waiting, sessionId)).json();
    await h.db.pool.query("update subscriptions set status = 'canceled' where id = $1", [waiting.subscriptionId]);
    expect((await cancelSelf(holder, a.id)).statusCode).toBe(200);
    expect((await roster(g, sessionId)).map((r) => r.status)).toEqual(['waitlisted']);
    expect(await reservationRow(b.id)).toMatchObject({ status: 'waitlisted' });

    // A class that began a minute ago: staff cancel a booking, the waitlist stays put.
    const started = await addSession(g, DAY, 1);
    const x = (await bookSelf(holder, started)).json();
    const y = await memberWith(g.orgId, 4);
    const yBooking = (await bookSelf(y, started)).json();
    expect(yBooking.status).toBe('waitlisted');
    await h.db.pool.query("update class_sessions set starts_at = now() - interval '1 minute' where id = $1", [started]);
    expect((await cancelFor(g, x.id)).statusCode).toBe(200);
    expect(await reservationRow(yBooking.id)).toMatchObject({ status: 'waitlisted', credit_held: false });
    expect(await creditsOf(y.subscriptionId)).toBe(4);
    expect(await eventsOf(g.orgId, 'reservation.promoted')).toEqual([]);
  });
});

// Canceling and staff actions ---------------------------------------------------

describe('two classes with the same people', () => {
  /** Two members with a pack each, the one whose membership is locked first coming first. */
  async function pair(g: Owner) {
    const members = [await memberWith(g.orgId, 5), await memberWith(g.orgId, 5)] as const;
    const [low, high] = members[0].subscriptionId < members[1].subscriptionId ? members : ([members[1], members[0]] as const);
    return { low, high };
  }

  /** Do `change` while something else has one membership locked, and see that it does not hold the other as it waits. */
  async function whileLocked(held: Member & { subscriptionId: string }, other: { subscriptionId: string }, change: () => ReturnType<typeof bookSelf>) {
    const elsewhere = await h.db.pool.connect();
    try {
      await elsewhere.query('begin');
      const { pid } = (await elsewhere.query('select pg_backend_pid() as pid')).rows[0];
      const lock = 'select 1 from subscriptions where id = $1 for update nowait';
      await elsewhere.query(lock, [held.subscriptionId]);
      const changing = Promise.resolve(change());
      await expect.poll(async () => (await h.db.pool.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rowCount).toBe(1);
      await elsewhere.query(lock, [other.subscriptionId]);
      await elsewhere.query('commit');
      expect((await changing).statusCode).toBe(200);
    } finally {
      await elsewhere.query('rollback');
      elsewhere.release();
    }
  }

  it('locks memberships in the same order whoever booked first, when a class is canceled or a place goes to the waitlist', async () => {
    const g = await gym();
    const { low, high } = await pair(g);
    const canceled = await addSession(g, DAY);
    for (const m of [high, low]) expect((await bookSelf(m, canceled)).statusCode).toBe(201);
    await whileLocked(low, high, () => h.app.inject({ method: 'POST', url: `/v1/orgs/${g.orgId}/class-sessions/${canceled}/cancel`, headers: g.headers }));

    const full = await addSession(g, DAY, 1);
    const place = (await bookSelf(high, full)).json();
    expect((await bookSelf(low, full)).json().status).toBe('waitlisted');
    await whileLocked(low, high, () => cancelSelf(high, place.id));
    expect([await creditsOf(low.subscriptionId), await creditsOf(high.subscriptionId)]).toEqual([4, 5]);
  });

  it('does so for all the classes of a series at once', async () => {
    const g = await gym();
    const { low, high } = await pair(g);
    const first = await memberWith(g.orgId, null);
    const at = `/v1/orgs/${g.orgId}/class-series`;
    const payload = { locationId: g.locationId, name: 'WOD', weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '12:00', durationMinutes: 60, capacity: 1, startsOn: '2020-01-01' };
    const series = (await h.app.inject({ method: 'POST', url: at, headers: g.headers, payload })).json();
    const { rows } = await h.db.pool.query("select id from class_sessions where series_id = $1 and starts_at > now() + interval '1 day' order by starts_at", [series.id]);
    const change = (body: object) => () => h.app.inject({ method: 'PATCH', url: `${at}/${series.id}`, headers: g.headers, payload: body });
    // The sooner class is dealt with first.
    for (const [i, waiting] of [high, low].entries()) {
      expect((await bookSelf(first, rows[i].id)).json().status).toBe('booked');
      expect((await bookSelf(waiting, rows[i].id)).json().status).toBe('waitlisted');
    }
    await whileLocked(low, high, change({ capacity: 2 }));
    expect([await creditsOf(low.subscriptionId), await creditsOf(high.subscriptionId)]).toEqual([4, 4]);
    await whileLocked(low, high, change({ active: false }));
    expect([await creditsOf(low.subscriptionId), await creditsOf(high.subscriptionId)]).toEqual([5, 5]);
  });
});

describe('canceling and staff booking', () => {
  it("does not let a member touch someone else's reservation", async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY);
    const mia = await memberWith(g.orgId, 2);
    const max = await memberWith(g.orgId, 2);
    const booking = (await bookSelf(mia, sessionId)).json();

    expect((await cancelSelf(max, booking.id)).statusCode).toBe(404);
    // A member is not staff, so the staff routes do not exist for them.
    expect((await cancelFor(max, booking.id)).statusCode).toBe(404);
    expect((await bookFor(max, sessionId, max.personId, true)).statusCode).toBe(404);
    expect((await checkInFor(max, { personId: max.personId, sessionId, override: true })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/reservations`, headers: max.headers })).json()).toEqual([]);

    // Another gym's staff and members cannot reach it either.
    const rival = await gym();
    const rivalMember = await memberWith(rival.orgId, null);
    expect((await h.app.inject({ method: 'DELETE', url: `/v1/orgs/${rival.orgId}/reservations/${booking.id}`, headers: rival.headers })).statusCode).toBe(404);
    expect((await cancelFor({ ...rival, orgId: g.orgId }, booking.id)).statusCode).toBe(404);
    expect((await cancelSelf(rivalMember, booking.id)).statusCode).toBe(404);
    expect((await bookFor(rival, sessionId, rivalMember.personId, true)).statusCode).toBe(404);
    expect((await bookFor(g, sessionId, rivalMember.personId, true)).statusCode).toBe(404);

    expect(await reservationRow(booking.id)).toMatchObject({ status: 'booked', credit_held: true });
    expect(await creditsOf(mia.subscriptionId)).toBe(1);
    expect((await cancelSelf(mia, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });

  it('stops members canceling once the class has started; staff still can', async () => {
    const g = await gym();
    const sessionId = await addSession(g, DAY);
    const member = await memberWith(g.orgId, 3);
    const booking = (await bookSelf(member, sessionId)).json();
    await h.db.pool.query("update class_sessions set starts_at = now() - interval '2 minutes' where id = $1", [sessionId]);

    const refused = await cancelSelf(member, booking.id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('session_started');
    expect(await creditsOf(member.subscriptionId)).toBe(2);

    const byStaff = await cancelFor(g, booking.id);
    expect(byStaff.statusCode).toBe(200);
    expect(byStaff.json().status).toBe('canceled');
    expect(await creditsOf(member.subscriptionId)).toBe(3);
  });

  it('lets coaches and front desk book and cancel for others, by the normal rules', async () => {
    const g = await gym();
    const coach = await addStaff(h, g, 'Coach');
    const frontDesk = await addStaff(h, g, 'Front desk');
    const sessionId = await addSession(g, DAY, 1);
    const member = await memberWith(g.orgId, 2);
    const walkIn = await addPerson(g.orgId);

    const booked = await bookFor(coach, sessionId, member.personId);
    expect(booked.statusCode).toBe(201);
    expect(booked.json()).toMatchObject({ personId: member.personId, status: 'booked' });
    expect(await creditsOf(member.subscriptionId)).toBe(1);

    const refused = await bookFor(frontDesk, sessionId, walkIn);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('no_membership');

    expect((await cancelFor(frontDesk, booked.json().id)).statusCode).toBe(200);
    expect(await creditsOf(member.subscriptionId)).toBe(2);

    // A role without attendance.manage cannot.
    const roleRes = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${g.orgId}/roles`,
      headers: g.headers,
      payload: { name: 'Bookkeeper', permissions: ['billing.read'] },
    });
    expect(roleRes.statusCode).toBe(201);
    const bookkeeper = await addStaff(h, g, 'Bookkeeper');
    expect((await bookFor(bookkeeper, sessionId, member.personId)).statusCode).toBe(403);
    expect((await cancelFor(bookkeeper, booked.json().id)).statusCode).toBe(403);
    expect((await checkInFor(bookkeeper, { personId: member.personId, sessionId })).statusCode).toBe(403);
    expect((await h.app.inject({ url: `/v1/orgs/${g.orgId}/people/${member.personId}/checkins`, headers: bookkeeper.headers })).statusCode).toBe(403);
    // Nor see who is booked, without a permission that shows members.
    expect((await h.app.inject({ url: `/v1/orgs/${g.orgId}/class-sessions/${sessionId}/roster`, headers: bookkeeper.headers })).statusCode).toBe(403);
  });

  it('staff override books past waivers, membership, capacity and start time, without a credit', async () => {
    const g = await gym();
    const coach = await addStaff(h, g, 'Coach');
    await addDocument(g.orgId, 'Liability waiver');
    const sessionId = await addSession(g, DAY, 1);
    const walkIn = await addPerson(g.orgId);
    const packHolder = await memberWith(g.orgId, 5);

    // Without override the rules apply to staff too.
    expect((await bookFor(coach, sessionId, walkIn)).json().error.code).toBe('waiver_required');
    expect((await bookFor(coach, sessionId, walkIn, false)).json().error.code).toBe('waiver_required');

    const first = await bookFor(coach, sessionId, walkIn, true);
    expect(first.statusCode).toBe(201);
    expect(first.json().status).toBe('booked');
    // The class is now full; override books anyway and takes no credit.
    const second = await bookFor(coach, sessionId, packHolder.personId, true);
    expect(second.statusCode).toBe(201);
    expect(second.json()).toMatchObject({ status: 'booked', waitlistPosition: null });
    expect(await reservationRow(second.json().id)).toMatchObject({ subscription_id: null, credit_held: false });
    expect(await creditsOf(packHolder.subscriptionId)).toBe(5);
    expect((await h.app.inject({ url: `/v1/orgs/${g.orgId}/class-sessions/${sessionId}`, headers: g.headers })).json()).toMatchObject({ capacity: 1, bookedCount: 2 });

    // Still refused: duplicates and canceled classes.
    expect((await bookFor(coach, sessionId, walkIn, true)).json().error.code).toBe('already_booked');
    await h.app.inject({ method: 'POST', url: `/v1/orgs/${g.orgId}/class-sessions/${sessionId}/cancel`, headers: g.headers });
    const another = await addPerson(g.orgId);
    expect((await bookFor(coach, sessionId, another, true)).json().error.code).toBe('session_canceled');
    // Canceling an override booking gives back nothing, because nothing was taken.
    expect(await creditsOf(packHolder.subscriptionId)).toBe(5);

    const started = await addSession(g, -10 * MINUTE);
    expect((await bookFor(coach, started, another, true)).statusCode).toBe(201);
    expect((await bookFor(coach, started, '00000000-0000-4000-8000-000000000000', true)).statusCode).toBe(404);
    expect(await eventsOf(g.orgId, 'reservation.booked')).toHaveLength(3);
  });

  it('lists only upcoming live reservations, soonest first', async () => {
    const g = await gym();
    const member = await memberWith(g.orgId, null);
    const later = await addSession(g, 2 * DAY);
    const sooner = await addSession(g, DAY);
    const toCancel = await addSession(g, 3 * DAY);
    const sessionCanceled = await addSession(g, 4 * DAY);
    const over = await addSession(g, DAY);
    const inProgress = await addSession(g, DAY);
    const ids: Record<string, string> = {};
    for (const s of [later, sooner, toCancel, sessionCanceled, over, inProgress]) ids[s] = (await bookSelf(member, s)).json().id;
    await cancelSelf(member, ids[toCancel]!);
    await h.app.inject({ method: 'POST', url: `/v1/orgs/${g.orgId}/class-sessions/${sessionCanceled}/cancel`, headers: g.headers });
    await h.db.pool.query("update class_sessions set starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours' where id = $1", [over]);
    await h.db.pool.query("update class_sessions set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where id = $1", [inProgress]);

    const res = await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/reservations`, headers: member.headers });
    expect(res.json().map((r: { id: string }) => r.id)).toEqual([ids[inProgress], ids[sooner], ids[later]]);
    expect((await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/reservations`, headers: g.headers })).statusCode).toBe(404);
  });
});

// Check-in --------------------------------------------------------------------

describe('check-in', () => {
  it('checks a booked person in to a class once', async () => {
    const g = await gym();
    const coach = await addStaff(h, g, 'Coach');
    const sessionId = await addSession(g, 10 * MINUTE);
    const member = await memberWith(g.orgId, 3);
    await bookSelf(member, sessionId);

    const res = await checkInFor(coach, { personId: member.personId, sessionId });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ personId: member.personId, sessionId, locationId: g.locationId, method: 'staff' });
    expect(Math.abs(Date.now() - Date.parse(res.json().checkedInAt))).toBeLessThan(MINUTE);
    // Booking already took the credit; attending takes no second one.
    expect(await creditsOf(member.subscriptionId)).toBe(2);

    const again = await checkInFor(coach, { personId: member.personId, sessionId, method: 'kiosk' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(res.json());
    const selfAgain = await checkInSelf(member, sessionId);
    expect(selfAgain.statusCode).toBe(200);
    expect(selfAgain.json().id).toBe(res.json().id);

    expect((await h.db.pool.query('select count(*)::int as n from checkins where session_id = $1', [sessionId])).rows[0].n).toBe(1);
    expect(await eventsOf(g.orgId, 'checkin.created')).toEqual([{ checkinId: res.json().id, personId: member.personId, appointmentId: null, sessionId, method: 'staff' }]);
    expect((await roster(g, sessionId))[0]).toMatchObject({ personId: member.personId, checkedIn: true });
    const mine = await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/reservations`, headers: member.headers });
    expect(mine.json()[0].checkedIn).toBe(true);
  });

  it('needs a booked spot unless staff override, which books on the spot', async () => {
    const g = await gym();
    const sessionId = await addSession(g, -5 * MINUTE, 1);
    const booked = await addPerson(g.orgId);
    const walkIn = await addPerson(g.orgId);
    expect((await bookFor(g, sessionId, booked, true)).statusCode).toBe(201);

    const refused = await checkInFor(g, { personId: walkIn, sessionId });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('not_booked');
    expect((await h.db.pool.query('select count(*)::int as n from reservations where person_id = $1', [walkIn])).rows[0].n).toBe(0);

    const overridden = await checkInFor(g, { personId: walkIn, sessionId, override: true, method: 'kiosk' });
    expect(overridden.statusCode).toBe(201);
    expect(overridden.json()).toMatchObject({ personId: walkIn, sessionId, method: 'kiosk' });
    const list = await roster(g, sessionId);
    expect(list.map((r) => [r.personId, r.status, r.checkedIn])).toEqual([
      [booked, 'booked', false],
      [walkIn, 'booked', true],
    ]);
    expect(await eventsOf(g.orgId, 'reservation.booked')).toHaveLength(2);

    expect((await checkInFor(g, { personId: '00000000-0000-4000-8000-000000000000', sessionId, override: true })).statusCode).toBe(404);
    expect((await checkInFor(g, { personId: walkIn, sessionId: '00000000-0000-4000-8000-000000000000', override: true })).statusCode).toBe(404);
    const canceled = await addSession(g, HOUR);
    await h.app.inject({ method: 'POST', url: `/v1/orgs/${g.orgId}/class-sessions/${canceled}/cancel`, headers: g.headers });
    expect((await checkInFor(g, { personId: walkIn, sessionId: canceled, override: true })).json().error.code).toBe('session_canceled');
  });

  it('treats someone on the waitlist as not booked; override gives them a spot', async () => {
    const g = await gym();
    const sessionId = await addSession(g, 10 * MINUTE, 1);
    const holder = await memberWith(g.orgId, null);
    const waiting = await memberWith(g.orgId, 2);
    await bookSelf(holder, sessionId);
    const place = (await bookSelf(waiting, sessionId)).json();
    expect(place.status).toBe('waitlisted');

    expect((await checkInFor(g, { personId: waiting.personId, sessionId })).json().error.code).toBe('not_booked');
    expect((await checkInSelf(waiting, sessionId)).json().error.code).toBe('not_booked');

    expect((await checkInFor(g, { personId: waiting.personId, sessionId, override: true })).statusCode).toBe(201);
    expect(await reservationRow(place.id)).toMatchObject({ status: 'booked', subscription_id: null, credit_held: false });
    expect(await creditsOf(waiting.subscriptionId)).toBe(2);
    expect(await eventsOf(g.orgId, 'reservation.promoted')).toEqual([{ reservationId: place.id, sessionId, personId: waiting.personId }]);
    // Still exactly one live reservation for them.
    expect((await roster(g, sessionId)).filter((r) => r.personId === waiting.personId)).toHaveLength(1);
  });

  it('lets a member check in from 30 minutes before the start until the end', async () => {
    const g = await gym();
    const member = await memberWith(g.orgId, null);
    const sessionId = await addSession(g, 2 * HOUR);
    await bookSelf(member, sessionId);
    const setStart = (interval: string) =>
      h.db.pool.query(`update class_sessions set starts_at = now() + $2::interval, ends_at = now() + $2::interval + interval '60 minutes' where id = $1`, [sessionId, interval]);

    const early = await checkInSelf(member, sessionId);
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('checkin_not_open');
    await setStart('31 minutes');
    expect((await checkInSelf(member, sessionId)).json().error.code).toBe('checkin_not_open');

    await setStart('-61 minutes');
    const late = await checkInSelf(member, sessionId);
    expect(late.statusCode).toBe(409);
    expect(late.json().error.code).toBe('checkin_closed');
    expect((await h.db.pool.query('select count(*)::int as n from checkins where session_id = $1', [sessionId])).rows[0].n).toBe(0);

    await setStart('29 minutes');
    const ok = await checkInSelf(member, sessionId);
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ personId: member.personId, sessionId, locationId: g.locationId, method: 'app' });
    expect(await eventsOf(g.orgId, 'checkin.created')).toEqual([{ checkinId: ok.json().id, personId: member.personId, appointmentId: null, sessionId, method: 'app' }]);

    // In progress counts as open too.
    const running = await addSession(g, HOUR);
    await bookSelf(member, running);
    await h.db.pool.query("update class_sessions set starts_at = now() - interval '59 minutes', ends_at = now() + interval '1 minute' where id = $1", [running]);
    expect((await checkInSelf(member, running)).statusCode).toBe(201);
  });

  it('only lets a member check in to a class they are booked into', async () => {
    const g = await gym();
    const sessionId = await addSession(g, 10 * MINUTE);
    const member = await memberWith(g.orgId, null);
    const other = await memberWith(g.orgId, null);
    await bookSelf(other, sessionId);

    const refused = await checkInSelf(member, sessionId);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('not_booked');

    const booking = (await bookSelf(member, sessionId)).json();
    await cancelSelf(member, booking.id);
    expect((await checkInSelf(member, sessionId)).json().error.code).toBe('not_booked');

    expect((await checkInSelf(member, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    const rival = await gym();
    const rivalMember = await memberWith(rival.orgId, null);
    expect((await checkInSelf(rivalMember, sessionId)).statusCode).toBe(404);
    expect((await checkInSelf({ ...rivalMember, orgId: g.orgId }, sessionId)).statusCode).toBe(404);
    expect((await h.db.pool.query('select count(*)::int as n from checkins where session_id = $1', [sessionId])).rows[0].n).toBe(0);
  });

  it('records an open-gym visit by the same rules as a booking, spending a credit', async () => {
    const g = await gym();
    const frontDesk = await addStaff(h, g, 'Front desk');
    const waiver = await addDocument(g.orgId, 'Liability waiver');
    const pack = await memberWith(g.orgId, 2);
    const unlimited = await memberWith(g.orgId, null);
    const nobody = await addPerson(g.orgId);
    const visit = (personId: string, extra: Record<string, unknown> = {}) => checkInFor(frontDesk, { personId, locationId: g.locationId, ...extra });

    const unsigned = await visit(pack.personId);
    expect(unsigned.statusCode).toBe(403);
    expect(unsigned.json().error).toEqual({ code: 'waiver_required', message: 'These documents must be signed first: Liability waiver' });
    for (const personId of [pack.personId, unlimited.personId, nobody]) await sign(g.orgId, waiver, personId);

    const first = await visit(pack.personId);
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ personId: pack.personId, sessionId: null, locationId: g.locationId, method: 'staff' });
    expect(await creditsOf(pack.subscriptionId)).toBe(1);
    // Another tap a moment later is the same visit; one after an hour is a new one.
    const again = await visit(pack.personId, { method: 'kiosk' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(await creditsOf(pack.subscriptionId)).toBe(1);
    const anHourPasses = () => h.db.pool.query("update checkins set checked_in_at = checked_in_at - interval '61 minutes' where org_id = $1", [g.orgId]);
    await anHourPasses();
    expect((await visit(pack.personId)).statusCode).toBe(201);
    expect(await creditsOf(pack.subscriptionId)).toBe(0);
    await anHourPasses();
    const out = await visit(pack.personId);
    expect(out.statusCode).toBe(403);
    expect(out.json().error.code).toBe('no_credits');

    expect((await visit(unlimited.personId, { method: 'kiosk' })).json().method).toBe('kiosk');
    expect(await creditsOf(unlimited.subscriptionId)).toBeNull();

    expect((await visit(nobody)).json().error.code).toBe('no_membership');
    const overridden = await visit(nobody, { override: true });
    expect(overridden.statusCode).toBe(201);
    expect(await creditsOf(pack.subscriptionId)).toBe(0);

    // A location is required, and it must be this gym's.
    const missing = await checkInFor(frontDesk, { personId: unlimited.personId });
    expect(missing.statusCode).toBe(400);
    const rival = await gym();
    const foreign = await visit(unlimited.personId, { locationId: rival.locationId });
    expect(foreign.statusCode).toBe(400);
    expect(foreign.json().error.message).toBe('Unknown location');
    expect((await visit(unlimited.personId, { method: 'app' })).statusCode).toBe(400);

    const events = await eventsOf(g.orgId, 'checkin.created');
    expect(events).toHaveLength(4);
    expect(events.every((e) => e.sessionId === null)).toBe(true);
  });

  it('lists check-ins newest first, for staff and for the member', async () => {
    const g = await gym();
    const coach = await addStaff(h, g, 'Coach');
    const member = await memberWith(g.orgId, null);
    const other = await memberWith(g.orgId, null);
    const sessionId = await addSession(g, 5 * MINUTE);
    await bookSelf(member, sessionId);

    const visit = (await checkInFor(coach, { personId: member.personId, locationId: g.locationId })).json();
    const classCheckin = (await checkInSelf(member, sessionId)).json();
    await checkInFor(coach, { personId: other.personId, locationId: g.locationId });
    // Make the order unambiguous whatever the clock resolution.
    await h.db.pool.query("update checkins set checked_in_at = checked_in_at - interval '1 hour' where id = $1", [visit.id]);

    const staffView = await h.app.inject({ url: `/v1/orgs/${g.orgId}/people/${member.personId}/checkins`, headers: coach.headers });
    expect(staffView.statusCode).toBe(200);
    expect(staffView.json().map((c: { id: string }) => c.id)).toEqual([classCheckin.id, visit.id]);
    expect(staffView.json()[0]).toMatchObject({ sessionId, method: 'app' });
    expect(staffView.json()[1]).toMatchObject({ sessionId: null, method: 'staff' });

    const mine = await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/checkins`, headers: member.headers });
    expect(mine.statusCode).toBe(200);
    // What staff wrote about a check-in is not for the member.
    const { overrideReason: _, overriddenByUserId: __, ...asMember } = staffView.json()[0];
    expect(mine.json()[0]).toEqual({ ...asMember, timezone: 'UTC' });
    expect(mine.json()).toHaveLength(2);

    const none = await addMemberWithAccount(h, g.orgId);
    expect((await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/checkins`, headers: none.headers })).json()).toEqual([]);
    expect((await h.app.inject({ url: `/v1/orgs/${g.orgId}/people/00000000-0000-4000-8000-000000000000/checkins`, headers: coach.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/orgs/${g.orgId}/people/${member.personId}/checkins`, headers: member.headers })).statusCode).toBe(404);
    const rival = await gym();
    expect((await h.app.inject({ url: `/v1/orgs/${rival.orgId}/people/${member.personId}/checkins`, headers: rival.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/orgs/${g.orgId}/people/${member.personId}/checkins`, headers: rival.headers })).statusCode).toBe(404);
  });

  it('gives no credit back to a member who is already checked in', async () => {
    const g = await gym();
    const member = await addMemberWithAccount(h, g.orgId);
    const at = `/v1/orgs/${g.orgId}`;
    const post = async (who: { headers: Record<string, string> }, url: string, payload: object) => {
      const res = await h.app.inject({ method: 'POST', url, headers: who.headers, payload });
      expect(res.statusCode, res.body).toBe(201);
      return res.json();
    };
    const plan = await post(g, `${at}/plans`, { name: 'One class', kind: 'pack', priceAmount: 0, classCredits: 1 });
    await post(g, `${at}/people/${member.personId}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } });
    const session = await post(g, `${at}/class-sessions`, { locationId: g.locationId, name: 'WOD', startsAt: new Date(Date.now() + 600_000).toISOString(), durationMinutes: 60, capacity: 1 });
    const booking = await post(member, `/v1/my/orgs/${g.orgId}/reservations`, { sessionId: session.id });
    await post(member, `/v1/my/orgs/${g.orgId}/checkins`, { sessionId: session.id });
    const left = async () => (await h.db.pool.query('select credits_remaining from subscriptions where person_id = $1', [member.personId])).rows[0].credits_remaining;

    const res = await h.app.inject({ method: 'DELETE', url: `/v1/my/orgs/${g.orgId}/reservations/${booking.id}`, headers: member.headers });
    expect([res.statusCode, res.json().error.code]).toEqual([409, 'checked_in']);
    expect(await left()).toBe(0);
    // Staff can still put a mistake right.
    expect((await h.app.inject({ method: 'DELETE', url: `${at}/reservations/${booking.id}`, headers: g.headers })).statusCode).toBeLessThan(300);
    expect(await left()).toBe(1);
  });

  it('returns at most 100 check-ins', async () => {
    const g = await gym();
    const member = await addMemberWithAccount(h, g.orgId);
    await h.db.pool.query(
      `insert into checkins (org_id, person_id, location_id, method, checked_in_at)
       select $1, $2, $3, 'staff', now() - (n || ' minutes')::interval from generate_series(1, 105) n`,
      [g.orgId, member.personId, g.locationId],
    );
    const res = await h.app.inject({ url: `/v1/my/orgs/${g.orgId}/checkins`, headers: member.headers });
    const times = res.json().map((c: { checkedInAt: string }) => Date.parse(c.checkedInAt));
    expect(times).toHaveLength(100);
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});
