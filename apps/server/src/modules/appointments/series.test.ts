import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { describe, expect, it } from 'vitest';
import { addDays, localDate, localTime, zonedTimeToUtc } from '../../lib/time.js';
import { backUp } from '../../test/backup.js';
import { addMemberWithAccount, addStaff, harnessForFile, transactionsAt, type Actor } from '../../test/harness.js';
import { appointmentWorld } from '../../test/appointments.js';

const h = harnessForFile();
const w = appointmentWorld(h);

type Gym = Awaited<ReturnType<ReturnType<typeof appointmentWorld>['gym']>>;
type When = { date: string; time: string; accept?: string[] };

const DAY_MS = 86_400_000;
const later = (days: number) => new Date(Date.now() + days * DAY_MS);
const day = (n: number) => w.at(n, '00:00').slice(0, 10);
/** The same time every week, the first of them some days from now. */
const weekly = (from: number, count: number, time = '09:00'): When[] => Array.from({ length: count }, (_, i) => ({ date: day(from + 7 * i), time }));
const rows = async (sql: string, values: unknown[]) => (await h.db.pool.query(sql, values)).rows;

/** Booking a series for someone at a gym. */
function series(g: Gym, personId: string, extra: object = {}, by: Actor = g.owner) {
  const base = { personId, typeId: g.pt.id, coachUserId: g.coach.userId, locationId: g.locationId, payment: { type: 'free' }, ...extra };
  return {
    look: (when: object) => w.call(by, 'POST', '/appointment-series/preview', { ...base, when }),
    see: (when: object) => w.ok(by, 'POST', '/appointment-series/preview', { ...base, when }),
    book: (dates: When[], more: object = {}) => w.call(by, 'POST', '/appointment-series', { requestId: randomUUID(), everyWeeks: 1, ...base, dates, ...more }),
    made: (dates: When[], more: object = {}) => w.ok(by, 'POST', '/appointment-series', { requestId: randomUUID(), everyWeeks: 1, ...base, dates, ...more }),
  };
}
const starts = (s: { appointments: Array<{ startsAt: string; status: string }> }) => s.appointments.filter((a) => a.status === 'booked').map((a) => a.startsAt.slice(0, 16));
const kinds = (s: { appointments: Array<{ payment: { kind: string } }> }) => s.appointments.map((a) => a.payment.kind);
const scheduled = async (g: Gym) => (await rows("select count(*)::int as n from appointments where org_id = $1 and status = 'scheduled'", [g.owner.orgId]))[0].n;
const paymentsNow = async (personId: string) =>
  (
    await rows(
      `select b.pay_with, b.credit_held, b.status, i.status as invoice from appointment_bookings b join appointments a on a.id = b.appointment_id
       left join invoices i on i.id = b.invoice_id where b.person_id = $1 order by a.starts_at`,
      [personId],
    )
  ).map((r) => [r.pay_with, r.credit_held, r.invoice]);

describe('looking at the dates', () => {
  it('names what stands in the way of each: classes, appointments, leave, hours', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const [person, other] = [await g.member(), await g.member()];
    await w.addClass(g.owner, g.locationId, new Date(w.at(10, '09:30')), { coachUserId: g.coach.userId });
    await w.created(g.book(other, w.at(17, '09:00')));
    await w.ok(g.owner, 'POST', '/time-off', { requestId: randomUUID(), userId: g.coach.userId, startsOn: day(24), endsOn: day(24) });
    const s = series(g, person.personId);
    const found = await s.see({ startsOn: day(3), time: '09:00', everyWeeks: 1, end: { times: 4 } });
    expect(found.map((f: any) => [f.date, f.problems])).toEqual([
      [day(3), []],
      [day(10), [{ message: 'Alex Coach is busy with Yoga from 9:30 AM to 10:30 AM, including any time kept free around it', canAccept: false }]],
      [day(17), [{ message: 'Alex Coach is busy with Personal training from 9:00 AM to 10:00 AM, including any time kept free around it', canAccept: false }]],
      [day(24), [{ message: expect.stringMatching(/^On leave/), canAccept: true }]],
    ]);
    const night = await s.see({ dates: [{ date: day(3), time: '22:00' }, { date: day(3), time: '22:30' }, { date: day(-1), time: '09:00' }] });
    expect(night.map((f: any) => f.problems.map((p: any) => p.message))).toEqual([
      ['This time has passed'],
      ['Outside their hours at Main floor'],
      ['Overlaps another of these dates', 'Outside their hours at Main floor'],
    ]);
    // Looking books nothing.
    expect(await scheduled(g)).toBe(1);
  });

  it('repeats every one to four weeks, a number of times or until a date, for a year at most', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const s = series(g, (await g.member()).personId);
    const dates = async (everyWeeks: number, end: object) => (await s.see({ startsOn: day(3), time: '09:00', everyWeeks, end })).map((f: any) => f.date);
    expect(await dates(2, { times: 3 })).toEqual([day(3), day(17), day(31)]);
    expect(await dates(4, { until: day(59) })).toEqual([day(3), day(31), day(59)]);
    expect(await dates(1, { until: day(16) })).toEqual([day(3), day(10)]);
    const refused = async (everyWeeks: number, end: object) => (await s.look({ startsOn: day(3), time: '09:00', everyWeeks, end })).statusCode;
    expect(await dates(1, { times: 52 })).toHaveLength(52);
    expect(await refused(1, { until: day(500) })).toBe(400);
    expect(await refused(2, { times: 40 })).toBe(400);
    expect(await refused(1, { until: day(2) })).toBe(400);
    expect(await refused(5, { times: 2 })).toBe(400);
  });

  it('keeps the time on the clock when the clocks change, and says so when it does not exist or comes twice', async () => {
    /** The next date on which the clocks somewhere skip or repeat a time, far enough from today and from the end of a series. */
    const change = (kind: 'skipped' | 'twice'): { zone: string; date: string; time: string } => {
      for (const [zone, time] of [['America/New_York', kind === 'skipped' ? '02:30' : '01:30'], ['Australia/Sydney', '02:30']] as const) {
        for (let n = 9; n < 340; n++) {
          const date = day(n);
          const at = zonedTimeToUtc(date, time, zone);
          if (kind === 'skipped' ? localTime(at, zone) !== time : localTime(new Date(at.getTime() + 3_600_000), zone) === time) return { zone, date, time };
        }
      }
      throw new Error('No clock change found');
    };
    for (const kind of ['skipped', 'twice'] as const) {
      const { zone, date, time } = change(kind);
      const g = await w.gym({ priceAmount: 0 }, zone);
      const s = series(g, (await g.member()).personId);
      const found = await s.see({ startsOn: addDays(date, -7), time, everyWeeks: 1, end: { times: 3 } });
      const outside = ['Outside their hours at Main floor'];
      expect(found.map((f: any) => f.note !== null)).toEqual([false, true, false]);
      expect(found[1].note).toMatch(kind === 'skipped' ? /skip 2:30 AM that day, so it starts at 3:00 AM/ : /twice that day\. This is the first time/);
      const made = await s.made(found.map((f: any) => ({ date: f.date, time: f.time, accept: outside })));
      const local = made.appointments.map((a: any) => localTime(new Date(a.startsAt), zone));
      expect(local).toEqual([time, kind === 'skipped' ? '03:00' : time, time]);
      expect(made.appointments.map((a: any) => localDate(new Date(a.startsAt), zone))).toEqual([addDays(date, -7), date, addDays(date, 7)]);
      const [first, second, third] = made.appointments.map((a: any) => Date.parse(a.startsAt));
      expect(third - first).toBe(14 * DAY_MS + (kind === 'skipped' ? -1 : 1) * 3_600_000);
      expect(second - first).toBe(7 * DAY_MS - (kind === 'skipped' ? 30 * 60_000 : 0));
    }
  });
});

