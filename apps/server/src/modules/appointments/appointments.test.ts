import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { weekdayOf } from '../../lib/time.js';
import { addStaff, harnessForFile } from '../../test/harness.js';
import { appointmentWorld } from '../../test/appointments.js';

const h = harnessForFile();
const w = appointmentWorld(h);

const statusOf = async (bookingId: string) => (await h.db.pool.query('select status from appointment_bookings where id = $1', [bookingId])).rows[0].status;

describe('appointment types', () => {
  it('are made and changed by whoever manages the schedule, with names that differ', async () => {
    const g = await w.gym();
    expect(await w.refusal(w.call(g.coach, 'POST', '/appointment-types', { name: 'Other', durationMinutes: 30, priceAmount: 0 }))).toEqual([403, 'forbidden']);
    expect((await w.call(g.owner, 'POST', '/appointment-types', { name: 'personal TRAINING', durationMinutes: 30, priceAmount: 0 })).json().error.message).toBe(
      'There is already an appointment type with this name',
    );
    const other = await w.gym();
    for (const bad of [{ coachUserIds: [other.coach.userId] }, { locationIds: [other.locationId] }, { taxRateId: randomUUID() }, { coachUserIds: [] }]) {
      expect((await w.call(g.owner, 'PATCH', `/appointment-types/${g.pt.id}`, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await w.call(g.owner, 'PATCH', `/appointment-types/${other.pt.id}`, { name: 'Taken over' })).statusCode).toBe(404);
    const tax = await w.ok(g.owner, 'POST', '/tax-rates', { name: 'VAT', percentage: 10, inclusive: false });
    expect(await w.ok(g.owner, 'PATCH', `/appointment-types/${g.pt.id}`, { taxRateId: tax.id, active: false })).toMatchObject({ priceAmount: 5000, totalAmount: 5500, active: false });
    expect((await w.call(g.owner, 'PATCH', `/tax-rates/${tax.id}`, { active: false })).json().error.message).toContain('Personal training');
  });

  it('tell members who offers them, where, what they cost and what canceling costs', async () => {
    const g = await w.gym({ lateCancelFeeAmount: 1500, noShowFeeAmount: 1500 });
    const second = await g.addCoach('Bea Coach');
    await g.addType({ name: 'Free consult', priceAmount: 0, coachUserIds: [second.userId] });
    // Its only coach has not given any hours, so nobody could book it.
    const idle = await addStaff(h, g.owner, 'Coach');
    await w.makeCoach(g.owner, idle, 'Cal Coach');
    await g.addType({ name: 'Rehab', coachUserIds: [idle.userId] });
    const member = await g.member();
    const types = await w.created(w.my(member, 'GET', '/appointment-types'));
    expect(types.map((t: any) => [t.name, t.totalAmount, t.coaches.map((c: any) => c.name)])).toEqual([
      ['Free consult', 0, ['Bea Coach']],
      ['Personal training', 5000, ['Alex Coach', 'Bea Coach']],
    ]);
    expect(types[0].terms).toBe('You can cancel at no cost until it starts.');
    expect(types[1].terms).toBe(
      'You can move or cancel it at no cost up to 24 hours before. After that, or if you do not come, the credit or payment is not returned and there is a fee of $15.00.',
    );
    expect(types[1]).toMatchObject({ coveredBy: null, uncovered: expect.stringContaining('No active membership') });
    await g.sell(member.personId, 10);
    expect((await w.created(w.my(member, 'GET', '/appointment-types')))[1].coveredBy).toMatchObject({ planName: '10 sessions', usesCredit: true });
  });
});

describe('free times', () => {
  it('leave out classes, appointments with their buffers, and leave, and keep to notice and horizon', async () => {
    const g = await w.gym({ bufferBeforeMinutes: 15, bufferAfterMinutes: 30, startEveryMinutes: 30, priceAmount: 0, bookingHorizonDays: 5 });
    const day = w.at(3, '00:00').slice(0, 10);
    await w.ok(g.coach, 'PUT', `/coaches/${g.coach.userId}/hours`, { weekly: [{ locationId: g.locationId, weekday: weekdayOf(day), startTime: '08:00', endTime: '17:00' }] });
    await w.addClass(g.owner, g.locationId, new Date(w.at(3, '10:00')), { coachUserId: g.coach.userId });
    const member = await g.member();
    await w.created(g.book(member, w.at(3, '13:30')));
    const times = async () => (await g.slots(w.at(3, '00:00'), w.at(4, '00:00'))).map((s) => s.slice(11, 16));
    // Class 10 to 11; appointment 13:30 to 14:30, blocked from 13:15 to 15:00. Every new one needs its own buffers on top. The buffer before the first one may lie outside working hours.
    expect(await times()).toEqual(['08:00', '08:30', '11:30', '15:30', '16:00']);
    await w.ok(g.owner, 'POST', '/time-off', { requestId: randomUUID(), userId: g.coach.userId, startsOn: day, endsOn: day, startTime: '14:00' });
    expect(await times()).toEqual(['08:00', '08:30', '11:30']);
    expect(await g.slots(w.at(6, '00:00'), w.at(12, '00:00'))).toEqual([]);
    expect((await w.call(g.owner, 'GET', `/appointment-types/${g.pt.id}/slots?from=${w.at(0, '00:00')}&to=${w.at(32, '00:00')}`)).statusCode).toBe(400);

    await w.ok(g.owner, 'PATCH', `/appointment-types/${g.pt.id}`, { minNoticeMinutes: 7 * 1440 });
    expect(await times()).toEqual([]);
    expect(await w.refusal(g.book(member, w.at(3, '08:00')))).toEqual([409, 'slot_taken']);
  });

  it('leave out recurring classes further ahead than sessions exist for', async () => {
    const g = await w.gym({ priceAmount: 0, bookingHorizonDays: 90 });
    const startsOn = w.at(1, '00:00').slice(0, 10);
    await w.ok(g.owner, 'POST', '/class-series', { locationId: g.locationId, name: 'Early', weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '07:00', durationMinutes: 60, capacity: 5, startsOn, coachUserId: g.coach.userId });
    const times = (await g.slots(w.at(60, '06:00'), w.at(60, '09:00'))).map((s) => s.slice(11, 16));
    expect(times).toEqual(['06:00', '08:00', '08:30']);
  });
});

describe('booking', () => {
  it('gives the last place to one of several who ask at once', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const members = await Promise.all([1, 2, 3, 4, 5].map(() => g.member()));
    const answers = await Promise.all(members.map((m) => w.refusal(g.book(m, w.at(3, '09:00')))));
    expect(answers.filter(([status]) => status === 201)).toHaveLength(1);
    expect(answers.filter(([status, code]) => status === 409 && code === 'slot_taken')).toHaveLength(4);
    expect(await w.ok(g.owner, 'GET', `/appointments?from=${w.at(3, '00:00')}&to=${w.at(4, '00:00')}`)).toHaveLength(1);
  });

  it('never puts a coach in two places, whoever asks and for whatever', async () => {
    const g = await w.gym({ priceAmount: 0, bufferAfterMinutes: 15 });
    const intro = await g.addType({ name: 'Intro', durationMinutes: 30, priceAmount: 0 });
    const [a, b] = [await g.member(), await g.member()];
    const cls = (time: string) =>
      w.call(g.owner, 'POST', '/class-sessions', { locationId: g.locationId, name: 'Yoga', startsAt: w.at(3, time), durationMinutes: 60, capacity: 10, coachUserId: g.coach.userId });
    for (let round = 0; round < 4; round++) {
      const hour = 7 + round * 3;
      const at = (minutes: number) => w.at(3, `${String(hour + Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
      await Promise.all([
        g.book(a, at(0)),
        g.book(b, at(30), undefined, { typeId: intro.id }),
        g.staffBook(a.personId, at(60), { override: true }),
        cls(at(30).slice(11, 16)),
        cls(at(60).slice(11, 16)),
      ]);
    }
    const { rows } = await h.db.pool.query(
      `select blocked_from as f, blocked_to as t from appointments where coach_user_id = $1 and status = 'scheduled'
       union all select starts_at, ends_at from class_sessions where coach_user_id = $1 and status = 'scheduled' order by 1`,
      [g.coach.userId],
    );
    expect(rows.length).toBeGreaterThanOrEqual(4);
    // Two classes may clash, which staff are warned of; an appointment never does.
    const { rows: clashes } = await h.db.pool.query(
      `select 1 from appointments a join class_sessions s on s.coach_user_id = a.coach_user_id and s.status = 'scheduled' and s.starts_at < a.blocked_to and s.ends_at > a.blocked_from
       where a.coach_user_id = $1 and a.status = 'scheduled'`,
      [g.coach.userId],
    );
    expect(clashes).toEqual([]);
    const { rows: overlaps } = await h.db.pool.query(
      `select 1 from appointments a join appointments b on a.id < b.id and a.coach_user_id = b.coach_user_id and a.blocked_from < b.blocked_to and b.blocked_from < a.blocked_to
       where a.coach_user_id = $1 and a.status = 'scheduled' and b.status = 'scheduled'`,
      [g.coach.userId],
    );
    expect(overlaps).toEqual([]);
  });

  it('books once however often a request is sent', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const [member, other] = [await g.member(), await g.member()];
    const requestId = randomUUID();
    const sent = await Promise.all([1, 2, 3].map(() => g.book(member, w.at(3, '09:00'), undefined, { requestId })));
    expect(sent.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(sent.map((r) => r.json().id)).size).toBe(1);
    expect(await w.events(g.owner.orgId)).toEqual(['appointment.booked']);
    expect((await g.book(other, w.at(3, '11:00'), undefined, { requestId })).statusCode).toBe(409);
  });

  it('says so when a request is repeated with something else in it, also once the appointment has moved', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const [member, other] = [await g.member(), await g.member()];
    const bea = await g.addCoach('Bea Coach');
    const requestId = randomUUID();
    const online = await w.created(g.book(member, w.at(3, '09:00'), undefined, { requestId }));
    const again = (startsAt = w.at(3, '09:00'), extra: object = {}) => g.book(member, startsAt, undefined, { requestId, ...extra });
    const refused = async () => {
      for (const reply of [again(w.at(3, '10:00')), again(undefined, { coachUserId: bea.userId })]) expect(await w.refusal(reply)).toEqual([409, 'already_sent']);
    };
    await refused();
    await w.created(w.my(member, 'POST', `/appointments/${online.id}/reschedule`, { coachUserId: bea.userId, locationId: g.locationId, startsAt: w.at(4, '15:00') }));
    await refused();
    expect(await w.created(again())).toMatchObject({ id: online.id, startsAt: w.at(4, '15:00') });

    const desk = { requestId: randomUUID(), payment: { type: 'manual', note: 'cash' } };
    const made = await w.created(g.staffBook(member.personId, w.at(3, '12:00'), desk));
    for (const payment of [{ type: 'free' }, { type: 'manual', note: 'terminal' }]) {
      expect(await w.refusal(g.staffBook(member.personId, w.at(3, '12:00'), { ...desk, payment }))).toEqual([409, 'already_sent']);
    }
    expect(await w.refusal(g.staffBook(other.personId, w.at(3, '12:00'), desk))).toEqual([409, 'already_sent']);
    // Setting something aside asks for the same booking.
    expect((await w.created(g.staffBook(member.personId, w.at(3, '12:00'), { ...desk, override: true }))).id).toBe(made.id);
  });

  it('lets several people share a time when the type allows it, up to its capacity', async () => {
    const g = await w.gym({ priceAmount: 0, capacity: 2 });
    const members = await Promise.all([1, 2, 3].map(() => g.member()));
    const answers = await Promise.all(members.map((m) => w.refusal(g.book(m, w.at(3, '09:00')))));
    expect(answers.map(([status]) => status).sort()).toEqual([201, 201, 409]);
    const loser = members[answers.findIndex(([status]) => status === 409)]!;
    const winner = members[answers.findIndex(([status]) => status === 201)]!;
    const [only] = await w.ok(g.owner, 'GET', `/appointments?from=${w.at(3, '00:00')}&to=${w.at(4, '00:00')}`);
    expect(only.clients).toHaveLength(2);
    const [mine] = await w.created(w.my(winner, 'GET', '/appointments'));
    expect(await w.refusal(g.book(winner, w.at(3, '09:00')))).toEqual([409, 'already_booked']);

    // Leaving makes room again and the other person stays.
    await w.created(w.my(winner, 'DELETE', `/appointments/${mine.id}`));
    expect((await g.book(loser, w.at(3, '09:00'))).statusCode).toBe(201);
    expect(await w.ok(g.owner, 'GET', `/appointments/${only.id}`)).toMatchObject({ status: 'scheduled', clients: expect.arrayContaining([expect.objectContaining({ status: 'canceled' })]) });
  });

  it('needs signed documents, and an offered time, unless staff set them aside', async () => {
    const g = await w.gym({ priceAmount: 0 });
    await w.ok(g.owner, 'POST', '/documents', { name: 'Liability waiver', body: 'I accept the risks.', required: true });
    const member = await g.member();
    expect(await w.refusal(g.book(member, w.at(3, '09:00')))).toEqual([403, 'waiver_required']);
    expect(await w.refusal(g.staffBook(member.personId, w.at(3, '09:00')))).toEqual([403, 'waiver_required']);
    await h.db.pool.query('update documents set required = false where org_id = $1', [g.owner.orgId]);
    expect(await w.refusal(g.book(member, w.at(3, '09:10')))).toEqual([409, 'slot_taken']);
    // Staff may take any time the coach is free, and one outside their hours on purpose.
    await w.created(g.staffBook(member.personId, w.at(3, '09:10')));
    const night = await g.staffBook(member.personId, w.at(3, '22:00'));
    expect(night.json().error).toEqual({ code: 'coach_issues', message: 'Alex Coach: Outside their hours at Main floor' });
    const booked = await w.created(g.staffBook(member.personId, w.at(3, '22:00'), { override: true }));
    expect(booked.issues).toEqual(['Outside their hours at Main floor']);
    const busy = await g.staffBook(member.personId, w.at(3, '09:40'), { override: true });
    expect(busy.json().error).toEqual({ code: 'slot_taken', message: 'Alex Coach is busy with Personal training from 9:10 AM to 10:10 AM, including any time kept free around it' });
  });

  it('keeps to who offers a type and where', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const second = await g.addCoach('Bea Coach');
    await w.ok(g.owner, 'PATCH', `/appointment-types/${g.pt.id}`, { coachUserIds: [second.userId] });
    const member = await g.member();
    expect(await w.refusal(g.book(member, w.at(3, '09:00')))).toEqual([409, 'slot_taken']);
    expect((await g.staffBook(member.personId, w.at(3, '09:00'))).json().error.message).toBe('Alex Coach: Does not offer Personal training');
    expect((await g.book(member, w.at(3, '09:00'), undefined, { coachUserId: second.userId })).statusCode).toBe(201);
  });
});

describe('permissions', () => {
  it('give coaches their own appointments, the front desk everyone’s, and members only theirs', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const colleague = await g.addCoach('Bea Coach');
    const desk = await addStaff(h, g.owner, 'Front desk');
    const [member, stranger, elsewhere] = [await g.member(), await g.member(), await w.gym({ priceAmount: 0 })];
    const booking = await w.created(g.book(member, w.at(3, '09:00')));
    const id = booking.appointmentId;
    const range = `from=${w.at(3, '00:00')}&to=${w.at(4, '00:00')}`;

    expect(await w.ok(g.coach, 'GET', `/appointments?${range}`)).toHaveLength(1);
    expect(await w.ok(colleague, 'GET', `/appointments?${range}`)).toHaveLength(0);
    expect(await w.ok(desk, 'GET', `/appointments?${range}`)).toHaveLength(1);
    expect((await w.call(colleague, 'GET', `/appointments?${range}&coachUserId=${g.coach.userId}`)).statusCode).toBe(403);
    const elsewherePlace = { coachUserId: colleague.userId, locationId: g.locationId, startsAt: w.at(3, '12:00') };
    for (const [method, path, body] of [
      ['GET', `/appointments/${id}`],
      ['POST', `/appointments/${id}/move`, elsewherePlace],
      ['POST', `/appointments/${id}/cancel`],
      ['POST', `/appointment-bookings/${booking.id}/cancel`, {}],
      ['POST', `/appointment-bookings/${booking.id}/reschedule`, elsewherePlace],
      ['POST', `/appointment-bookings/${booking.id}/outcome`, { outcome: 'no_show' }],
    ] as const) {
      expect((await w.call(colleague, method, path, body)).statusCode, path).toBe(403);
      expect((await w.call(elsewhere.owner, method, path, body)).statusCode, path).toBe(404);
    }
    expect((await g.staffBook(member.personId, w.at(3, '12:00'), {}, colleague)).statusCode).toBe(403);
    expect((await g.staffBook(member.personId, w.at(3, '12:00'), {}, g.coach)).statusCode).toBe(201);
    // A coach cannot push work onto somebody else.
    expect((await w.call(g.coach, 'POST', `/appointments/${id}/move`, elsewherePlace)).statusCode).toBe(403);

    expect(await w.created(w.my(stranger, 'GET', '/appointments'))).toEqual([]);
    expect((await w.my(stranger, 'DELETE', `/appointments/${booking.id}`)).statusCode).toBe(404);
    expect((await w.my(stranger, 'POST', `/appointments/${booking.id}/reschedule`, { ...elsewherePlace, coachUserId: g.coach.userId })).statusCode).toBe(404);
    expect((await w.my(stranger, 'GET', `/appointment-types/${g.pt.id}/slots?${range}&moving=${booking.id}`)).statusCode).toBe(404);
    expect(await statusOf(booking.id)).toBe('booked');
    expect((await w.call(member as never, 'GET', `/appointments/${id}`)).statusCode).toBe(404);
  });

  it('keep notes about a client to whoever wrote them, even from the owner', async () => {
    const g = await w.gym();
    const colleague = await g.addCoach('Bea Coach');
    const member = await g.member();
    const path = `/people/${member.personId}/client-notes`;
    const requestId = randomUUID();
    const note = await w.ok(g.coach, 'POST', path, { requestId, body: 'Left knee: no jumping' });
    expect((await w.ok(g.coach, 'POST', path, { requestId, body: 'Left knee: no jumping' })).id).toBe(note.id);
    expect(await w.refusal(w.call(g.coach, 'POST', path, { requestId, body: 'Right knee' }))).toEqual([409, 'already_sent']);
    expect(await w.ok(g.coach, 'GET', path)).toHaveLength(1);
    for (const other of [colleague, g.owner]) {
      expect(await w.ok(other, 'GET', path)).toEqual([]);
      expect((await w.call(other, 'PATCH', `${path}/${note.id}`, { body: 'Mine now' })).statusCode).toBe(404);
      expect((await w.call(other, 'DELETE', `${path}/${note.id}`)).statusCode).toBe(404);
      expect((await w.call(other, 'POST', path, { requestId, body: 'x' })).statusCode).toBe(409);
    }
    expect((await w.ok(g.coach, 'PATCH', `${path}/${note.id}`, { body: 'Knee is fine again' })).body).toBe('Knee is fine again');
    // What was first written counts, not what it says by now.
    expect(await w.ok(g.coach, 'POST', path, { requestId, body: 'Left knee: no jumping' })).toMatchObject({ id: note.id, body: 'Knee is fine again' });
    expect(await w.refusal(w.call(g.coach, 'POST', path, { requestId, body: 'Knee is fine again' }))).toEqual([409, 'already_sent']);
    await w.ok(g.coach, 'DELETE', `${path}/${note.id}`);
    expect(await w.ok(g.coach, 'GET', path)).toEqual([]);
  });
});

describe('the rest of a coach’s calendar', () => {
  it('makes no room for a class on an appointment, not even on purpose', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const member = await g.member();
    await w.created(g.book(member, w.at(3, '09:00')));
    const startsAt = new Date(w.at(3, '09:30'));
    const body = { locationId: g.locationId, name: 'Yoga', startsAt: startsAt.toISOString(), durationMinutes: 60, capacity: 10 };
    const refused = await w.call(g.owner, 'POST', '/class-sessions', { ...body, coachUserId: g.coach.userId });
    expect(refused.json().error).toMatchObject({ code: 'coach_booked', message: expect.stringContaining('Alex Coach has an appointment then: Personal training') });
    const session = await w.addClass(g.owner, g.locationId, startsAt);
    expect(await w.refusal(w.call(g.owner, 'PUT', `/class-sessions/${session}/coaches`, { coachUserId: g.coach.userId, assistantUserIds: [], allowIssues: true }))).toEqual([409, 'coach_booked']);
    const series = { ...body, startsAt: undefined, startTime: '09:30', weekdays: [weekdayOf(w.at(3, '09:00').slice(0, 10))], startsOn: w.at(0, '00:00').slice(0, 10) };
    expect(await w.refusal(w.call(g.owner, 'POST', '/class-series', { ...series, coachUserId: g.coach.userId }))).toEqual([409, 'coach_booked']);
    const { id } = await w.ok(g.owner, 'POST', '/class-series', series);
    expect(await w.refusal(w.call(g.owner, 'PATCH', `/class-series/${id}`, { coachUserId: g.coach.userId }))).toEqual([409, 'coach_booked']);
    // Cover goes to colleagues who are free, and this one is not.
    const lead = await g.addCoach('Bea Coach');
    await w.ok(g.owner, 'PUT', `/class-sessions/${session}/coaches`, { coachUserId: lead.userId, assistantUserIds: [] });
    const cover = await w.ok(lead, 'POST', `/class-sessions/${session}/cover`, { requestId: randomUUID() });
    expect((await w.call(g.coach, 'POST', `/cover-requests/${cover.id}/accept`)).statusCode).toBeGreaterThanOrEqual(403);
  });

  it('shows the appointments that time off would touch, and flags them once it is approved', async () => {
    const g = await w.gym({ priceAmount: 0 });
    const booking = await w.created(g.book(await g.member(), w.at(3, '09:00')));
    const day = w.at(3, '00:00').slice(0, 10);
    const timeOff = await w.ok(g.coach, 'POST', '/time-off', { requestId: randomUUID(), startsOn: day, endsOn: day });
    expect(timeOff.appointments).toMatchObject([{ appointmentId: booking.appointmentId, name: 'Personal training', location: 'Main floor' }]);
    expect(await w.ok(g.owner, 'GET', `/appointments/${booking.appointmentId}`)).toMatchObject({ issues: [] });
    await w.ok(g.owner, 'POST', `/time-off/${timeOff.id}/decision`, { approve: true });
    expect((await w.ok(g.owner, 'GET', `/appointments/${booking.appointmentId}`)).issues).toEqual([expect.stringContaining('On leave')]);
  });

  it('is in the calendar feed without the client’s name', async () => {
    const g = await w.gym({ priceAmount: 0 });
    await w.created(g.book(await g.member(), w.at(3, '09:00')));
    const { url } = await w.ok(g.coach, 'POST', '/coaching/calendar-feed');
    const feed = (await h.app.inject({ url: new URL(url).pathname })).body;
    expect(feed).toContain('SUMMARY:Personal training');
    expect(feed).toContain(`DTSTART:${w.at(3, '09:00').replaceAll(/[-:]|\.\d{3}/g, '')}`);
    expect(feed).not.toContain('Mia');
  });

  it('counts towards hours and pay at a rate of its own', async () => {
    const g = await w.gym({ priceAmount: 0, capacity: 2, bufferAfterMinutes: 30 });
    const [a, b] = [await g.member(), await g.member()];
    const first = await w.created(g.book(a, w.at(3, '09:00')));
    await w.created(g.book(b, w.at(3, '09:00')));
    const missed = await w.created(g.book(a, w.at(4, '09:00')));
    await w.shift(first.appointmentId, -3 * 1440);
    await w.shift(missed.appointmentId, -2 * 1440);
    await w.ok(g.owner, 'POST', `/appointment-bookings/${first.id}/outcome`, { outcome: 'completed' });
    await w.ok(g.owner, 'POST', `/appointment-bookings/${missed.id}/outcome`, { outcome: 'no_show' });
    const day = (n: number) => w.at(n, '00:00').slice(0, 10);
    for (const [role, amount] of [['lead', 9900], ['appointment', 4000]] as const) {
      await w.ok(g.owner, 'POST', `/coaches/${g.coach.userId}/private/rates`, { role, basis: 'hour', amount, effectiveFrom: day(-30) });
    }
    const { id } = await w.ok(g.owner, 'POST', '/pay-periods', { startsOn: day(-5), endsOn: day(-1) });
    const report = await w.ok(g.owner, 'GET', `/pay-periods/${id}`);
    // Buffers are not paid; the coach's time for someone who did not come is.
    expect(report.lines.map((l: any) => [l.role, l.className, l.minutes, l.attended, l.amount])).toEqual([
      ['appointment', 'Personal training', 60, 1, 4000],
      ['appointment', 'Personal training', 60, 0, 4000],
    ]);
    await w.ok(g.owner, 'POST', `/pay-periods/${id}/close`, { allowMissingRates: false });
    expect((await w.ok(g.owner, 'GET', `/pay-periods/${id}`)).totals).toMatchObject([{ minutes: 120, amount: 8000 }]);
  });
});
