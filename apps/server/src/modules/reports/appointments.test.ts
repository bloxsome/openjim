import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addStaff, startHarness, type Harness } from '../../test/harness.js';
import { figuresOf, reportingGym, table, type Report, type ReportingGym } from '../../test/reporting.js';

/** Appointments and coaching of a gym in New York with a second location in Los Angeles, in March 2024. The clocks went forward on the 10th. */
let h: Harness;
let g: ReportingGym;
let ann: string;
let ben: string;

const MARCH = { from: '2024-03-01', to: '2024-03-31' };
const noon = (day: string) => `2024-${day}T17:00:00Z`;
const plus = (start: string, minutes: number) => new Date(Date.parse(start) + minutes * 60_000).toISOString();

beforeAll(async () => {
  h = await startHarness();
  g = await reportingGym(h);
  const west = await g.addLocation('West', 'America/Los_Angeles');
  const coach = async (name: string) => {
    const { userId } = await addStaff(h, g.owner, 'Coach');
    await h.db.pool.query('insert into coach_profiles (org_id, user_id, name) values ($1, $2, $3) on conflict (org_id, user_id) do update set name = excluded.name', [g.owner.orgId, userId, name]);
    return userId;
  };
  ann = await coach('Ann');
  ben = await coach('Ben');

  const type = async (name: string): Promise<string> => (await g.call(g.owner, 'POST', `${g.at}/appointment-types`, { name, durationMinutes: 60, priceAmount: 5000 })).body.id;
  const training = await type('Training');
  const intake = await type('Intake');
  const appointment = async (typeId: string, coachId: string, startsAt: string, bookings: object[], { locationId = g.locationId, status = 'scheduled' } = {}) => {
    const endsAt = plus(startsAt, 60);
    const id = await g.insert('appointments', {
      type_id: typeId, coach_user_id: coachId, location_id: locationId, starts_at: startsAt, ends_at: endsAt, blocked_from: startsAt, blocked_to: endsAt, capacity: 5, status,
    });
    for (const booking of bookings) await g.insert('appointment_bookings', { appointment_id: id, person_id: await g.person('Client'), request_id: crypto.randomUUID(), ...booking });
    return id;
  };
  const canceled = (late: boolean) => ({ status: 'canceled', late, canceled_at: noon('03-01') });
  await appointment(training, ann, noon('03-05'), [{ status: 'completed' }, { status: 'no_show' }]);
  // Canceled by the client: too late, and in time.
  await appointment(training, ann, noon('03-06'), [canceled(true)], { status: 'canceled' });
  await appointment(training, ann, noon('03-07'), [canceled(false)], { status: 'canceled' });
  await appointment(intake, ben, noon('03-08'), [{ status: 'completed' }, { status: 'booked' }, { status: 'booked', awaiting_payment: true }]);
  // 1 April in New York, still 31 March in Los Angeles.
  await appointment(intake, ben, '2024-04-01T05:30:00Z', [{ status: 'completed' }], { locationId: west });
  await appointment(intake, ben, '2024-04-02T05:30:00Z', [{ status: 'completed' }]);
  // Not over yet.
  await appointment(intake, ben, plus(new Date().toISOString(), -30), [{ status: 'completed' }]);

  const taught = async (coachId: string, startsAt: string, minutes: number, visits = 0) => {
    const id = await g.insert('class_sessions', { location_id: g.locationId, name: 'WOD', starts_at: startsAt, ends_at: plus(startsAt, minutes), capacity: 20, coach_user_id: coachId });
    for (let i = 0; i < visits; i++) await g.insert('checkins', { person_id: await g.person('Visitor'), location_id: g.locationId, session_id: id, method: 'staff', checked_in_at: startsAt });
    return id;
  };
  await taught(ann, noon('03-04'), 90, 2);
  await taught(ann, noon('03-20'), 60);
  // Half an hour before March begins, and half an hour before it ends.
  await taught(ann, '2024-03-01T04:30:00Z', 60);
  await taught(ann, '2024-04-01T03:30:00Z', 60);
  for (const [userId, role, basis, amount] of [[ann, 'lead', 'hour', 2000], [ben, 'appointment', 'class', 3000]] as const) {
    await g.insert('coach_pay_rates', { user_id: userId, role, basis, amount, effective_from: '2024-01-01' });
  }
});

afterAll(() => h.close());