describe('booking a series', () => {
  it('books every date as an appointment of its own, that knows it repeats', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const person = await g.member();
    const made = await series(g, person.personId).made(weekly(3, 4), { everyWeeks: 1 });
    expect(starts(made)).toEqual([3, 10, 17, 24].map((n) => w.at(n, '09:00').slice(0, 16)));
    expect(made.appointments[0].series).toEqual({ id: made.id, everyWeeks: 1, remaining: 4 });
    const [one] = await w.ok(g.owner, 'GET', `/appointments?from=${w.at(10, '00:00')}&to=${w.at(11, '00:00')}`);
    expect(one.clients[0].series).toMatchObject({ id: made.id });
    // The member sees it, and changes one as ever.
    const mine = await w.created(w.my(person, 'GET', '/appointments'));
    expect(mine.map((a: any) => a.series.remaining)).toEqual([4, 4, 4, 4]);
    await w.created(w.my(person, 'DELETE', `/appointments/${mine[1].id}`));
    await w.created(w.my(person, 'POST', `/appointments/${mine[0].id}/reschedule`, { coachUserId: g.coach.userId, locationId: g.locationId, startsAt: w.at(4, '11:00') }));
    expect((await w.created(w.my(person, 'GET', '/appointments'))).map((a: any) => [a.startsAt.slice(0, 16), a.series.remaining])).toEqual([
      [w.at(4, '11:00').slice(0, 16), 3],
      [w.at(17, '09:00').slice(0, 16), 3],
      [w.at(24, '09:00').slice(0, 16), 3],
    ]);
  });

  it('books nothing when a date has a problem nobody has agreed to', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const [person, other] = [await g.member(), await g.member()];
    const s = series(g, person.personId);
    const dates = weekly(3, 5);
    expect((await s.see({ dates })).flatMap((f: any) => f.problems)).toEqual([]);
    // Meanwhile a colleague books one of them, and the coach goes on leave on another.
    await w.created(g.book(other, w.at(10, '09:00')));
    await w.ok(g.owner, 'POST', '/time-off', { requestId: randomUUID(), userId: g.coach.userId, startsOn: day(17), endsOn: day(17) });
    const refused = await s.book(dates);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'dates_changed', message: expect.stringMatching(/^Nothing was changed.*Alex Coach is busy with Personal training.*On leave/s) });
    expect(await scheduled(g)).toBe(1);

    const found = await s.see({ dates });
    const [leave] = found[2].problems;
    expect(leave.canAccept).toBe(true);
    // Agreeing to one problem is not agreeing to another, and a coach is never in two places.
    expect((await s.book([{ ...dates[2]!, accept: ['Outside their hours at Main floor'] }])).statusCode).toBe(409);
    expect((await s.book([{ ...dates[1]!, accept: [found[1].problems[0].message] }])).statusCode).toBe(409);
    // Skip one, move another to a different time, and keep the one on leave on purpose.
    const made = await s.made([dates[0]!, { ...dates[1]!, time: '11:00' }, { ...dates[2]!, accept: [leave.message] }]);
    expect(starts(made)).toEqual([w.at(3, '09:00'), w.at(10, '11:00'), w.at(17, '09:00')].map((s) => s.slice(0, 16)));
  });

  it('names a few dates and counts the rest', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const s = series(g, (await g.member()).personId);
    expect((await s.book(weekly(3, 5, '22:00'))).json().error.message).toContain('And 2 more. Look at the dates again.');
  });

  it('happens once however often a request is sent', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const person = await g.member();
    const requestId = randomUUID();
    const s = series(g, person.personId);
    const sent = await Promise.all([1, 2, 3].map(() => s.book(weekly(3, 6), { requestId })));
    expect(sent.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(sent.map((r) => r.json().id)).size).toBe(1);
    expect((await s.book(weekly(3, 6), { requestId })).json().id).toBe(sent[0]!.json().id);
    for (const reply of [s.book(weekly(3, 5), { requestId }), s.book(weekly(4, 6), { requestId }), s.book(weekly(3, 6), { requestId, payment: { type: 'later' } })]) {
      expect(await w.refusal(reply)).toEqual([409, 'already_sent']);
    }
    // Dates that are taken by now, by the first request itself, can be accepted without that being another request.
    expect((await s.book(weekly(3, 6).map((d) => ({ ...d, accept: ['Busy'] })), { requestId })).statusCode).toBe(201);
    expect(await scheduled(g)).toBe(6);
    expect((await w.events(g.owner.orgId, 'appointment_series.')).length).toBe(1);
    const second = await g.addCoach('Bea Coach');
    const other = series(g, (await g.member()).personId, { coachUserId: second.userId });
    expect((await other.book(weekly(3, 2), { requestId })).statusCode).toBe(409);
  });

  it('never gives a time away twice, to series, single bookings and classes that ask at once', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const people = await Promise.all([1, 2, 3].map(() => g.member()));
    const answers = await Promise.all([
      ...people.map((p) => series(g, p.personId).book(weekly(3, 8))),
      // This one crosses the others from the other end.
      series(g, people[0]!.personId).book(weekly(3, 8, '09:30').reverse()),
      g.book(people[1]!, w.at(31, '09:00')),
      w.call(g.owner, 'POST', '/class-sessions', { locationId: g.locationId, name: 'Yoga', startsAt: w.at(38, '09:00'), durationMinutes: 60, capacity: 5, coachUserId: g.coach.userId }),
    ]);
    expect(answers.every((r) => [200, 201, 409].includes(r.statusCode)), answers.map((r) => r.body.slice(0, 200)).join('\n')).toBe(true);
    // Each series is there with all of its dates or not at all.
    expect(answers.slice(0, 4).filter((r) => r.statusCode === 201).length).toBeLessThanOrEqual(1);
    const clashes = await rows(
      `select 1 from appointments a join (select id, blocked_from as f, blocked_to as t from appointments where org_id = $1 and status = 'scheduled'
         union all select id, starts_at, ends_at from class_sessions where org_id = $1 and status = 'scheduled') b on a.id <> b.id and a.blocked_from < b.t and b.f < a.blocked_to
       where a.org_id = $1 and a.status = 'scheduled'`,
      [g.owner.orgId],
    );
    expect(clashes).toEqual([]);
  });

  it('joins shared appointments while there is room', async () => {
    const g = await w.gym({ priceAmount: 0, capacity: 2 });
    const [a, b, c] = [await g.member(), await g.member(), await g.member()];
    await series(g, a.personId).made(weekly(3, 3));
    await w.created(g.book(b, w.at(10, '09:00')));
    const found = await series(g, c.personId).see({ dates: weekly(3, 3) });
    expect(found.map((f: any) => f.problems.map((p: any) => p.message))).toEqual([[], ['This appointment is full'], []]);
    expect((await series(g, b.personId).see({ dates: weekly(3, 2) }))[1].problems).toEqual([{ message: 'Already booked into this appointment', canAccept: false }]);
    await series(g, c.personId).made([weekly(3, 3)[0]!, weekly(3, 3)[2]!]);
    expect(await scheduled(g)).toBe(3);
    // Of two, one leaving with all of theirs leaves the other where they are.
    const [mine] = await w.created(w.my(c, 'GET', '/appointments'));
    await w.ok(g.owner, 'POST', `/appointment-bookings/${mine.id}/series/cancel`, { scope: 'all' });
    expect(await scheduled(g)).toBe(3);
  });

  it('needs signed documents unless staff set them aside, an active type and coach, and a price to charge', async () => {
    const g = await w.gym({ priceAmount: null });
    await w.ok(g.owner, 'POST', '/documents', { name: 'Liability waiver', body: 'I accept the risks.', required: true });
    const person = await g.member();
    const s = series(g, person.personId);
    expect(await w.refusal(s.book(weekly(3, 2)))).toEqual([403, 'waiver_required']);
    await s.made(weekly(3, 2), { override: true });
    expect((await series(g, person.personId, { payment: { type: 'later' } }).look({ dates: weekly(3, 2) })).json().error.message).toContain('can only be booked with a membership or pack');
    await w.makeCoach(g.owner, g.coach, 'Alex Coach', { active: false });
    expect((await s.look({ dates: weekly(3, 2) })).json().error.message).toBe('Choose a coach who is active');
    await w.ok(g.owner, 'PATCH', `/appointment-types/${g.pt.id}`, { active: false });
    expect((await s.look({ dates: weekly(3, 2) })).statusCode).toBe(409);
  });
});

