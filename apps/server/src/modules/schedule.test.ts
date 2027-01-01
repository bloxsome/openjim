import { describe, expect, it } from 'vitest';
import { addDays, localDate, localTime, weekdayOf } from '../lib/time.js';
import { addMemberWithAccount, addStaff, registerOwner, harnessForFile, addLocation, addMemberWithCredits, creditsOf, eventsOf, transactionsAt, type Actor } from '../test/harness.js';
import { releaseCredits } from './eligibility.js';
import { GENERATION_HORIZON_DAYS } from './schedule.service.js';

const h = harnessForFile();

const DAY = 86_400_000;
const HOUR = 3_600_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

// Local helpers ---------------------------------------------------------------

function createSeries(actor: Actor, payload: Record<string, unknown>) {
  return h.app.inject({ method: 'POST', url: `/v1/orgs/${actor.orgId}/class-series`, headers: actor.headers, payload });
}

function patchSeries(actor: Actor, seriesId: string, payload: Record<string, unknown>) {
  return h.app.inject({ method: 'PATCH', url: `/v1/orgs/${actor.orgId}/class-series/${seriesId}`, headers: actor.headers, payload });
}

async function createSession(owner: Actor, locationId: string, startsAt: Date, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/v1/orgs/${owner.orgId}/class-sessions`,
    headers: owner.headers,
    payload: { locationId, name: 'Open Mat', startsAt: startsAt.toISOString(), durationMinutes: 60, capacity: 10, ...extra },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id;
}

interface SessionRow {
  id: string;
  name: string;
  capacity: number;
  status: string;
  starts_at: Date;
  ends_at: Date;
}

async function sessionsOfSeries(seriesId: string): Promise<SessionRow[]> {
  const res = await h.db.pool.query('select * from class_sessions where series_id = $1 order by starts_at', [seriesId]);
  return res.rows;
}

function bookSelf(member: Actor, sessionId: string) {
  return h.app.inject({ method: 'POST', url: `/v1/my/orgs/${member.orgId}/reservations`, headers: member.headers, payload: { sessionId } });
}

const seriesBody = (locationId: string, extra: Record<string, unknown> = {}) => ({
  locationId,
  name: 'Morning WOD',
  weekdays: EVERY_DAY,
  startTime: '06:00',
  durationMinutes: 60,
  capacity: 12,
  startsOn: localDate(new Date(), 'UTC'),
  ...extra,
});

// Series ----------------------------------------------------------------------

describe('class series', () => {
  it('creates a series and its sessions for the next four weeks', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'Asia/Tokyo');
    const today = localDate(new Date(), 'Asia/Tokyo');

    const res = await createSeries(owner, seriesBody(locationId, { startsOn: today, weekdays: [1, 3, 3, 5], description: 'Bring water' }));
    expect(res.statusCode).toBe(201);
    const series = res.json();
    expect(series).toMatchObject({
      orgId: owner.orgId,
      locationId,
      name: 'Morning WOD',
      description: 'Bring water',
      coachUserId: null,
      weekdays: [1, 3, 5],
      startTime: '06:00',
      durationMinutes: 60,
      capacity: 12,
      startsOn: today,
      endsOn: null,
      active: true,
    });

    const sessions = await sessionsOfSeries(series.id);
    // Mon, Wed and Fri over 29 consecutive days is 12 or 13 sessions.
    expect(sessions.length).toBeGreaterThanOrEqual(12);
    expect(sessions.length).toBeLessThanOrEqual(13);
    for (const s of sessions) {
      expect(localTime(s.starts_at, 'Asia/Tokyo')).toBe('06:00');
      expect([1, 3, 5]).toContain(new Date(`${localDate(s.starts_at, 'Asia/Tokyo')}T00:00:00Z`).getUTCDay());
      expect(s.ends_at.getTime() - s.starts_at.getTime()).toBe(HOUR);
      expect(s).toMatchObject({ name: 'Morning WOD', capacity: 12, status: 'scheduled' });
      expect(localDate(s.starts_at, 'Asia/Tokyo') <= addDays(today, GENERATION_HORIZON_DAYS)).toBe(true);
    }

    const list = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-series`, headers: owner.headers });
    expect(list.json().map((s: { id: string }) => s.id)).toEqual([series.id]);

    expect(await eventsOf(h, owner.orgId, 'class_series.created')).toEqual([{ seriesId: series.id, name: 'Morning WOD' }]);
    const created = await eventsOf(h, owner.orgId, 'class_session.created');
    expect(created.map((e) => e.sessionId).sort()).toEqual(sessions.map((s) => s.id).sort());
  });

  it('stops at the end date and never creates sessions for days already past', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'UTC');
    const today = localDate(new Date(), 'UTC');
    const res = await createSeries(owner, seriesBody(locationId, { startsOn: addDays(today, -400), endsOn: addDays(today, 3), startTime: '23:59' }));
    expect(res.statusCode).toBe(201);
    const sessions = await sessionsOfSeries(res.json().id);
    expect(sessions.map((s) => localDate(s.starts_at, 'UTC'))).toEqual([today, addDays(today, 1), addDays(today, 2), addDays(today, 3)]);
  });

  it('only lets people with schedule.manage create or change a series', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'UTC');
    const frontDesk = await addStaff(h, owner, 'Front desk');
    const coach = await addStaff(h, owner, 'Coach');
    const admin = await addStaff(h, owner, 'Admin');

    expect((await createSeries(frontDesk, seriesBody(locationId))).statusCode).toBe(403);
    expect((await createSeries(coach, seriesBody(locationId))).statusCode).toBe(403);
    const created = await createSeries(admin, seriesBody(locationId));
    expect(created.statusCode).toBe(201);

    expect((await patchSeries(frontDesk, created.json().id, { name: 'Nope' })).statusCode).toBe(403);
    // Any staff member may read the schedule.
    const list = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-series`, headers: frontDesk.headers });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toHaveLength(1);
    // A member of the gym is not staff.
    const member = await addMemberWithAccount(h, owner.orgId);
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-series`, headers: member.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-series` })).statusCode).toBe(401);
  });

  it('rejects a location or coach from outside the organization, and bad input', async () => {
    const owner = await registerOwner(h);
    const other = await registerOwner(h, 'Rival Gym');
    const locationId = await addLocation(h, owner, 'UTC');
    const foreignLocation = await addLocation(h, other, 'UTC');
    const member = await addMemberWithAccount(h, owner.orgId);
    const coach = await addStaff(h, owner, 'Coach');

    const foreign = await createSeries(owner, seriesBody(foreignLocation));
    expect(foreign.statusCode).toBe(400);
    expect(foreign.json().error.message).toBe('Unknown location');
    // Another gym's owner, and this gym's own member, are not staff here.
    expect((await createSeries(owner, seriesBody(locationId, { coachUserId: other.userId }))).statusCode).toBe(400);
    expect((await createSeries(owner, seriesBody(locationId, { coachUserId: member.userId }))).statusCode).toBe(400);
    expect((await createSeries(owner, seriesBody(locationId, { startsOn: '2030-05-10', endsOn: '2030-05-09' }))).statusCode).toBe(400);
    expect((await createSeries(owner, seriesBody(locationId, { startTime: '6am' }))).statusCode).toBe(400);
    expect((await createSeries(owner, seriesBody(locationId, { weekdays: [] }))).statusCode).toBe(400);
    expect((await createSeries(owner, seriesBody(locationId, { weekdays: [7] }))).statusCode).toBe(400);

    const ok = await createSeries(owner, seriesBody(locationId, { coachUserId: coach.userId }));
    expect(ok.statusCode).toBe(201);
    expect(ok.json().coachUserId).toBe(coach.userId);
    expect((await patchSeries(owner, ok.json().id, { coachUserId: member.userId })).statusCode).toBe(400);
    expect((await patchSeries(other, ok.json().id, { name: 'Hijack' })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'PATCH', url: `/v1/orgs/${other.orgId}/class-series/${ok.json().id}`, headers: other.headers, payload: { name: 'Hijack' } })).statusCode).toBe(404);
  });
});

// Generation ------------------------------------------------------------------

describe('schedule.generate job', () => {
  it('keeps the local start time when the clocks change', async () => {
    const owner = await registerOwner(h);
    const newYork = await addLocation(h, owner, 'America/New_York');
    const sydney = await addLocation(h, owner, 'Australia/Sydney');
    // Both start after the creation-time horizon, so the job below does the generating.
    const ny = (await createSeries(owner, seriesBody(newYork, { startsOn: '2031-03-01' }))).json();
    const syd = (await createSeries(owner, seriesBody(sydney, { startsOn: '2031-03-01', startTime: '18:30' }))).json();

    // In 2031 New York goes forward on 9 March; Sydney goes back on 6 April.
    await h.runJob('schedule.generate', new Date('2031-03-05T12:00:00Z'));
    await h.runJob('schedule.generate', new Date('2031-03-20T12:00:00Z'));

    const nySessions = await sessionsOfSeries(ny.id);
    const byDate = new Map(nySessions.map((s) => [localDate(s.starts_at, 'America/New_York'), s.starts_at.toISOString()]));
    expect(byDate.get('2031-03-08')).toBe('2031-03-08T11:00:00.000Z');
    expect(byDate.get('2031-03-09')).toBe('2031-03-09T10:00:00.000Z');
    expect(byDate.get('2031-03-10')).toBe('2031-03-10T10:00:00.000Z');
    expect(nySessions.every((s) => localTime(s.starts_at, 'America/New_York') === '06:00')).toBe(true);
    // One session per local day, none missing or doubled around the change.
    expect([...byDate.keys()]).toEqual(nySessions.map((_, i) => addDays('2031-03-05', i)));
    expect(byDate.size).toBe(nySessions.length);

    const sydSessions = await sessionsOfSeries(syd.id);
    const sydByDate = new Map(sydSessions.map((s) => [localDate(s.starts_at, 'Australia/Sydney'), s.starts_at.toISOString()]));
    expect(sydByDate.get('2031-04-05')).toBe('2031-04-05T07:30:00.000Z');
    expect(sydByDate.get('2031-04-06')).toBe('2031-04-06T08:30:00.000Z');
    expect(sydSessions.every((s) => localTime(s.starts_at, 'Australia/Sydney') === '18:30')).toBe(true);
    expect(sydByDate.size).toBe(sydSessions.length);
  });

  it('is idempotent and extends the horizon as time passes', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'UTC');
    const now = new Date();
    const today = localDate(now, 'UTC');
    const series = (await createSeries(owner, seriesBody(locationId, { startsOn: today }))).json();

    const initial = await sessionsOfSeries(series.id);
    expect(initial).toHaveLength(GENERATION_HORIZON_DAYS + 1);

    await h.runJob('schedule.generate', now);
    await h.runJob('schedule.generate', now);
    expect(await sessionsOfSeries(series.id)).toHaveLength(GENERATION_HORIZON_DAYS + 1);

    const nextWeek = new Date(now.getTime() + 7 * DAY);
    await Promise.all([h.runJob('schedule.generate', nextWeek), h.runJob('schedule.generate', nextWeek)]);
    await h.runJob('schedule.generate', nextWeek);
    const extended = await sessionsOfSeries(series.id);
    expect(extended).toHaveLength(GENERATION_HORIZON_DAYS + 8);
    expect(extended.map((s) => localDate(s.starts_at, 'UTC'))).toEqual(extended.map((_, i) => addDays(today, i)));
    // The first batch was left alone.
    expect(extended.slice(0, initial.length).map((s) => s.id)).toEqual(initial.map((s) => s.id));

    // An earlier clock than the last run creates nothing.
    await h.runJob('schedule.generate', now);
    expect(await sessionsOfSeries(series.id)).toHaveLength(GENERATION_HORIZON_DAYS + 8);

    const { rows } = await h.db.pool.query('select generated_through::text from class_series where id = $1', [series.id]);
    expect(rows[0].generated_through).toBe(addDays(today, 7 + GENERATION_HORIZON_DAYS));
    expect(await eventsOf(h, owner.orgId, 'class_session.created')).toHaveLength(GENERATION_HORIZON_DAYS + 8);
  });

  it('leaves a series alone on days that bring no class of it, and misses none after them', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'UTC');
    const now = new Date();
    const today = localDate(now, 'UTC');
    const series = (await createSeries(owner, seriesBody(locationId, { startsOn: today, weekdays: [weekdayOf(today)] }))).json();
    const made = (await sessionsOfSeries(series.id)).length;
    const counts: number[] = [];
    for (let day = 1; day <= 14; day++) counts.push(await transactionsAt(h, owner.orgId, () => h.runJob('schedule.generate', new Date(now.getTime() + day * DAY))));
    expect(counts).toEqual([0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
    const dates = (await sessionsOfSeries(series.id)).map((s) => localDate(s.starts_at, 'UTC'));
    expect(dates).toEqual(Array.from({ length: made + 2 }, (_, i) => addDays(today, 7 * i)));
  });

  it('skips inactive series and respects the end date', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'UTC');
    const now = new Date();
    const today = localDate(now, 'UTC');
    const ending = (await createSeries(owner, seriesBody(locationId, { startsOn: today, endsOn: addDays(today, 30) }))).json();
    const paused = (await createSeries(owner, seriesBody(locationId, { startsOn: today, name: 'Paused' }))).json();
    expect((await patchSeries(owner, paused.id, { active: false })).statusCode).toBe(200);

    await h.runJob('schedule.generate', new Date(now.getTime() + 10 * DAY));
    const sessions = await sessionsOfSeries(ending.id);
    expect(sessions).toHaveLength(31);
    expect(localDate(sessions.at(-1)!.starts_at, 'UTC')).toBe(addDays(today, 30));
    expect(await sessionsOfSeries(paused.id)).toHaveLength(GENERATION_HORIZON_DAYS + 1);
  });
});

// Editing a series --------------------------------------------------------------

describe('schedule.generate job across gyms', () => {
  it('goes on with the other gyms when one gym’s classes cannot be generated', async () => {
    const [broken, fine] = [await registerOwner(h), await registerOwner(h)];
    const seriesOf = async (owner: Actor) => (await createSeries(owner, seriesBody(await addLocation(h, owner, 'UTC')))).json().id as string;
    const [brokenSeries, fineSeries] = [await seriesOf(broken), await seriesOf(fine)];
    const before = (await sessionsOfSeries(fineSeries)).length;
    const withOrg = h.db.withOrg;
    h.db.withOrg = (orgId, fn) => (orgId === broken.orgId ? Promise.reject(new Error('lock timeout')) : withOrg(orgId, fn));
    const nextWeek = new Date(Date.now() + 7 * DAY);
    try {
      await h.runJob('schedule.generate', nextWeek);
    } finally {
      h.db.withOrg = withOrg;
    }
    expect(await sessionsOfSeries(fineSeries)).toHaveLength(before + 7);
    expect(await sessionsOfSeries(brokenSeries)).toHaveLength(before);
    expect(h.errors).toContainEqual({ obj: expect.objectContaining({ seriesId: brokenSeries }), msg: 'could not generate sessions for a class series' });

    await h.db.pool.query("update locations set timezone = 'Nowhere/Land' where org_id = $1", [broken.orgId]);
    await h.runJob('schedule.generate', new Date(nextWeek.getTime() + DAY));
    expect(await sessionsOfSeries(fineSeries)).toHaveLength(before + 8);
  });
});

describe('changing a series', () => {
  it('applies name, capacity and coach to sessions that have not started, and fills new spots from the waitlist', async () => {
    const owner = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    const locationId = await addLocation(h, owner, 'UTC');
    const today = localDate(new Date(), 'UTC');
    // 00:00 today has already started; everything from tomorrow has not.
    const series = (await createSeries(owner, seriesBody(locationId, { startsOn: today, startTime: '00:00', capacity: 1 }))).json();
    const [started, next] = await sessionsOfSeries(series.id);

    const first = await addMemberWithCredits(h, owner.orgId, 5);
    const second = await addMemberWithCredits(h, owner.orgId, 5);
    expect((await bookSelf(first, next!.id)).json().status).toBe('booked');
    expect((await bookSelf(second, next!.id)).json().status).toBe('waitlisted');
    expect(await creditsOf(h, second.subscriptionId)).toBe(5);

    const res = await patchSeries(owner, series.id, { name: 'Sunrise WOD', capacity: 2, coachUserId: coach.userId });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'Sunrise WOD', capacity: 2, coachUserId: coach.userId });

    const after = await h.db.pool.query('select id, name, capacity, coach_user_id from class_sessions where series_id = $1 order by starts_at', [series.id]);
    expect(after.rows[0]).toEqual({ id: started!.id, name: 'Morning WOD', capacity: 1, coach_user_id: null });
    for (const row of after.rows.slice(1)) expect(row).toMatchObject({ name: 'Sunrise WOD', capacity: 2, coach_user_id: coach.userId });

    const roster = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-sessions/${next!.id}/roster`, headers: owner.headers });
    expect(roster.json().map((r: { status: string }) => r.status)).toEqual(['booked', 'booked']);
    expect(await creditsOf(h, second.subscriptionId)).toBe(4);
    expect(await eventsOf(h, owner.orgId, 'reservation.promoted')).toHaveLength(1);

    // Clearing the coach reaches the sessions too.
    expect((await patchSeries(owner, series.id, { coachUserId: null })).json().coachUserId).toBeNull();
    const cleared = await h.db.pool.query('select coach_user_id from class_sessions where id = $1', [next!.id]);
    expect(cleared.rows[0].coach_user_id).toBeNull();
  });

  it('cancels sessions past a new end date, with their reservations and credits', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'America/New_York');
    const today = localDate(new Date(), 'America/New_York');
    const series = (await createSeries(owner, seriesBody(locationId, { startsOn: today, startTime: '23:30' }))).json();
    const sessions = await sessionsOfSeries(series.id);
    const dateOf = (s: SessionRow) => localDate(s.starts_at, 'America/New_York');
    const kept = sessions.find((s) => dateOf(s) === addDays(today, 5))!;
    const dropped = sessions.find((s) => dateOf(s) === addDays(today, 6))!;

    const member = await addMemberWithCredits(h, owner.orgId, 3);
    const keptBooking = (await bookSelf(member, kept.id)).json();
    const droppedBooking = (await bookSelf(member, dropped.id)).json();
    expect(await creditsOf(h, member.subscriptionId)).toBe(1);

    const res = await patchSeries(owner, series.id, { endsOn: addDays(today, 5) });
    expect(res.statusCode).toBe(200);
    expect(res.json().endsOn).toBe(addDays(today, 5));

    for (const s of await sessionsOfSeries(series.id)) {
      expect(s.status).toBe(dateOf(s) <= addDays(today, 5) ? 'scheduled' : 'canceled');
    }
    expect(await creditsOf(h, member.subscriptionId)).toBe(2);
    const statuses = await h.db.pool.query('select id, status, credit_held from reservations where person_id = $1', [member.personId]);
    expect(statuses.rows.find((r) => r.id === keptBooking.id)).toMatchObject({ status: 'booked', credit_held: true });
    expect(statuses.rows.find((r) => r.id === droppedBooking.id)).toMatchObject({ status: 'canceled', credit_held: false });
    expect(await eventsOf(h, owner.orgId, 'reservation.canceled')).toEqual([
      { reservationId: droppedBooking.id, sessionId: dropped.id, personId: member.personId },
    ]);
    expect(await eventsOf(h, owner.orgId, 'class_session.canceled')).toHaveLength(sessions.length - 6);

    expect((await patchSeries(owner, series.id, { endsOn: addDays(today, -1) })).statusCode).toBe(400);
  });

  it('cancels every upcoming session when deactivated and stops generating', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'UTC');
    const today = localDate(new Date(), 'UTC');
    const series = (await createSeries(owner, seriesBody(locationId, { startsOn: today, startTime: '00:00' }))).json();
    const [started, next] = await sessionsOfSeries(series.id);
    const member = await addMemberWithCredits(h, owner.orgId, 2);
    expect((await bookSelf(member, next!.id)).statusCode).toBe(201);

    const res = await patchSeries(owner, series.id, { active: false });
    expect(res.json().active).toBe(false);
    const after = await sessionsOfSeries(series.id);
    expect(after.find((s) => s.id === started!.id)!.status).toBe('scheduled');
    expect(after.filter((s) => s.id !== started!.id).every((s) => s.status === 'canceled')).toBe(true);
    expect(await creditsOf(h, member.subscriptionId)).toBe(2);

    await h.runJob('schedule.generate', new Date(Date.now() + 5 * DAY));
    expect(await sessionsOfSeries(series.id)).toHaveLength(after.length);
  });

  it('generates the newly covered days when the end date moves out', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'UTC');
    const today = localDate(new Date(), 'UTC');
    const series = (await createSeries(owner, seriesBody(locationId, { startsOn: today, endsOn: addDays(today, 2) }))).json();
    expect(await sessionsOfSeries(series.id)).toHaveLength(3);
    expect((await patchSeries(owner, series.id, { endsOn: addDays(today, 6) })).statusCode).toBe(200);
    expect(await sessionsOfSeries(series.id)).toHaveLength(7);
    expect((await patchSeries(owner, series.id, { endsOn: null })).json().endsOn).toBeNull();
    expect(await sessionsOfSeries(series.id)).toHaveLength(GENERATION_HORIZON_DAYS + 1);
  });
});

