import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localDate, zonedTimeToUtc } from '../../lib/time.js';
import { startHarness, type Harness } from '../../test/harness.js';
import { figuresOf, reportingGym, table, type Report, type ReportingGym } from '../../test/reporting.js';
import { trainingGym } from '../../test/training.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const minutes = (iso: string, n: number) => new Date(Date.parse(iso) + n * 60_000).toISOString();

describe('attendance', () => {
  let g: ReportingGym;
  let report: Report;
  let west: string;
  const people: string[] = [];
  const RANGE = { from: '2024-03-04', to: '2024-03-17' };

  async function addClass(startsAt: string, capacity: number, fields: Record<string, unknown> = {}) {
    const id = await g.insert('class_sessions', { location_id: g.locationId, name: 'WOD', starts_at: startsAt, ends_at: minutes(startsAt, 60), capacity, ...fields });
    const reserve = (person: number, status: string, times: Record<string, string | null> = {}) =>
      g.insert('reservations', { session_id: id, person_id: people[person], status, created_at: minutes(startsAt, -3 * 24 * 60), ...times });
    return {
      book: async (...who: number[]) => {
        for (const p of who) await reserve(p, 'booked');
      },
      cancelBooking: (person: number, minutesBefore: number, bookedAt = minutes(startsAt, -3 * 24 * 60)) =>
        reserve(person, 'canceled', { booked_at: bookedAt, canceled_at: minutes(startsAt, -minutesBefore) }),
      leaveWaitlist: (person: number, minutesBefore: number) => reserve(person, 'canceled', { booked_at: null, canceled_at: minutes(startsAt, -minutesBefore) }),
      arrive: async (...who: number[]) => {
        for (const p of who) {
          await g.insert('checkins', { session_id: id, person_id: people[p], location_id: fields.location_id ?? g.locationId, method: 'app', checked_in_at: minutes(startsAt, -5) });
        }
      },
    };
  }

  beforeAll(async () => {
    g = await reportingGym(h);
    west = await g.addLocation('West', 'America/Los_Angeles');
    for (let i = 0; i < 10; i++) people.push(await g.person(`P${i}`));

    // Monday 4 March, 6:00 in New York (winter time). Five booked, three came.
    const first = await addClass('2024-03-04T11:00:00Z', 10, { coach_user_id: g.owner.userId });
    await first.book(0, 1, 2, 3, 4);
    await first.arrive(0, 1, 2);
    await first.cancelBooking(5, 5 * 60);
    await first.cancelBooking(6, 12 * 60);
    await first.leaveWaitlist(7, 60);
    // Came off the waitlist a day before and canceled two hours before.
    await first.cancelBooking(8, 2 * 60, '2024-03-03T11:00:00Z');

    // Monday 11 March, again 6:00 but in summer time. Nobody was checked in at all.
    await (await addClass('2024-03-11T10:00:00Z', 10)).book(0, 1, 2, 3);
    // Canceled by the gym
    await (await addClass('2024-03-12T10:00:00Z', 10, { status: 'canceled' })).cancelBooking(0, 60);
    // Sunday 17 March, 21:30 in Los Angeles, when it is already Monday in New York. Full, and all came.
    const last = await addClass('2024-03-18T04:30:00Z', 5, { location_id: west, name: 'Lift' });
    await last.book(0, 1, 2, 3, 4);
    await last.arrive(0, 1, 2, 3, 4);
    // Monday 18 March, 0:10 in New York
    const after = await addClass('2024-03-18T04:10:00Z', 10);
    await after.book(9);
    await after.arrive(9);
    // Open gym, in the first hour after the clocks went from 2:00 to 3:00
    await g.insert('checkins', { person_id: people[5], location_id: g.locationId, method: 'kiosk', checked_in_at: '2024-03-10T07:30:00Z' });

    report = await g.report('attendance', RANGE);
  });

  it('counts visits, no-shows, late cancellations and the waitlist', () => {
    expect(figuresOf(report)).toEqual({
      visits: [9, 0], // 3 + 5 + 1
      visitors: [6, 0],
      visits_per_visitor: [1.5, null],
      fill_rate: [14 / 25, null], // 5 + 4 + 5 booked of 10 + 10 + 5
      no_shows: [2, 0],
      no_show_rate: [2 / 10, null], // without the class where nobody was checked in
      late_cancels: [2, 0], // five and two hours before; twelve hours is in time, and leaving the waitlist is never late
      waitlisted: [2, 0],
    });
  });

  it('keeps a weekly class together across the clock change, and lists the emptiest first', () => {
    expect(table(report, 'slots', ['slot', 'fill_rate', 'classes_held', 'waitlisted', 'waitlist_missed'])).toEqual([
      ['WOD, Monday 6:00 AM', 9 / 20, 2, 2, 1],
      ['Lift, Sunday 9:30 PM', 1, 1, 0, 0],
    ]);
    expect(table(report, 'coaches', ['key', 'classes_held'])).toEqual([['Olive Owner', 1], ['No coach set', 2]]);
    const busy = table(report, 'heatmap', ['hour', 'Monday', 'Sunday']).filter(([, monday, sunday]) => monday || sunday);
    expect(busy).toEqual([['3:00 AM', 0, 1], ['5:00 AM', 3, 0], ['9:00 PM', 0, 5]]);
  });

  it('can be limited to one location of the gym', async () => {
    expect(figuresOf(await g.report('attendance', { ...RANGE, locationId: west }))).toMatchObject({ visits: [5, 0], fill_rate: [1, null] });
    expect((await g.read('attendance', { ...RANGE, locationId: randomUUID() })).status).toBe(400);
    expect((await g.read('revenue', { ...RANGE, locationId: west })).status).toBe(400);
  });

  it('shows how often members came, including those who never did', async () => {
    const plan = await g.plan('Unlimited');
    for (const p of [0, 4, 7]) await g.membership(people[p]!, plan, 10000, '2024-01-01T12:00:00Z');
    // Two weeks: P0 came twice, P4 once, P7 never.
    const again = await g.report('attendance', RANGE);
    expect(table(again, 'frequency', ['frequency', 'members']).filter(([, n]) => n)).toEqual([['Not at all', 1], ['Less than once a week', 1], ['1 to 2 times a week', 1]]);
  });
});