describe('paying with a plan', () => {
  const plan = { payment: { type: 'plan' } };

  it('takes the credits there are, shows the dates they do not reach, and pays for those once there are more', async () => {
    const g = await w.gym({ priceAmount: null });
    const person = await g.member();
    const pack = await g.sell(person.personId, 3);
    const s = series(g, person.personId, plan);
    const dates = weekly(3, 5);
    const found = await s.see({ dates });
    expect(found.map((f: any) => f.payment)).toEqual([...Array(3).fill('One credit from 3 sessions'), null, null]);
    expect(found[3].problems).toEqual([{ message: expect.stringMatching(/^3 sessions has no credits left\./), canAccept: true }]);
    expect(await w.refusal(s.book(dates))).toEqual([409, 'dates_changed']);
    expect(await w.credits(pack)).toBe(3);

    const accept = found[3].problems.map((p: any) => p.message);
    const made = await s.made(dates.map((d) => ({ ...d, accept })));
    expect(kinds(made)).toEqual(['credit', 'credit', 'credit', 'uncovered', 'uncovered']);
    expect(made.appointments[3].payment.problem).toMatch(/no credits left/);
    expect(await w.credits(pack)).toBe(0);
    await h.runJob('appointments.pay');
    expect((await paymentsNow(person.personId)).filter(([payWith]) => payWith === 'plan')).toHaveLength(2);

    // One credit goes to the next date that needs it, once, even when the job runs twice at a time.
    const more = await g.sell(person.personId, 1);
    await Promise.all([h.runJob('appointments.pay'), h.runJob('appointments.pay')]);
    expect(await w.credits(more)).toBe(0);
    expect(await paymentsNow(person.personId)).toEqual([[null, true, null], [null, true, null], [null, true, null], [null, true, null], ['plan', false, null]]);
    expect(h.errors).toEqual([]);
  });

  it('that has yet to renew is no problem, and pays once it has', async () => {
    const g = await w.gym({ priceAmount: null });
    const person = await g.member();
    await g.sell(person.personId, null);
    const s = series(g, person.personId, plan);
    const found = await s.see({ dates: weekly(3, 6) });
    expect(found.flatMap((f: any) => f.problems)).toEqual([]);
    expect([found[0].payment, found[5].payment]).toEqual(['Covered by Coached', 'Coached, once it has renewed']);
    const made = await s.made(weekly(3, 6));
    expect(made.appointments[0].payment.kind).toBe('membership');
    expect(made.appointments[5].payment).toMatchObject({ kind: 'planned', planName: 'Coached' });
    await h.runJob('appointments.pay');
    expect((await paymentsNow(person.personId))[5]).toEqual(['plan', false, null]);
    await h.runJob('billing.renewals', later(32));
    await h.runJob('appointments.pay', later(32));
    expect((await paymentsNow(person.personId))[5]).toEqual([null, false, null]);
  });

  it('is judged for each client by their own plan when a calendar shows several', async () => {
    const g = await w.gym({ priceAmount: null });
    const [packed, unlimited, none] = [await g.member(), await g.member(), await g.member()];
    await g.sell(packed.personId, 1);
    await g.sell(unlimited.personId, null);
    for (const [person, time] of [[packed, '09:00'], [unlimited, '11:00'], [none, '13:00']] as const) {
      const s = series(g, person.personId, plan);
      const found = await s.see({ dates: weekly(3, 6, time) });
      await s.made(found.map((f: any) => ({ date: f.date, time: f.time, accept: f.problems.map((p: any) => p.message) })));
    }
    const last = await w.ok(g.owner, 'GET', `/appointments?from=${w.at(38, '00:00')}&to=${w.at(39, '00:00')}`);
    expect(last.map((a: any) => [a.clients[0].person.id, a.clients[0].payment])).toEqual([
      [packed.personId, expect.objectContaining({ kind: 'uncovered', problem: expect.stringMatching(/^1 sessions? has no credits left/) })],
      [unlimited.personId, expect.objectContaining({ kind: 'planned', planName: 'Coached' })],
      [none.personId, expect.objectContaining({ kind: 'uncovered', problem: expect.stringMatching(/^No active membership/) })],
    ]);
  });

  it('that ends is shown on the dates it no longer reaches, and the client is told a week before', async () => {
    const g = await w.gym({ priceAmount: null });
    const person = await g.member();
    const sub = await g.sell(person.personId, null);
    await series(g, person.personId, plan).made(weekly(3, 6));
    await w.ok(g.owner, 'POST', `/subscriptions/${sub}/cancel`, { when: 'period_end' });
    const all = await w.ok(g.owner, 'GET', `/people/${person.personId}/appointments`);
    expect(all[0].payment).toMatchObject({ kind: 'uncovered', problem: expect.stringMatching(/^Coached ends on .*, before this appointment\./) });
    const told = async () => (await w.mail(g.owner.orgId, person.email)).filter((s) => s.startsWith('Not covered yet'));
    await h.runJob('appointments.pay', later(20));
    expect(await told()).toHaveLength(0);
    for (let i = 0; i < 2; i++) await h.runJob('appointments.pay', later(33));
    expect(await told()).toEqual([expect.stringContaining('Not covered yet: Personal training')]);
  });

  it('is looked for again only once it may cover a date, and the client is told once for each time', async () => {
    const g = await w.gym({ priceAmount: null });
    const { orgId } = g.owner;
    const person = await g.member();
    const s = series(g, person.personId, plan);
    const accepting = async (dates: When[]) => (await s.see({ dates })).map((f: any) => ({ date: f.date, time: f.time, accept: f.problems.map((p: any) => p.message) }));
    const made = await s.made(await accepting(weekly(10, 2)));
    const told = async () => (await rows("select 1 from messages where org_id = $1 and template_key = 'appointment.uncovered'", [orgId])).length;
    const run = (days: number) => transactionsAt(h, orgId, () => h.runJob('appointments.pay', later(days)));
    expect(await run(2)).toBe(0);
    await Promise.all([run(4), run(4)]);
    expect(await told()).toBe(1);
    expect(await run(4)).toBe(0);

    // At another time it is news again.
    await w.ok(g.owner, 'POST', `/appointment-bookings/${made.appointments[0].id}/reschedule`, { coachUserId: g.coach.userId, locationId: g.locationId, startsAt: w.at(10, '14:00') });
    expect(await run(4)).toBe(1);
    expect(await told()).toBe(2);
    // One that is over and was never paid for does not come up for good, and a pack bought since still pays for it.
    expect(await run(30)).toBe(0);
    const pack = await g.sell(person.personId, 2);
    expect(await run(4)).toBe(2);
    expect(await w.credits(pack)).toBe(0);
    expect(await told()).toBe(2);
  });

  it('is not asked about while it is to renew before the date, and is once it no longer does or the days on hold reach that far', async () => {
    const g = await w.gym({ priceAmount: null });
    const { orgId } = g.owner;
    const told = async () => (await rows("select 1 from messages where org_id = $1 and template_key = 'appointment.uncovered'", [orgId])).length;
    const run = (days: number) => transactionsAt(h, orgId, () => h.runJob('appointments.pay', later(days)));
    const person = await g.member();
    const sub = await g.sell(person.personId, null);
    await series(g, person.personId, plan).made(weekly(34, 1));
    expect(await run(28)).toBe(0);
    await w.ok(g.owner, 'POST', `/subscriptions/${sub}/holds`, { requestId: randomUUID(), startsOn: day(10), endsOn: day(20), reason: 'travel', bookings: 'keep' });
    expect(await run(20)).toBe(0);
    expect(await run(28)).toBe(1);
    expect((await paymentsNow(person.personId))[0]![0]).toBeNull();
    expect(await told()).toBe(0);

    const other = await g.member();
    const ending = await g.sell(other.personId, null);
    await series(g, other.personId, plan).made(weekly(34, 1, '12:00'));
    expect(await run(28)).toBe(0);
    await w.ok(g.owner, 'POST', `/subscriptions/${ending}/cancel`, { when: 'period_end' });
    expect(await run(28)).toBe(1);
    expect(await told()).toBe(1);
  });

  it('when none does, leaves the price owed by whoever came or canceled too late, and nothing by who canceled in time', async () => {
    const g = await w.gym({ priceAmount: 5000 });
    const person = await g.member();
    const s = series(g, person.personId, plan);
    const [f] = await s.see({ dates: weekly(3, 1) });
    const accept = f.problems.map((p: any) => p.message);
    const { appointments } = await s.made(weekly(3, 6).map((d) => ({ ...d, accept })));
    // The price is the one agreed on, whatever the type costs by then.
    await w.ok(g.owner, 'PATCH', `/appointment-types/${g.pt.id}`, { priceAmount: 9900 });
    const at = (i: number, minutes: number) => w.shift(appointments[i].appointmentId, minutes);
    const act = (i: number, what: string, body: object) => w.ok(g.owner, 'POST', `/appointment-bookings/${appointments[i].id}/${what}`, body);
    const owed = async () => (await rows("select amount from invoices where person_id = $1 and status = 'open'", [person.personId])).map((r) => r.amount);

    await act(5, 'cancel', { applyPolicy: true });
    expect(await owed()).toEqual([]);
    await at(0, 100);
    const [soon] = await w.created(w.my(person, 'GET', '/appointments'));
    expect(soon.cancelNow).toBe('Its price is still to be paid.');
    // Checking in goes by the rules of every check-in.
    const checkIn = (extra: object = {}) => w.call(g.owner, 'POST', '/checkins', { personId: person.personId, appointmentId: appointments[0].appointmentId, ...extra });
    expect(await w.refusal(checkIn())).toEqual([403, 'no_membership']);
    expect(await owed()).toEqual([]);
    expect((await checkIn({ override: true, reason: 'Renews today' })).statusCode).toBe(201);
    expect(await owed()).toEqual([5000]);
    await at(1, -200);
    await act(1, 'outcome', { outcome: 'completed' });
    await at(2, -300);
    await act(2, 'outcome', { outcome: 'no_show', waive: true });
    expect(await owed()).toEqual([5000, 5000]);
    await act(2, 'outcome', { outcome: 'completed' });
    await at(3, -400);
    await act(3, 'outcome', { outcome: 'no_show' });
    await at(4, 200);
    await act(4, 'cancel', { applyPolicy: true });
    expect(await owed()).toEqual([5000, 5000, 5000, 5000, 5000]);
  });
});

