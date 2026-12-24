import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, weekdayOf } from '../../lib/time.js';
import { addStaff, registerOwner, startHarness, type Actor, type Harness } from '../../test/harness.js';
import { merge, subtract, whoIsFree, type CalendarQuery, type Interval } from './availability.js';
import { coachingKit } from '../../test/coaching.js';

let h: Harness;
let kit: ReturnType<typeof coachingKit>;
beforeAll(async () => {
  h = await startHarness();
  kit = coachingKit(h);
});
afterAll(() => h.close());

const NEW_YORK = 'America/New_York';

async function gym(timezone = NEW_YORK) {
  const owner = await registerOwner(h);
  const coach = await addStaff(h, owner, 'Coach');
  await kit.makeCoach(owner, coach, 'Alex');
  return { owner, coach, locationId: await kit.addLocation(owner, timezone) };
}

const setWeek = (coach: Actor, weekly: object[]) => kit.ok(coach, 'PUT', `/coaches/${coach.userId}/hours`, { weekly });

const free = async (actor: Actor, from: string, to: string, extra: Partial<CalendarQuery & { locationId: string }> = {}) =>
  (await h.db.withOrg(actor.orgId, (tx) => whoIsFree(tx, { from: new Date(from), to: new Date(to), ...extra }))).map(
    (f) => `${f.startsAt.toISOString().slice(5, 16)} to ${f.endsAt.toISOString().slice(5, 16)}`,
  );

describe('interval arithmetic', () => {
  it('agrees with counting minute by minute', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const some = (): Interval[] => Array.from({ length: random(6) }, () => ({ from: random(60), to: random(60) }));
    const minutes = (list: Interval[]) => new Set(list.flatMap((i) => Array.from({ length: Math.max(0, i.to - i.from) }, (_, k) => i.from + k)));
    for (let round = 0; round < 500; round++) {
      const [base, holes] = [some(), some()];
      const cut = minutes(holes);
      const left = subtract(base, holes);
      expect(minutes(left)).toEqual(new Set([...minutes(base)].filter((m) => !cut.has(m))));
      // Nothing empty, overlapping or needlessly split.
      expect(left).toEqual(merge(left));
    }
  });
});