it('tells canceled bookings from people who left the waitlist, as they book today', async () => {
  const g = await reportingGym(h);
  const start = new Date(Date.now() + 3 * 3_600_000).toISOString();
  const { body: session } = await g.call(g.owner, 'POST', `${g.at}/class-sessions`, { locationId: g.locationId, name: 'WOD', startsAt: start, durationMinutes: 60, capacity: 1 });
  const ids: string[] = [];
  const plan = await g.plan('Unlimited');
  for (const name of ['Booked', 'Promoted', 'Waiting']) {
    const personId = await g.person(name);
    await g.membership(personId, plan, 10000, '2024-01-01T12:00:00Z');
    const res = await g.call(g.owner, 'POST', `${g.at}/class-sessions/${session.id}/reservations`, { personId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    ids.push(res.body.id);
  }
  // The first gives up the spot, the second gets it and gives it up too, the third gets it.
  for (const id of ids.slice(0, 2)) expect((await g.call(g.owner, 'DELETE', `${g.at}/reservations/${id}`)).status).toBeLessThan(300);
  await h.db.pool.query("update class_sessions set starts_at = starts_at - interval '5 hours', ends_at = ends_at - interval '5 hours' where id = $1", [session.id]);
  expect(figuresOf(await g.report('attendance', { period: 'last_7_days' }))).toMatchObject({ late_cancels: [2, 0], waitlisted: [2, 0], fill_rate: [1, null] });
});

it('finds members who come much less than they used to', async () => {
  const g = await reportingGym(h);
  const plan = await g.plan('Unlimited');
  const today = localDate(new Date(), 'America/New_York');
  const visits = async (name: string, usual: number, recent: number, member = true) => {
    const person = await g.person(name);
    if (member) await g.membership(person, plan, 10000, '2024-01-01T12:00:00Z');
    const come = (daysAgo: number) =>
      g.insert('checkins', { person_id: person, location_id: g.locationId, method: 'app', checked_in_at: zonedTimeToUtc(addDays(today, -daysAgo), '00:00', 'America/New_York').toISOString() });
    // The usual weeks are 21 to 76 days ago, the recent ones 0 to 20.
    for (let i = 0; i < usual; i++) await come(76 - i);
    for (let i = 0; i < recent; i++) await come(20 - i);
  };
  // 16 visits in 8 weeks make 6 in 3 weeks: two are less than half of that, three are not.
  await visits('Fading', 16, 2);
  await visits('Halved', 16, 3);
  await visits('Rare', 7, 0);
  await visits('Former', 16, 0, false);
  await visits('Back', 16, 0);
  const midnight = (daysAgo: number) => zonedTimeToUtc(addDays(today, -daysAgo), '00:00', 'America/New_York').toISOString();
  await h.db.pool.query(
    `insert into membership_holds (org_id, subscription_id, status, starts_at, ends_at, timezone, reason, request_id, fee_amount, by_member, time_returned)
     select s.org_id, s.id, 'ended', $1, $2, 'America/New_York', 'travel', gen_random_uuid(), 0, true, true
     from subscriptions s join people p on p.id = s.person_id where p.org_id = $3 and p.first_name = 'Back'`,
    [midnight(25), midnight(2), g.owner.orgId],
  );
  const report = await g.report('membership', { period: 'last_7_days' });
  expect(figuresOf(report).at_risk).toEqual([1, null]);
  expect(table(report, 'at_risk', ['name', 'usual_per_week', 'recent_per_week', 'last_visit', 'ends'])).toEqual([['Fading Member', 2, 2 / 3, addDays(today, -19), null]]);
});

it('compares logged workouts with the people who were in class that day', async () => {
  const gym = await trainingGym(h);
  const workout = await gym.create([gym.part()], { title: 'Fran', status: 'published' });
  await h.db.pool.query("update workouts set status = 'published', publish_at = now() - interval '1 minute' where id = $1", [workout.id]);
  const session = randomUUID();
  await h.db.pool.query(
    "insert into class_sessions (id, org_id, location_id, name, starts_at, ends_at, capacity) values ($1, $2, $3, 'WOD', now(), now() + interval '1 hour', 10)",
    [session, gym.owner.orgId, gym.locationId],
  );
  const came: string[] = [];
  for (const name of ['Logs', 'Forgets', 'OpenGym', 'AtHome']) {
    const { rows } = await h.db.pool.query("insert into people (org_id, first_name, last_name, status) values ($1, $2, 'M', 'active') returning id", [gym.owner.orgId, name]);
    came.push(rows[0].id);
  }
  for (const [i, inClass] of [session, session, null].entries()) {
    await h.db.pool.query("insert into checkins (org_id, person_id, session_id, location_id, method) values ($1, $2, $3, $4, 'app')", [gym.owner.orgId, came[i], inClass, gym.locationId]);
  }
  for (const person of [came[0], came[3]]) {
    await h.db.pool.query("insert into results (org_id, part_id, person_id, request_id, scoring, time_ms) values ($1, $2, $3, $4, 'time', $5)", [
      gym.owner.orgId, workout.parts[0]!.id, person, randomUUID(), 240_000,
    ]);
  }
  const res = await h.app.inject({ url: `/v1${gym.at}/reports/workouts?period=last_7_days`, headers: gym.owner.headers });
  expect(res.statusCode, res.body).toBe(200);
  // Open gym is not a class, and logging from home is not a visit.
  expect(figuresOf(res.json())).toMatchObject({ workout_visits: [2, 0], workouts_logged: [1, 0], logging_rate: [0.5, null], participation: [0.5, null] });
  expect(table(res.json(), 'workouts', ['title', 'people'])).toEqual([['Fran', 2]]);
});