describe('paying for each session', () => {
  const by = (paymentMethodId: string) => ({ payment: { type: 'method', paymentMethodId } });
  const charges = (personId: string) => rows('select p.status, p.amount from payments p join invoices i on i.id = p.invoice_id where i.person_id = $1 order by p.created_at', [personId]);

  it('charges a card for each date by itself, when canceling it begins to cost something', async () => {
    const g = await w.gym({ cancelCutoffMinutes: 2 * 1440 });
    const person = await g.member();
    const s = series(g, person.personId, by(await person.card()));
    // The first is due already; later ones are not touched.
    const dates = [{ date: day(1), time: '23:00', accept: ['Outside their hours at Main floor'] }, ...weekly(8, 3)];
    expect((await s.see({ dates })).map((f: any) => f.payment)).toEqual(['Charged now', ...Array(3).fill(expect.stringMatching(/^Charged on /))]);
    const made = await s.made(dates);
    expect(made.appointments.map((a: any) => [a.payment.kind, a.payment.chargeAt])).toEqual([
      ['paid', null],
      ['planned', w.at(6, '09:00')],
      ['planned', w.at(13, '09:00')],
      ['planned', w.at(20, '09:00')],
    ]);
    expect(await charges(person.personId)).toEqual([{ status: 'succeeded', amount: 5000 }]);
    const at = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000);
    await h.runJob('appointments.pay', at(w.at(6, '09:00'), -1));
    expect(await charges(person.personId)).toHaveLength(1);
    await Promise.all([1, 2].map(() => h.runJob('appointments.pay', at(w.at(6, '09:00'), 1))));
    expect(await charges(person.personId)).toHaveLength(2);

    // Canceling the rest costs nothing for those not charged yet, and returns what was.
    await w.ok(g.owner, 'POST', `/appointment-bookings/${made.appointments[1].id}/series/cancel`, { scope: 'following', applyPolicy: true });
    expect(await rows('select refunded_amount from payments p join invoices i on i.id = p.invoice_id where i.person_id = $1 order by p.created_at', [person.personId])).toEqual([
      { refunded_amount: 0 },
      { refunded_amount: 5000 },
    ]);
    await h.runJob('appointments.pay', later(40));
    expect(await charges(person.personId)).toHaveLength(2);
  });

  it('charges a date once even if the server is restored from a backup made before that', async () => {
    const g = await w.gym();
    const person = await g.member();
    await series(g, person.personId, by(await person.card())).made(weekly(8, 2));
    const taken = () => rows("select p.provider_payment_id as id from payments p join invoices i on i.id = p.invoice_id where i.person_id = $1 and p.status = 'succeeded'", [person.personId]);
    const restore = await backUp(h);
    await h.runJob('appointments.pay', later(8));
    const before = await taken();
    expect(before).toHaveLength(1);
    await restore();
    expect(await taken()).toEqual([]);
    await h.runJob('appointments.pay', later(8));
    expect(await taken()).toEqual(before);
  });

  it('leaves the date booked and the price owed when the card fails or is gone, and tells the client', async () => {
    const g = await w.gym();
    const person = await g.member();
    const bad = await person.card(FAKE_METHODS.decline);
    const made = await series(g, person.personId, by(bad)).made([{ date: day(1), time: '00:01', accept: ['Outside their hours at Main floor'] }, ...weekly(8, 2)]);
    expect(kinds(made)).toEqual(['unpaid', 'planned', 'planned']);
    expect(made.appointments[0].status).toBe('booked');
    expect(await w.mail(g.owner.orgId, person.email)).toContainEqual(expect.stringContaining('payment did not go through'));
    expect((await w.my(person, 'DELETE', `/payment-methods/${bad}`)).statusCode).toBe(204);
    expect(kinds(await w.ok(g.owner, 'POST', `/appointment-bookings/${made.appointments[2].id}/series/cancel`, { scope: 'following' }))).toEqual(['unpaid', 'unpaid', 'free']);
    await h.runJob('appointments.pay', later(9));
    expect((await paymentsNow(person.personId)).map(([, , invoice]) => invoice)).toEqual(['open', 'open', null]);
    expect(await charges(person.personId)).toHaveLength(1);
  });

  it('can be charged as they check in, be left to the desk, or have been paid', async () => {
    const g = await w.gym();
    const person = await g.member();
    const card = await series(g, person.personId, by(await person.card())).made(weekly(5, 1));
    const checkIn = (appointmentId: string) => w.call(g.owner, 'POST', '/checkins', { personId: person.personId, appointmentId });
    expect((await checkIn(card.appointments[0].appointmentId)).statusCode).toBe(201);
    expect(await charges(person.personId)).toEqual([{ status: 'succeeded', amount: 5000 }]);

    const desk = await series(g, person.personId, { payment: { type: 'later' } }).made(weekly(6, 2));
    expect(kinds(desk)).toEqual(['unpaid', 'unpaid']);
    // No pile of open invoices for months ahead.
    expect(await rows("select 1 from invoices where person_id = $1 and status = 'open'", [person.personId])).toEqual([]);
    expect(await w.refusal(checkIn(desk.appointments[0].appointmentId))).toEqual([403, 'past_due']);
    await h.runJob('appointments.pay', later(5.9));
    expect(await rows("select amount from invoices where person_id = $1 and status = 'open'", [person.personId])).toEqual([{ amount: 5000 }]);

    const paid = await series(g, person.personId, { payment: { type: 'manual' } }).made(weekly(7, 2));
    expect(kinds(paid)).toEqual(['paid', 'paid']);
    const seen = await series(g, person.personId, { payment: { type: 'manual' } }).see({ dates: weekly(7, 1, '15:00') });
    expect(seen[0].payment).toBe('Already paid');
  });
});

