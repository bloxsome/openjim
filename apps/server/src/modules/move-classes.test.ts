import { afterAll, beforeAll, expect, it } from 'vitest';
import { addDays, localDate, localTime } from '../lib/time.js';
import { appointmentWorld } from '../test/appointments.js';
import { addMemberWithAccount, registerOwner, startHarness, type Harness } from '../test/harness.js';

let h: Harness;
let w: ReturnType<typeof appointmentWorld>;
beforeAll(async () => {
  h = await startHarness();
  w = appointmentWorld(h);
});
afterAll(() => h.close());

const HOUR = 3_600_000;
const today = () => localDate(new Date(), 'UTC');
const later = (hours: number) => new Date(Date.now() + hours * HOUR);

interface Session {
  id: string;
  series_id: string | null;
  starts_at: Date;
  ends_at: Date;
}

async function gym(timezone: string, series: object = {}) {
  const owner = await registerOwner(h);
  const locationId = await w.addLocation(owner, timezone);
  const add = (extra: object = {}) =>
    w.call(owner, 'POST', '/class-series', {
      locationId, name: 'WOD', weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '06:00', durationMinutes: 45, capacity: 12, startsOn: addDays(today(), 1), ...series, ...extra,
    });
  const res = await add();
  expect(res.statusCode, res.body).toBe(201);
  const sessions = async (): Promise<Session[]> => (await h.db.pool.query('select * from class_sessions where location_id = $1 order by starts_at', [locationId])).rows;
  const setZone = (zone: string) => w.call(owner, 'PATCH', `/locations/${locationId}`, { timezone: zone });
  return { owner, locationId, add, sessions, setZone };
}

it('keeps recurring classes at their local date and time, with their bookings, and leaves single classes alone', async () => {
  const g = await gym('UTC');
  const single = await w.addClass(g.owner, g.locationId, new Date(`${addDays(today(), 2)}T06:00:00Z`));
  const before = (await g.sessions()).filter((s) => s.id !== single);
  const [booked, canceled] = [before[1]!, before[2]!];
  const member = await addMemberWithAccount(h, g.owner.orgId);
  await w.ok(g.owner, 'POST', `/class-sessions/${booked.id}/reservations`, { personId: member.personId, override: true });
  await w.ok(g.owner, 'POST', `/class-sessions/${canceled.id}/cancel`);
  const told = await w.mail(g.owner.orgId, member.email);

  expect((await g.setZone('America/Phoenix')).statusCode).toBe(200);
  const after = (await g.sessions()).filter((s) => s.id !== single);
  expect(after.map((s) => [s.id, localDate(s.starts_at, 'America/Phoenix')])).toEqual(before.map((s) => [s.id, localDate(s.starts_at, 'UTC')]));
  expect(new Set(after.map((s) => localTime(s.starts_at, 'America/Phoenix')))).toEqual(new Set(['06:00']));
  expect(after.every((s) => s.ends_at.getTime() - s.starts_at.getTime() === 0.75 * HOUR)).toBe(true);
  expect((await g.sessions()).find((s) => s.id === single)!.starts_at.toISOString()).toBe(`${addDays(today(), 2)}T06:00:00.000Z`);
  expect(await w.created(w.my(member, 'GET', '/reservations'))).toMatchObject([{ status: 'booked', session: { id: booked.id, startsAt: `${addDays(today(), 2)}T13:00:00.000Z` } }]);
  // The day and time in the confirmation still hold.
  expect(await w.mail(g.owner.orgId, member.email)).toEqual(told);

  // The daily job goes on from there.
  await h.runJob('schedule.generate', later(5 * 24));
  const longer = (await g.sessions()).filter((s) => s.series_id);
  expect(longer.length).toBeGreaterThan(after.length);
  expect(longer.map((s) => localDate(s.starts_at, 'America/Phoenix'))).toEqual(longer.map((_, i) => addDays(today(), i + 1)));
  expect(new Set(longer.map((s) => localTime(s.starts_at, 'America/Phoenix')))).toEqual(new Set(['06:00']));
});

it('leaves classes that people are at, whose new time has passed, or that are not at the time of their series', async () => {
  const soon = later(2);
  const g = await gym('UTC', { startTime: localTime(soon, 'UTC'), startsOn: localDate(soon, 'UTC') });
  const before = await g.sessions();
  const [passed, attended, elsewhen] = before as [Session, Session, Session];
  const member = await addMemberWithAccount(h, g.owner.orgId);
  await h.db.pool.query("insert into checkins (org_id, person_id, session_id, location_id, method) values ($1, $2, $3, $4, 'staff')", [g.owner.orgId, member.personId, attended.id, g.locationId]);
  await h.db.pool.query("update class_sessions set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = $1", [elsewhen.id]);
  const was = new Map((await g.sessions()).map((s) => [s.id, s.starts_at.getTime()]));

  // Nine hours earlier.
  expect((await g.setZone('Asia/Tokyo')).statusCode).toBe(200);
  const moved = new Map((await g.sessions()).map((s) => [s.id, (s.starts_at.getTime() - was.get(s.id)!) / HOUR]));
  expect(before.map((s) => moved.get(s.id))).toEqual(before.map((s) => ([passed.id, attended.id, elsewhen.id].includes(s.id) ? 0 : -9)));
});