describe('whoIsFree', () => {
  it('keeps wall-clock hours on the days the clocks change', async () => {
    const { coach, locationId } = await gym();
    await setWeek(coach, [{ locationId, weekday: 0, startTime: '00:00', endTime: '09:00' }]);
    // 2027-03-14 loses an hour at 02:00, 2027-11-07 repeats one.
    expect(await free(coach, '2027-03-07T00:00Z', '2027-03-22T00:00Z')).toEqual([
      '03-07T05:00 to 03-07T14:00',
      '03-14T05:00 to 03-14T13:00',
      '03-21T04:00 to 03-21T13:00',
    ]);
    expect(await free(coach, '2027-11-07T00:00Z', '2027-11-08T00:00Z')).toEqual(['11-07T04:00 to 11-07T14:00']);
    // Hours that lie entirely in the skipped hour do not exist that day.
    await setWeek(coach, [{ locationId, weekday: 0, startTime: '02:00', endTime: '02:45' }]);
    expect(await free(coach, '2027-03-14T00:00Z', '2027-03-15T00:00Z')).toEqual([]);
  });

  it('joins hours across midnight, and refuses a range that ends before it starts', async () => {
    const { coach, locationId } = await gym('UTC');
    await setWeek(coach, [
      { locationId, weekday: 1, startTime: '22:00', endTime: '24:00' },
      { locationId, weekday: 2, startTime: '00:00', endTime: '02:00' },
    ]);
    expect(await free(coach, '2027-03-01T00:00Z', '2027-03-03T00:00Z')).toEqual(['03-01T22:00 to 03-02T02:00']);
    const res = await kit.call(coach, 'PUT', `/coaches/${coach.userId}/hours`, { weekly: [{ locationId, weekday: 1, startTime: '22:00', endTime: '02:00' }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('end the first day at 24:00 and start the next at 00:00');
  });

  it('replaces the weekly hours on a date that has its own, only at that location', async () => {
    const { owner, coach, locationId } = await gym('UTC');
    const other = await kit.addLocation(owner, 'UTC', 'Second');
    await setWeek(coach, [
      { locationId, weekday: 1, startTime: '08:00', endTime: '10:00' },
      { locationId: other, weekday: 1, startTime: '14:00', endTime: '15:00' },
    ]);
    const dates = `/coaches/${coach.userId}/hours/${locationId}`;
    await kit.ok(coach, 'PUT', `${dates}/2027-03-01`, { ranges: [] });
    await kit.ok(coach, 'PUT', `${dates}/2027-03-03`, { ranges: [{ startTime: '06:00', endTime: '07:00' }, { startTime: '07:00', endTime: '08:00' }] });
    const days = ['2027-03-01T00:00Z', '2027-03-04T00:00Z'] as const;
    expect(await free(coach, ...days)).toEqual(['03-01T14:00 to 03-01T15:00', '03-03T06:00 to 03-03T08:00']);
    expect(await free(coach, ...days, { locationId: other })).toEqual(['03-01T14:00 to 03-01T15:00']);
    await kit.ok(coach, 'DELETE', `${dates}/2027-03-01`);
    expect(await free(coach, ...days, { locationId })).toEqual(['03-01T08:00 to 03-01T10:00', '03-03T06:00 to 03-03T08:00']);
  });

  it('takes out classes led or assisted, appointments and approved leave', async () => {
    const { owner, coach, locationId } = await gym('UTC');
    const day = addDays(new Date().toISOString().slice(0, 10), 10);
    const at = (time: string) => `${day}T${time}:00.000Z`;
    const person = await kit.ok(owner, 'POST', '/people', { firstName: 'Pat', lastName: 'Client' });
    const mmdd = day.slice(5);
    await setWeek(coach, [{ locationId, weekday: weekdayOf(day), startTime: '08:00', endTime: '18:00' }]);
    await kit.addClass(owner, locationId, new Date(at('09:00')), { coachUserId: coach.userId });
    await kit.addClass(owner, locationId, new Date(at('12:00')), { coachUserId: owner.userId, assistantUserIds: [coach.userId] });
    const canceled = await kit.addClass(owner, locationId, new Date(at('15:00')), { coachUserId: coach.userId });
    await kit.ok(owner, 'POST', `/class-sessions/${canceled}/cancel`);
    const pt = await kit.ok(owner, 'POST', '/appointment-types', { name: 'Personal training', durationMinutes: 30, priceAmount: 0 });
    for (const [who, time] of [[coach, '16:00'], [owner, '08:00']] as const) {
      const appointment = { personId: person.id, requestId: randomUUID(), typeId: pt.id, coachUserId: who.userId, locationId, startsAt: at(time), payment: { type: 'free' }, override: true };
      await kit.ok(owner, 'POST', '/appointments', appointment);
    }
    const query = { userIds: [coach.userId] };
    const during = [`${day}T07:00Z`, `${day}T17:00Z`] as const;
    expect(await free(coach, ...during, query)).toEqual([
      `${mmdd}T08:00 to ${mmdd}T09:00`,
      `${mmdd}T10:00 to ${mmdd}T12:00`,
      `${mmdd}T13:00 to ${mmdd}T16:00`,
      `${mmdd}T16:30 to ${mmdd}T17:00`,
    ]);

    const timeOff = await kit.ok(coach, 'POST', '/time-off', { requestId: randomUUID(), startsOn: day, endsOn: day, startTime: '11:00', endTime: '16:15' });
    expect(await free(coach, ...during, query)).toHaveLength(4); // Asking is not having.
    await kit.ok(owner, 'POST', `/time-off/${timeOff.id}/decision`, { approve: true });
    expect(await free(coach, ...during, query)).toEqual([`${mmdd}T08:00 to ${mmdd}T09:00`, `${mmdd}T10:00 to ${mmdd}T11:00`, `${mmdd}T16:30 to ${mmdd}T17:00`]);
    await kit.ok(coach, 'POST', `/time-off/${timeOff.id}/cancel`);
    expect(await free(coach, ...during, query)).toHaveLength(4);
  });

  it('reads a day of leave on the calendar of each location', async () => {
    const { owner, coach, locationId } = await gym(NEW_YORK);
    const tokyo = await kit.addLocation(owner, 'Asia/Tokyo');
    const day = addDays(new Date().toISOString().slice(0, 10), 10);
    const allWeek = [locationId, tokyo].flatMap((l) => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ locationId: l, weekday, startTime: '12:00', endTime: '13:00' })));
    await setWeek(coach, allWeek);
    await kit.ok(owner, 'POST', '/time-off', { requestId: randomUUID(), userId: coach.userId, startsOn: day, endsOn: day });
    const span = [`${addDays(day, -1)}T00:00Z`, `${addDays(day, 2)}T00:00Z`] as const;
    for (const place of [locationId, tokyo]) {
      const days = (await free(coach, ...span, { locationId: place })).map((f) => f.slice(0, 5));
      expect(days).toEqual([addDays(day, -1).slice(5), addDays(day, 1).slice(5)]);
    }
  });

  it('leaves out inactive coaches, those without hours, and other gyms', async () => {
    const { owner, coach, locationId } = await gym('UTC');
    const other = await gym('UTC');
    await setWeek(other.coach, [{ locationId: other.locationId, weekday: 1, startTime: '08:00', endTime: '10:00' }]);
    const monday = ['2027-03-01T00:00Z', '2027-03-02T00:00Z'] as const;
    expect(await free(coach, ...monday)).toEqual([]);
    await setWeek(coach, [{ locationId, weekday: 1, startTime: '08:00', endTime: '10:00' }]);
    expect(await free(coach, ...monday)).toHaveLength(1);
    expect(await free(coach, ...monday, { userIds: [other.coach.userId] })).toEqual([]);
    await kit.makeCoach(owner, coach, 'Alex', { active: false });
    expect(await free(coach, ...monday)).toEqual([]);
  });
});