describe('changing a series', () => {
  const cancel = (g: Gym, bookingId: string, body: object, by: Actor = g.owner) => w.call(by, 'POST', `/appointment-bookings/${bookingId}/series/cancel`, body);

  it('cancels this and the following, or all that are left, with the rules of canceling one', async () => {
    const g = await w.gym({ priceAmount: null, lateCancelFeeAmount: 1500 });
    const person = await g.member();
    const pack = await g.sell(person.personId, 10);
    const made = await series(g, person.personId, { payment: { type: 'plan' } }).made(weekly(3, 6));
    const ids = made.appointments.map((a: any) => a.id);
    expect(await w.credits(pack)).toBe(4);
    const answers = await Promise.all([1, 2].map(() => cancel(g, ids[4], { scope: 'following' })));
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(starts(answers[0]!.json())).toHaveLength(4);
    expect(await w.credits(pack)).toBe(6);

    // One is over and one is too late to cancel at no cost.
    await w.shift(made.appointments[0].appointmentId, -300);
    await w.shift(made.appointments[1].appointmentId, 300);
    const done = (await cancel(g, ids[2], { scope: 'all', applyPolicy: true })).json();
    expect(done.appointments.map((a: any) => [a.status, a.late])).toEqual([['booked', false], ['canceled', true], ['canceled', false], ['canceled', false], ['canceled', false], ['canceled', false]]);
    expect(await w.credits(pack)).toBe(8);
    expect(await rows("select amount from invoices where person_id = $1 and status = 'open'", [person.personId])).toEqual([{ amount: 1500 }]);
    expect((await w.events(g.owner.orgId)).filter((t) => t === 'appointment.canceled')).toHaveLength(5);
    expect((await w.events(g.owner.orgId, 'appointment_series.canceled')).length).toBe(2);
    const single = await w.created(g.staffBook(person.personId, w.at(5, '15:00')));
    expect((await cancel(g, single.clients[0].id, { scope: 'all' })).json().error.message).toBe('This appointment does not repeat');
  });

  const mover = (g: Gym, bookingId: string, by: Actor = g.owner) => {
    const where = { coachUserId: g.coach.userId, locationId: g.locationId };
    return {
      see: (when: object, extra: object = {}) => w.ok(by, 'POST', `/appointment-bookings/${bookingId}/series/move/preview`, { ...where, when, ...extra }),
      move: (dates: object[], extra: object = {}) => w.call(by, 'POST', `/appointment-bookings/${bookingId}/series/move`, { ...where, dates, ...extra }),
    };
  };
  const agreed = (found: any[]) => found.map(({ bookingId, date, time, problems }) => ({ bookingId, date, time, accept: problems.map((p: any) => p.message) }));

  it('moves this and the following by as many days, to the new time', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const [person, other] = [await g.member(), await g.member()];
    const made = await series(g, person.personId).made(weekly(3, 5));
    const ids = made.appointments.map((a: any) => a.id);
    await w.created(g.book(other, w.at(19, '10:00')));
    const m = mover(g, ids[1]);
    const found = await m.see({ date: day(12), time: '10:00', scope: 'following' });
    expect(found.map((f: any) => [f.from.slice(0, 10), f.date, f.time, f.problems.length])).toEqual([
      [day(10), day(12), '10:00', 0],
      [day(17), day(19), '10:00', 1],
      [day(24), day(26), '10:00', 0],
      [day(31), day(33), '10:00', 0],
    ]);
    const refused = await m.move(agreed(found));
    expect(refused.json().error.code).toBe('dates_changed');
    // The one in the way gets another time, and the last stays where it is.
    const [a, b, c] = agreed(found);
    const moved = [a!, { ...b!, time: '11:30' }, c!];
    const answers = await Promise.all([m.move(moved), m.move(moved)]);
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(starts(answers[0]!.json())).toEqual([w.at(3, '09:00'), w.at(12, '10:00'), w.at(19, '11:30'), w.at(26, '10:00'), w.at(31, '09:00')].map((s) => s.slice(0, 16)));
    expect((await w.events(g.owner.orgId, 'appointment_series.rescheduled')).length).toBe(1);

    await w.ok(g.owner, 'POST', `/appointment-bookings/${ids[2]}/cancel`, {});
    expect((await m.move(moved)).json().error.message).toContain('has been canceled or has started since you looked');
  });

  it('can put every date in the place of the next one, or the one before', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const made = await series(g, (await g.member()).personId).made(weekly(10, 4));
    const m = mover(g, made.appointments[0].id);
    const go = async (to: number) => {
      const found = await m.see({ date: day(to), time: '09:00', scope: 'all' });
      expect(found.flatMap((f: any) => f.problems)).toEqual([]);
      const res = await m.move(agreed(found));
      expect(res.statusCode, res.body).toBe(200);
      return starts(res.json()).map((s) => s.slice(0, 10));
    };
    expect(await go(17)).toEqual([17, 24, 31, 38].map(day));
    expect(await go(10)).toEqual([10, 17, 24, 31].map(day));
    // Two that change places would have to pass through each other.
    const [a, b] = agreed(await m.see({ date: day(10), time: '09:00', scope: 'all' }));
    expect((await m.move([{ ...a!, date: b!.date }, { ...b!, date: a!.date }])).json().error.message).toContain('Move them in two steps');
    expect((await m.move([a!, { ...b!, date: a!.date }])).json().error.message).toContain('Overlaps another of these dates');
  });

  it('moves one person’s places out of shared appointments and into others', async () => {
    const g = await w.gym({ priceAmount: 0, capacity: 2 });
    const [a, b] = [await g.member(), await g.member()];
    const mine = await series(g, a.personId).made(weekly(3, 3));
    await series(g, b.personId).made(weekly(3, 3));
    const m = mover(g, mine.appointments[0].id);
    // A week later: into the ones they share now, which they leave at the same time, and one of their own at the end.
    const found = await m.see({ date: day(10), time: '09:00', scope: 'all' });
    expect(found.flatMap((f: any) => f.problems)).toEqual([]);
    const res = await m.move(agreed(found));
    expect(starts(res.json())).toEqual([10, 17, 24].map((n) => w.at(n, '09:00').slice(0, 16)));
    const list = await w.ok(g.owner, 'GET', `/appointments?from=${w.at(3, '00:00')}&to=${w.at(25, '00:00')}`);
    expect(list.map((x: any) => x.clients.length)).toEqual([1, 2, 2, 1]);
  });

  it('goes to another coach, who is told once, as are the one before and the client', async () => {
    const g = await w.gym({ priceAmount: 5000 });
    const bea = await g.addCoach('Bea Coach');
    const person = await g.member();
    const payment = { type: 'method', paymentMethodId: await person.card() };
    const made = await series(g, person.personId, { payment }).made(weekly(3, 4));
    const about = async () => (await w.mail(g.owner.orgId, person.email)).filter((s) => s.includes('Personal training'));
    expect(await about()).toEqual(['You are booked: Personal training']);
    const [first] = h.email.sent.filter((m) => m.input.to.address === person.email && m.input.subject === 'You are booked: Personal training');
    expect(first!.input.text.match(/^- .* at 9:00 AM$/gm)).toHaveLength(4);
    expect(first!.input.text).toContain('For each of them: Your payment method is charged $50.00, 24 hours before the appointment.');
    expect(await w.inbox(g.coach)).toEqual(['New appointments: Personal training with Mia Member']);

    const id = made.appointments[1].id;
    const found = await mover(g, id).see({ date: day(10), time: '09:00', scope: 'following' }, { coachUserId: bea.userId });
    expect((await mover(g, id).move(agreed(found), { coachUserId: bea.userId })).statusCode).toBe(200);
    expect(await about()).toEqual(['You are booked: Personal training', 'Moved: your Personal training appointments']);
    expect(await w.inbox(bea)).toEqual(['New appointments: Personal training with Mia Member']);
    expect(await w.inbox(g.coach)).toEqual(['New appointments: Personal training with Mia Member', 'Canceled: Personal training with Mia Member']);
    // Bea does this one herself, so only the client hears of it.
    await w.ok(bea, 'POST', `/appointment-bookings/${id}/series/cancel`, { scope: 'following' });
    expect((await about()).slice(2)).toEqual(['Canceled: your Personal training appointments']);
    expect(await w.inbox(bea)).toHaveLength(1);
    // Reminders are about each.
    await h.runJob('appointments.reminders', new Date(Date.parse(w.at(3, '09:00')) - 3_600_000));
    expect((await about()).filter((s) => s.startsWith('Reminder'))).toHaveLength(1);
  });

  it('tells the client nothing about dates that have changed again since', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const person = await g.member();
    const made = await series(g, person.personId).made(weekly(3, 2));
    const found = await mover(g, made.appointments[0].id).see({ date: day(4), time: '09:00', scope: 'all' });
    await mover(g, made.appointments[0].id).move(agreed(found));
    await cancel(g, made.appointments[0].id, { scope: 'all' });
    expect((await w.mail(g.owner.orgId, person.email)).filter((s) => s.includes('Personal training'))).toEqual(['Canceled: your Personal training appointments']);
  });
});