it('puts classes right that an earlier change of time zone left behind, when the zone is changed back and again', async () => {
  const g = await gym('UTC');
  // What a change did before classes moved along, and the classes added since then.
  await h.db.pool.query("update locations set timezone = 'America/Phoenix' where id = $1", [g.locationId]);
  await h.runJob('schedule.generate', later(3 * 24));
  expect(new Set((await g.sessions()).map((s) => localTime(s.starts_at, 'America/Phoenix')))).toEqual(new Set(['23:00', '06:00']));
  for (const zone of ['UTC', 'America/Phoenix']) {
    expect((await g.setZone(zone)).statusCode).toBe(200);
    const sessions = await g.sessions();
    expect(new Set(sessions.map((s) => localTime(s.starts_at, zone)))).toEqual(new Set(['06:00']));
    expect(sessions.map((s) => localDate(s.starts_at, zone))).toEqual(sessions.map((_, i) => addDays(today(), i + 1)));
  }
});

it('moves classes across the date line, onto the times of the ones next to them', async () => {
  const soon = later(2);
  const g = await gym('Pacific/Pago_Pago', { startTime: localTime(soon, 'Pacific/Pago_Pago'), startsOn: localDate(soon, 'Pacific/Pago_Pago') });
  const before = await g.sessions();
  expect((await g.setZone('Pacific/Apia')).statusCode).toBe(200);
  const starts = async () => new Map((await g.sessions()).map((s) => [s.id, [s.starts_at.getTime(), s.series_id !== null]]));
  const day = 24 * HOUR;
  // The first would have been yesterday, so it stays, and leaves its place in the series to the second.
  expect(await starts()).toEqual(new Map(before.map((s, i) => [s.id, i ? [s.starts_at.getTime() - day, true] : [s.starts_at.getTime(), false]])));
  expect((await g.setZone('Pacific/Pago_Pago')).statusCode).toBe(200);
  expect(await starts()).toEqual(new Map(before.map((s, i) => [s.id, [s.starts_at.getTime(), i > 0]])));
});

it('is refused when a class would move onto an appointment of its coach', async () => {
  const g = await w.gym();
  const series = { locationId: g.locationId, name: 'WOD', weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '08:00', durationMinutes: 60, capacity: 5, startsOn: addDays(today(), 1), coachUserId: g.coach.userId };
  await w.ok(g.owner, 'POST', '/class-series', series);
  const member = await g.member();
  const appointment = await w.created(g.staffBook(member.personId, w.at(3, '15:00')));
  const starts = async () => (await h.db.pool.query('select starts_at from class_sessions where location_id = $1 order by id', [g.locationId])).rows;
  const before = await starts();
  const setZone = () => w.call(g.owner, 'PATCH', `/locations/${g.locationId}`, { name: 'Renamed', timezone: 'America/Phoenix' });
  const res = await setZone();
  // In the zone the schedule still shows.
  expect([res.statusCode, res.json().error]).toEqual([409, { code: 'coach_booked', message: expect.stringContaining('at 3:00 PM. Move it first') }]);
  expect(await starts()).toEqual(before);
  expect(await w.ok(g.owner, 'GET', '/locations')).toMatchObject([{ name: 'Main floor', timezone: 'UTC' }]);

  await w.ok(g.owner, 'POST', `/appointments/${appointment.id}/cancel`, {});
  expect((await setZone()).statusCode).toBe(200);
});

it('makes no classes in the old time zone while it is being changed', async () => {
  const g = await gym('UTC');
  const elsewhere = await h.db.pool.connect();
  try {
    /** Do `what` while a change of time zone is under way, having locked the location and its series. */
    const during = async <T>(zone: string, what: () => Promise<T>): Promise<T> => {
      await elsewhere.query('begin');
      const { pid } = (await elsewhere.query('select pg_backend_pid() as pid')).rows[0];
      await elsewhere.query('update locations set timezone = $2 where id = $1', [g.locationId, zone]);
      await elsewhere.query('select 1 from class_series where location_id = $1 for update', [g.locationId]);
      const doing = Promise.resolve(what());
      await expect.poll(async () => (await h.db.pool.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rowCount).toBe(1);
      await elsewhere.query('commit');
      return doing;
    };
    const known = new Set((await g.sessions()).map((s) => s.id));
    const made = async (zone: string) => {
      const fresh = (await g.sessions()).filter((s) => !known.has(s.id));
      for (const s of fresh) known.add(s.id);
      return [fresh.length > 0, ...new Set(fresh.map((s) => localTime(s.starts_at, zone)))];
    };
    await during('America/Phoenix', () => h.runJob('schedule.generate', later(3 * 24)));
    expect(await made('America/Phoenix')).toEqual([true, '06:00']);
    expect((await during('Asia/Tokyo', () => g.add({ startTime: '19:00' }))).statusCode).toBe(201);
    expect(await made('Asia/Tokyo')).toEqual([true, '19:00']);
  } finally {
    await elsewhere.query('rollback');
    elsewhere.release();
  }
});