describe('the appointments report', () => {
  let march: Report;
  beforeAll(async () => {
    march = await g.report('appointments', MARCH);
  });

  it('says how the ones that are over ended, by the day at their location', () => {
    expect(figuresOf(march)).toEqual({
      appointments_booked: [6, 0],
      appointments_completed: [3, 0],
      appointments_late: [1, 0],
      appointments_missed: [1, 0],
      appointments_missed_rate: [0.25, null],
      appointments_unmarked: [1, 0],
    });
  });

  it('breaks that down by type and by coach', async () => {
    const columns = ['name', 'appointments_booked', 'appointments_completed', 'appointments_late', 'appointments_missed', 'appointments_unmarked'];
    expect(table(march, 'types', columns)).toEqual([['Intake', 3, 2, 0, 0, 1], ['Training', 3, 1, 1, 1, 0]]);
    expect(table(march, 'coaches', columns)).toEqual([['Ann', 3, 1, 1, 1, 0], ['Ben', 3, 2, 0, 0, 1]]);
    const file = await g.csv('appointments', 'types', { ...MARCH, locationId: g.locationId });
    expect(file.body).toBe('\uFEFFType,Booked,Completed,Canceled late,No-shows,No-show rate (%),Not marked\r\nTraining,3,1,1,1,50,0\r\nIntake,2,1,0,0,0,1\r\n');
  });

  it('takes the day at each location where time zones overlap', async () => {
    const { rows } = await h.db.pool.query('select id, timezone from locations where org_id = $1', [g.owner.orgId]);
    const at = (zone: string): string => rows.find((l) => l.timezone === zone).id;
    const [type] = (await h.db.pool.query('select id from appointment_types where org_id = $1', [g.owner.orgId])).rows;
    const held = async (coach: string, zone: string, startsAt: string) => {
      const ends = plus(startsAt, 30);
      const id = await g.insert('appointments', {
        type_id: type.id, coach_user_id: coach, location_id: at(zone), starts_at: startsAt, ends_at: ends, blocked_from: startsAt, blocked_to: ends, capacity: 1,
      });
      await g.insert('appointment_bookings', { appointment_id: id, person_id: await g.person('Early'), request_id: crypto.randomUUID(), status: 'completed' });
    };
    // 10 June begins at 04:00 UTC in New York and at 07:00 in Los Angeles. One before, in and after it at each of them.
    for (const time of ['10T03:30', '10T05:00', '11T05:00']) await held(ann, 'America/New_York', `2023-06-${time}:00Z`);
    for (const time of ['10T05:00', '10T07:30', '11T05:00', '11T07:30']) await held(ben, 'America/Los_Angeles', `2023-06-${time}:00Z`);
    expect(figuresOf(await g.report('appointments', { from: '2023-06-10', to: '2023-06-10' }))).toMatchObject({ appointments_completed: [3, 2] });
  });
});

describe('the coaches report', () => {
  const columns = ['coach', 'coach_hours', 'coached_classes', 'coached_appointments', 'coached_people', 'coach_pay', 'coached_unrated'];

  it('works out hours and pay for any days, like a pay period would', async () => {
    const march = await g.report('coaches', MARCH);
    // Ann: classes of 90, 60 and 60 minutes at $20 an hour, and an appointment without a rate for those. Ben: three at $30.
    expect(table(march, 'coaches', columns)).toEqual([['Ann', 4.5, 3, 1, 2, 7000, 1], ['Ben', 2, 0, 2, 0, 6000, 0]]);
    expect(figuresOf(march)).toMatchObject({ coach_hours: [6.5, 1], 'coach_pay USD': [13000, 2000], coached_unrated: [1, 0] });
  });

  it('keeps to what a closed period says, with its corrections on its last day', async () => {
    const period = (await g.call(g.owner, 'POST', `${g.at}/pay-periods`, { startsOn: '2024-03-01', endsOn: '2024-03-15' })).body.id;
    const correction = await g.call(g.owner, 'POST', `${g.at}/pay-periods/${period}/corrections`, { requestId: crypto.randomUUID(), userId: ben, minutes: 30, amount: -500, reason: 'Left early' });
    expect(correction.status, JSON.stringify(correction.body)).toBeLessThan(300);
    const closed = await g.call(g.owner, 'POST', `${g.at}/pay-periods/${period}/close`, { allowMissingRates: true });
    expect(closed.status, JSON.stringify(closed.body)).toBeLessThan(300);
    // A new rate for the days that are open, and a class of a closed day that turns out never to have taken place.
    await g.insert('coach_pay_rates', { user_id: ann, role: 'lead', basis: 'hour', amount: 4000, effective_from: '2024-03-16' });
    await h.db.pool.query("update class_sessions set status = 'canceled' where org_id = $1 and starts_at = $2", [g.owner.orgId, noon('03-04')]);

    // Ann: 90 minutes at $20 as closed, two hours at $40 since.
    expect(table(await g.report('coaches', MARCH), 'coaches', columns)).toEqual([['Ann', 4.5, 3, 1, 2, 3000 + 8000, 1], ['Ben', 2.5, 0, 2, 0, 5500, 0]]);
    const pay = async (from: string, to: string) => Object.fromEntries(table(await g.report('coaches', { from, to }), 'coaches', ['coach', 'coach_pay']));
    expect(await pay('2024-03-01', '2024-03-14')).toEqual({ Ann: 3000, Ben: 3000 });
    expect(await pay('2024-03-15', '2024-03-19')).toEqual({ Ben: -500 });
    const { totals } = (await g.call(g.owner, 'GET', `${g.at}/pay-periods/${period}`)).body;
    expect(Object.fromEntries(totals.map((t: { coachName: string; amount: number }) => [t.coachName, t.amount]))).toEqual(await pay('2024-03-01', '2024-03-15'));
  });

  it('keeps days of pay periods in different currencies apart within one month', async () => {
    await g.insert('pay_periods', { starts_on: '2024-03-16', ends_on: '2024-03-25', currency: 'EUR' });
    const march = await g.report('coaches', { ...MARCH, bucket: 'month' });
    expect(table(march, 'over_time', ['date', 'currency', 'coached_classes', 'coach_pay'])).toEqual([['2024-03-01', 'EUR', 1, 4000], ['2024-03-01', 'USD', 2, 7000 + 5500]]);
    expect(table(march, 'coaches', ['coach', 'currency', 'coach_pay'])).toEqual([['Ann', 'EUR', 4000], ['Ann', 'USD', 7000], ['Ben', 'USD', 5500]]);
  });
});