describe('who may', () => {
  it('coaches with their own appointments, money with the permission for it, and nobody at another gym', async () => {
    const g = await w.gym({ priceAmount: 5000 });
    const bea = await g.addCoach('Bea Coach');
    const desk = await addStaff(h, g.owner, 'Front desk');
    const [person, elsewhere] = [await g.member(), await w.gym()];
    const card = { payment: { type: 'method', paymentMethodId: await person.card() } };
    expect((await series(g, person.personId, {}, bea).book(weekly(3, 2))).statusCode).toBe(403);
    expect((await series(g, person.personId, {}, bea).look({ dates: weekly(3, 2) })).statusCode).toBe(403);
    expect((await series(g, person.personId, card, g.coach).book(weekly(3, 2))).statusCode).toBe(403);
    expect((await series(g, person.personId, card, g.coach).look({ dates: weekly(3, 2) })).statusCode).toBe(403);
    expect((await series(g, person.personId, {}, elsewhere.owner).book(weekly(3, 2))).statusCode).toBe(404);
    expect((await series(g, person.personId, { payment: { type: 'method', paymentMethodId: await (await g.member()).card() } }).book(weekly(3, 2))).statusCode).toBe(400);
    const own = await series(g, person.personId, {}, g.coach).made(weekly(3, 3));
    const id = own.appointments[0].id;
    const place = { coachUserId: bea.userId, locationId: g.locationId };
    const calls = [
      ['series/cancel', { scope: 'all' }],
      ['series/move/preview', { ...place, when: { date: day(4), time: '09:00', scope: 'all' } }],
      ['series/move', { ...place, dates: [{ bookingId: id, date: day(4), time: '09:00' }] }],
    ] as const;
    for (const [path, body] of calls) {
      expect((await w.call(bea, 'POST', `/appointment-bookings/${id}/${path}`, body)).statusCode, path).toBe(403);
      expect((await w.call(elsewhere.owner, 'POST', `/appointment-bookings/${id}/${path}`, body)).statusCode, path).toBe(404);
    }
    // Once one of them is with a colleague, a coach cannot change them all.
    await w.ok(g.owner, 'POST', `/appointment-bookings/${own.appointments[1].id}/reschedule`, { ...place, startsAt: w.at(10, '09:00') });
    expect((await w.call(g.coach, 'POST', `/appointment-bookings/${id}/series/cancel`, { scope: 'all' })).statusCode).toBe(403);
    expect((await w.ok(desk, 'POST', `/appointment-bookings/${id}/series/cancel`, { scope: 'all' })).appointments.every((a: any) => a.status === 'canceled')).toBe(true);
  });

  it('a guardian sees and cancels one of a child’s, is written to about it, and the payer’s card pays', async () => {
    const g = await w.gym();
    const [pat, stranger] = [await g.member(), await addMemberWithAccount(h, g.owner.orgId)];
    const family = await w.ok(g.owner, 'POST', '/families', { personId: pat.personId, role: 'guardian', with: { role: 'child', newPerson: { firstName: 'Kim', lastName: 'Lee' } } });
    const kim = family.people.find((p: any) => p.role === 'child').personId as string;
    await w.ok(g.owner, 'PUT', `/families/${family.id}/payer`, { payerId: pat.personId });
    const made = await series(g, kim, { payment: { type: 'method', paymentMethodId: await pat.card() } }).made(weekly(3, 3));
    expect(kinds(made)).toEqual(['planned', 'planned', 'planned']);
    expect(await w.mail(g.owner.orgId, pat.email)).toEqual(['Kim: You are booked: Personal training']);

    const as = (who: Actor, method: 'GET' | 'DELETE', path: string) =>
      h.app.inject({ method, url: `/v1/my/orgs/${g.owner.orgId}${path}`, headers: { ...who.headers, 'x-person-id': kim } });
    expect((await as(stranger, 'GET', '/appointments')).statusCode).toBeGreaterThanOrEqual(403);
    expect((await as(pat, 'GET', '/appointments')).json().map((a: any) => a.series.remaining)).toEqual([3, 3, 3]);
    expect(await w.created(w.my(pat, 'GET', '/appointments'))).toEqual([]);
    expect((await as(pat, 'DELETE', `/appointments/${made.appointments[2].id}`)).statusCode).toBe(200);
    await h.runJob('appointments.pay', later(2.9));
    expect(await rows('select payer_id, status from invoices where person_id = $1', [kim])).toEqual([{ payer_id: pat.personId, status: 'paid' }]);
    // Out of the family, nothing more is charged to somebody who no longer pays.
    await w.ok(g.owner, 'DELETE', `/families/${family.id}/members/${kim}`);
    await h.runJob('appointments.pay', later(9.9));
    expect(await rows('select payer_id, status from invoices where person_id = $1 order by created_at', [kim])).toEqual([
      { payer_id: pat.personId, status: 'paid' },
      { payer_id: null, status: 'open' },
    ]);
  });
});