// Sessions --------------------------------------------------------------------

describe('class sessions', () => {
  it('creates a one-off session and lists the schedule in order with counts', async () => {
    const owner = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    const main = await addLocation(h, owner, 'UTC');
    const annex = await addLocation(h, owner, 'UTC');
    const base = Date.now() + 3 * DAY;
    const later = await createSession(owner, main, new Date(base + 2 * HOUR), { name: 'Later', capacity: 1, coachUserId: coach.userId });
    const earlier = await createSession(owner, annex, new Date(base + HOUR), { name: 'Earlier' });
    await createSession(owner, main, new Date(base + 30 * DAY), { name: 'Out of range' });

    const a = await addMemberWithCredits(h, owner.orgId, null);
    const b = await addMemberWithCredits(h, owner.orgId, null);
    await bookSelf(a, later);
    await bookSelf(b, later);
    await bookSelf(a, earlier);

    const range = `from=${encodeURIComponent(new Date(base).toISOString())}&to=${encodeURIComponent(new Date(base + DAY).toISOString())}`;
    const list = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-sessions?${range}`, headers: coach.headers });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject([
      { id: earlier, name: 'Earlier', locationId: annex, seriesId: null, bookedCount: 1, waitlistCount: 0, status: 'scheduled', coachUserId: null },
      { id: later, name: 'Later', locationId: main, capacity: 1, bookedCount: 1, waitlistCount: 1, coachUserId: coach.userId },
    ]);
    expect(list.json()[0].startsAt).toBe(new Date(base + HOUR).toISOString());
    expect(list.json()[0].endsAt).toBe(new Date(base + 2 * HOUR).toISOString());

    const filtered = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-sessions?${range}&locationId=${main}`, headers: owner.headers });
    expect(filtered.json().map((s: { id: string }) => s.id)).toEqual([later]);

    const one = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-sessions/${later}`, headers: coach.headers });
    expect(one.json()).toMatchObject({ id: later, bookedCount: 1, waitlistCount: 1 });

    // An offset other than Z is accepted and means the same instant.
    const offsetFrom = new Date(base).toISOString().replace('Z', '+00:00');
    const withOffset = await h.app.inject({
      url: `/v1/orgs/${owner.orgId}/class-sessions?from=${encodeURIComponent(offsetFrom)}&to=${encodeURIComponent(new Date(base + DAY).toISOString())}`,
      headers: owner.headers,
    });
    expect(withOffset.json()).toHaveLength(2);

    expect(await eventsOf(h, owner.orgId, 'class_session.created')).toHaveLength(3);
  });

  it('validates the range and who may create sessions', async () => {
    const owner = await registerOwner(h);
    const other = await registerOwner(h, 'Rival Gym');
    const frontDesk = await addStaff(h, owner, 'Front desk');
    const locationId = await addLocation(h, owner, 'UTC');
    const url = `/v1/orgs/${owner.orgId}/class-sessions`;
    const q = (from: string, to: string) => `${url}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

    expect((await h.app.inject({ url, headers: owner.headers })).statusCode).toBe(400);
    expect((await h.app.inject({ url: q('2030-01-01T00:00:00Z', '2030-03-04T00:00:00Z'), headers: owner.headers })).statusCode).toBe(200);
    const tooWide = await h.app.inject({ url: q('2030-01-01T00:00:00Z', '2030-03-04T00:00:01Z'), headers: owner.headers });
    expect(tooWide.statusCode).toBe(400);
    expect(tooWide.json().error.message).toContain('62 days');
    expect((await h.app.inject({ url: q('2030-01-02T00:00:00Z', '2030-01-01T00:00:00Z'), headers: owner.headers })).statusCode).toBe(400);
    expect((await h.app.inject({ url: q('2030-01-01', '2030-01-02'), headers: owner.headers })).statusCode).toBe(400);

    const payload = { locationId, name: 'Workshop', startsAt: new Date(Date.now() + DAY).toISOString(), durationMinutes: 90, capacity: 8 };
    expect((await h.app.inject({ method: 'POST', url, headers: frontDesk.headers, payload })).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'POST', url, headers: owner.headers, payload: { ...payload, coachUserId: other.userId } })).statusCode).toBe(400);
    const foreignLocation = await addLocation(h, other, 'UTC');
    expect((await h.app.inject({ method: 'POST', url, headers: owner.headers, payload: { ...payload, locationId: foreignLocation } })).statusCode).toBe(400);
    expect((await h.app.inject({ method: 'POST', url, headers: owner.headers, payload: { ...payload, capacity: 0 } })).statusCode).toBe(400);
  });

  it("hides one gym's sessions from another", async () => {
    const a = await registerOwner(h, 'Gym A');
    const b = await registerOwner(h, 'Gym B');
    const locationA = await addLocation(h, a, 'UTC');
    const sessionId = await createSession(a, locationA, new Date(Date.now() + DAY));
    const range = `from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 2 * DAY).toISOString())}`;

    // B is not staff of A, and A's session does not exist inside B.
    expect((await h.app.inject({ url: `/v1/orgs/${a.orgId}/class-sessions/${sessionId}`, headers: b.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/orgs/${b.orgId}/class-sessions/${sessionId}`, headers: b.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/orgs/${b.orgId}/class-sessions/${sessionId}/roster`, headers: b.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'POST', url: `/v1/orgs/${b.orgId}/class-sessions/${sessionId}/cancel`, headers: b.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/orgs/${b.orgId}/class-sessions?${range}`, headers: b.headers })).json()).toEqual([]);
    expect((await h.app.inject({ url: `/v1/orgs/${a.orgId}/class-sessions?${range}`, headers: b.headers })).statusCode).toBe(404);

    // A member of B cannot book A's session through B.
    const memberOfB = await addMemberWithCredits(h, b.orgId, null);
    expect((await bookSelf(memberOfB, sessionId)).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/my/orgs/${a.orgId}/class-sessions?${range}`, headers: memberOfB.headers })).statusCode).toBe(404);
    const after = await h.db.pool.query("select status from class_sessions where id = $1", [sessionId]);
    expect(after.rows[0].status).toBe('scheduled');
  });

  it('cancels a session: reservations canceled, credits returned, events written', async () => {
    const owner = await registerOwner(h);
    const frontDesk = await addStaff(h, owner, 'Front desk');
    const locationId = await addLocation(h, owner, 'UTC');
    const startsAt = new Date(Date.now() + DAY);
    const sessionId = await createSession(owner, locationId, startsAt, { capacity: 3 });

    const pack = await addMemberWithCredits(h, owner.orgId, 4);
    const lastCredit = await addMemberWithCredits(h, owner.orgId, 1);
    const unlimited = await addMemberWithCredits(h, owner.orgId, null);
    const waiting = await addMemberWithCredits(h, owner.orgId, 1);
    const bookings = [];
    for (const m of [pack, lastCredit, unlimited, waiting]) bookings.push((await bookSelf(m, sessionId)).json());
    expect(bookings.map((b) => b.status)).toEqual(['booked', 'booked', 'booked', 'waitlisted']);
    expect(await creditsOf(h, pack.subscriptionId)).toBe(3);
    expect(await creditsOf(h, lastCredit.subscriptionId)).toBe(0);

    const cancelUrl = `/v1/orgs/${owner.orgId}/class-sessions/${sessionId}/cancel`;
    expect((await h.app.inject({ method: 'POST', url: cancelUrl, headers: frontDesk.headers })).statusCode).toBe(403);
    const res = await h.app.inject({ method: 'POST', url: cancelUrl, headers: owner.headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: sessionId, status: 'canceled', bookedCount: 0, waitlistCount: 0 });

    expect(await creditsOf(h, pack.subscriptionId)).toBe(4);
    expect(await creditsOf(h, lastCredit.subscriptionId)).toBe(1);
    expect(await creditsOf(h, unlimited.subscriptionId)).toBeNull();
    expect(await creditsOf(h, waiting.subscriptionId)).toBe(1);
    const rows = await h.db.pool.query('select status, credit_held, canceled_at from reservations where session_id = $1', [sessionId]);
    expect(rows.rows).toHaveLength(4);
    for (const r of rows.rows) {
      expect(r).toMatchObject({ status: 'canceled', credit_held: false });
      expect(r.canceled_at).toBeInstanceOf(Date);
    }
    expect(await eventsOf(h, owner.orgId, 'class_session.canceled')).toEqual([{ sessionId, name: 'Open Mat', startsAt: startsAt.toISOString() }]);
    // One transaction, so the events share a timestamp and have no order among themselves.
    expect((await eventsOf(h, owner.orgId, 'reservation.canceled')).map((e) => e.reservationId).sort()).toEqual(bookings.map((b) => b.id).sort());

    // Again: nothing more happens.
    expect((await h.app.inject({ method: 'POST', url: cancelUrl, headers: owner.headers })).statusCode).toBe(200);
    expect(await creditsOf(h, pack.subscriptionId)).toBe(4);
    expect(await eventsOf(h, owner.orgId, 'class_session.canceled')).toHaveLength(1);
    expect(await eventsOf(h, owner.orgId, 'reservation.canceled')).toHaveLength(4);
    expect((await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-sessions/${sessionId}/roster`, headers: owner.headers })).json()).toEqual([]);
  });

  it('gives a membership back one credit for each booking it paid for', async () => {
    const owner = await registerOwner(h);
    const [two, one, unlimited] = [await addMemberWithCredits(h, owner.orgId, 0), await addMemberWithCredits(h, owner.orgId, 5), await addMemberWithCredits(h, owner.orgId, null)];
    await h.db.withOrg(owner.orgId, (tx) => releaseCredits(tx, [two, one, unlimited, two].map((m) => m.subscriptionId)));
    expect(await Promise.all([two, one, unlimited].map((m) => creditsOf(h, m.subscriptionId)))).toEqual([2, 6, null]);
  });

  it('shows the roster: booked in booking order, then the waitlist, with check-in flags', async () => {
    const owner = await registerOwner(h);
    const coach = await addStaff(h, owner, 'Coach');
    const locationId = await addLocation(h, owner, 'UTC');
    const sessionId = await createSession(owner, locationId, new Date(Date.now() + HOUR), { capacity: 2 });
    const members = [];
    for (let i = 0; i < 4; i++) members.push(await addMemberWithCredits(h, owner.orgId, null));
    for (const m of members) expect((await bookSelf(m, sessionId)).statusCode).toBe(201);
    const checkin = await h.app.inject({
      method: 'POST',
      url: `/v1/orgs/${owner.orgId}/checkins`,
      headers: coach.headers,
      payload: { personId: members[1]!.personId, sessionId },
    });
    expect(checkin.statusCode).toBe(201);

    const roster = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-sessions/${sessionId}/roster`, headers: coach.headers });
    expect(roster.statusCode).toBe(200);
    expect(roster.json()).toMatchObject([
      { personId: members[0]!.personId, status: 'booked', waitlistPosition: null, checkedIn: false, person: { id: members[0]!.personId, firstName: 'Mia', lastName: 'Member' } },
      { personId: members[1]!.personId, status: 'booked', waitlistPosition: null, checkedIn: true },
      { personId: members[2]!.personId, status: 'waitlisted', waitlistPosition: 1, checkedIn: false },
      { personId: members[3]!.personId, status: 'waitlisted', waitlistPosition: 2, checkedIn: false },
    ]);
  });

  it('shows a member one class of their own gym, canceled or not', async () => {
    const [owner, other] = [await registerOwner(h), await registerOwner(h)];
    const id = await createSession(owner, await addLocation(h, owner, 'UTC'), new Date(Date.now() + HOUR));
    const [member, stranger] = [await addMemberWithAccount(h, owner.orgId), await addMemberWithAccount(h, other.orgId)];
    const view = (who: Actor) => h.app.inject({ url: `/v1/my/orgs/${who.orgId}/class-sessions/${id}`, headers: who.headers });
    expect((await view(member)).json()).toMatchObject({ id, name: 'Open Mat', status: 'scheduled' });
    expect((await view(stranger)).statusCode).toBe(404);
    await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/class-sessions/${id}/cancel`, headers: owner.headers });
    expect((await view(member)).json()).toMatchObject({ status: 'canceled' });
  });

  it('says in which zone each class is, wherever its location, and which zone the gym’s own dates are in', async () => {
    const owner = await registerOwner(h);
    const zones = async (headers: Record<string, string>) => {
      const { memberships, memberOf } = (await h.app.inject({ url: '/v1/me', headers })).json();
      return [...memberships, ...memberOf].map((m: { timezone: string }) => m.timezone);
    };
    expect(await zones(owner.headers)).toEqual(['UTC']);
    const places = [await addLocation(h, owner, 'America/New_York'), await addLocation(h, owner, 'Asia/Tokyo')];
    const member = await addMemberWithAccount(h, owner.orgId);
    // The first location's, not that of the latest.
    expect([await zones(owner.headers), await zones(member.headers)]).toEqual([['America/New_York'], ['America/New_York']]);

    const ids = [await createSession(owner, places[0]!, new Date(Date.now() + HOUR)), await createSession(owner, places[1]!, new Date(Date.now() + 2 * HOUR))];
    const range = `from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(new Date(Date.now() + DAY).toISOString())}`;
    for (const { path, headers } of [
      { path: `/v1/my/orgs/${owner.orgId}/class-sessions?${range}`, headers: member.headers },
      { path: `/v1/orgs/${owner.orgId}/class-sessions?${range}`, headers: owner.headers },
    ]) {
      const listed: Array<{ id: string; timezone: string }> = (await h.app.inject({ url: path, headers })).json();
      expect(listed.map((s) => [s.id, s.timezone])).toEqual([[ids[0], 'America/New_York'], [ids[1], 'Asia/Tokyo']]);
    }

    // An open gym visit at the second location.
    await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/checkins`, headers: owner.headers, payload: { personId: member.personId, locationId: places[1], override: true, reason: 'Trying us out' } });
    const checkins = await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/checkins`, headers: member.headers });
    expect(checkins.json()).toMatchObject([{ locationId: places[1], timezone: 'Asia/Tokyo' }]);
  });

  it('shows members the schedule without canceled sessions', async () => {
    const owner = await registerOwner(h);
    const locationId = await addLocation(h, owner, 'UTC');
    const open = await createSession(owner, locationId, new Date(Date.now() + HOUR));
    const canceled = await createSession(owner, locationId, new Date(Date.now() + 2 * HOUR));
    await h.app.inject({ method: 'POST', url: `/v1/orgs/${owner.orgId}/class-sessions/${canceled}/cancel`, headers: owner.headers });
    const member = await addMemberWithAccount(h, owner.orgId);
    const range = `from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(new Date(Date.now() + DAY).toISOString())}`;

    const mine = await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/class-sessions?${range}`, headers: member.headers });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().map((s: { id: string }) => s.id)).toEqual([open]);
    const staff = await h.app.inject({ url: `/v1/orgs/${owner.orgId}/class-sessions?${range}`, headers: owner.headers });
    expect(staff.json().map((s: { id: string }) => s.id)).toEqual([open, canceled]);
    // Staff without a member profile have no member view.
    expect((await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/class-sessions?${range}`, headers: owner.headers })).statusCode).toBe(404);
    expect((await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/class-sessions`, headers: member.headers })).statusCode).toBe(400);
  });
});
