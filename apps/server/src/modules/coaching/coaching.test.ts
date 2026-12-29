import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { addDays, weekdayOf } from '../../lib/time.js';
import { coachingKit } from '../../test/coaching.js';
import { addMemberWithAccount, addStaff, refusal, registerOwner, harnessForFile, type Actor } from '../../test/harness.js';

const h = harnessForFile();
const kit = coachingKit(h);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const today = () => new Date().toISOString().slice(0, 10);
/** Noon UTC, some days from now. */
const noon = (days: number) => new Date(`${addDays(today(), days)}T12:00:00Z`);

/** A gym in UTC with an owner and three coaches who have not given any hours. */
async function gym() {
  const owner = await registerOwner(h);
  const [ann, ben, cat] = [await addStaff(h, owner, 'Coach'), await addStaff(h, owner, 'Coach'), await addStaff(h, owner, 'Coach')];
  await kit.makeCoach(owner, ann, 'Ann');
  await kit.makeCoach(owner, ben, 'Ben');
  await kit.makeCoach(owner, cat, 'Cat');
  return { owner, ann, ben, cat, locationId: await kit.addLocation(owner) };
}

const daily = (owner: Actor, locationId: string, extra: object = {}) =>
  kit.ok(owner, 'POST', '/class-series', {
    locationId, name: 'Strength', weekdays: EVERY_DAY, startTime: '12:00', durationMinutes: 60, capacity: 10, startsOn: addDays(today(), 1), ...extra,
  });
const sessionsOf = (actor: Actor, days = 30) =>
  kit.ok(actor, 'GET', `/class-sessions?from=${new Date().toISOString()}&to=${noon(days).toISOString()}`) as Promise<
    Array<{ id: string; coachUserId: string | null; coaches: Array<{ name: string; role: string }>; startsAt: string; ownCoaches: boolean; coachIssues: Array<{ kind: string; message: string }>; cover: { id: string } | null }>
  >;
const assign = (actor: Actor, sessionId: string, coachUserId: string | null, extra: object = {}) => kit.call(actor, 'PUT', `/class-sessions/${sessionId}/coaches`, { coachUserId, ...extra });
const names = (s: { coaches: Array<{ name: string }> }) => s.coaches.map((c) => c.name).join('+');
const askCover = (actor: Actor, sessionId: string, extra: object = {}) => kit.call(actor, 'POST', `/class-sessions/${sessionId}/cover`, { requestId: randomUUID(), ...extra });

describe('profiles', () => {
  it('shows members the public part only, and keeps pay and notes for those with the permission', async () => {
    const { owner, ann } = await gym();
    const admin = await addStaff(h, owner, 'Admin');
    await kit.makeCoach(owner, ann, 'Coach Ann', { bio: 'Ten years of yoga', photoUrl: 'https://example.com/ann.jpg' });
    await kit.ok(owner, 'PUT', `/coaches/${ann.userId}/private/notes`, { notes: 'Wants a raise' });
    await kit.ok(owner, 'POST', `/coaches/${ann.userId}/private/rates`, { role: 'lead', basis: 'class', amount: 5000, effectiveFrom: '2026-01-01' });
    const member = await addMemberWithAccount(h, owner.orgId);

    const seen = await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/coaches`, headers: member.headers });
    expect(seen.json().find((c: { userId: string }) => c.userId === ann.userId)).toEqual({
      userId: ann.userId, name: 'Coach Ann', photoUrl: 'https://example.com/ann.jpg', bio: 'Ten years of yoga',
    });
    // Staff lists say nothing of the private part, to anybody.
    for (const reader of [owner, admin, ann]) {
      expect((await kit.call(reader, 'GET', '/coaches')).body).not.toMatch(/raise|"amount"|rates|notes/);
    }
    // Neither the default Admin role nor the coach in question may look.
    for (const reader of [admin, ann]) {
      expect((await kit.call(reader, 'GET', `/coaches/${ann.userId}/private`)).statusCode).toBe(403);
      expect((await kit.call(reader, 'PUT', `/coaches/${ann.userId}/private/notes`, { notes: '' })).statusCode).toBe(403);
      expect((await kit.call(reader, 'GET', '/pay-periods')).statusCode).toBe(403);
    }
    expect((await kit.call(member, 'GET', '/coaches')).statusCode).toBe(404);
    expect(await kit.ok(owner, 'GET', `/coaches/${ann.userId}/private`)).toMatchObject({ notes: 'Wants a raise', currency: 'USD', rates: [{ amount: 5000 }] });
  });

  it('lets a coach change their own public profile and hours, and nobody else’s', async () => {
    const { owner, ann, ben, locationId } = await gym();
    const mine = await kit.ok(ann, 'PATCH', '/coaching/profile', { name: 'Annie', bio: 'Hi', photoUrl: null });
    expect(mine).toMatchObject({ name: 'Annie', bio: 'Hi', active: true, classTypes: null });
    const weekly = [{ locationId, weekday: 1, startTime: '10:00', endTime: '12:00' }, { locationId, weekday: 1, startTime: '09:00', endTime: '10:30' }];
    expect((await kit.ok(ann, 'PUT', `/coaches/${ann.userId}/hours`, { weekly })).weekly).toEqual([{ locationId, weekday: 1, startTime: '09:00', endTime: '12:00' }]);
    for (const [method, path, body] of [
      ['PUT', `/coaches/${ben.userId}`, { name: 'X', bio: null, photoUrl: null, active: true, classTypeIds: null }],
      ['PUT', `/coaches/${ann.userId}/qualifications`, { qualifications: [] }],
      ['GET', `/coaches/${ben.userId}/hours`, undefined],
      ['PUT', `/coaches/${ben.userId}/hours`, { weekly: [] }],
      ['PUT', `/coaches/${ben.userId}/hours/${locationId}/2027-01-01`, { ranges: [] }],
      ['POST', '/time-off', { requestId: randomUUID(), userId: ben.userId, startsOn: '2030-01-01', endsOn: '2030-01-01' }],
      ['GET', `/time-off?userId=${ben.userId}`, undefined],
    ] as const) {
      expect((await kit.call(ann, method, path, body)).statusCode, `${method} ${path}`).toBe(403);
    }
    const me = async (actor: Actor) => (await h.app.inject({ url: '/v1/me', headers: actor.headers })).json().memberships[0].coach;
    expect([await me(ann), await me(owner)]).toEqual([true, false]);
    const other = await registerOwner(h);
    expect((await kit.call(other, 'PUT', `/coaches/${ann.userId}`, { name: 'X', bio: null, photoUrl: null, active: true, classTypeIds: null })).statusCode).toBe(404);
    expect((await kit.call(owner, 'PUT', `/coaches/${ann.userId}`, { name: 'A', bio: null, photoUrl: 'http://example.com/a.jpg', active: true, classTypeIds: null })).json().error.message).toContain('https://');
    // Someone on the staff who does not coach has nothing to set hours for.
    expect((await kit.call(owner, 'PUT', `/coaches/${owner.userId}/hours`, { weekly: [] })).json().error.message).toBe('This person is not set up as a coach');
  });
});

describe('assigning', () => {
  it('names what speaks against each coach, and assigns against it only when told to', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    const yoga = await kit.ok(owner, 'POST', '/class-types', { name: 'Yoga' });
    const boxing = await kit.ok(owner, 'POST', '/class-types', { name: 'Boxing' });
    const start = noon(5);
    const day = addDays(today(), 5);
    const sessionId = await kit.addClass(owner, locationId, start, { classTypeId: yoga.id });

    await kit.makeCoach(owner, ann, 'Ann', { classTypeIds: [boxing.id] });
    await kit.ok(owner, 'PUT', `/coaches/${ben.userId}/qualifications`, {
      qualifications: [
        { name: 'First aid', classTypeId: null, expiresOn: addDays(day, -1) },
        { name: 'Boxing license', classTypeId: boxing.id, expiresOn: '2020-01-01' },
        { name: 'Yoga teacher', classTypeId: yoga.id, expiresOn: day },
      ],
    });
    await kit.ok(owner, 'PUT', `/coaches/${ben.userId}/hours`, { weekly: [{ locationId, weekday: weekdayOf(day), startTime: '12:30', endTime: '18:00' }] });
    await kit.addClass(owner, locationId, new Date(start.getTime() + HOUR / 2), { name: 'Rowing', coachUserId: cat.userId });
    await kit.addClass(owner, locationId, new Date(start.getTime() + HOUR), { name: 'Next door', coachUserId: ann.userId });

    const list = await kit.ok(owner, 'GET', `/class-sessions/${sessionId}/coach-candidates`);
    expect(Object.fromEntries(list.map((c: { name: string; issues: Array<{ kind: string }> }) => [c.name, c.issues.map((i) => i.kind)]))).toEqual({
      Ann: ['not_qualified'], // The class right after is no clash.
      Ben: ['lapsed', 'unavailable'],
      Cat: ['double_booked'],
    });
    expect((await kit.call(ann, 'GET', `/class-sessions/${sessionId}/coach-candidates`)).statusCode).toBe(403);
    // Assistants may be learning.
    const helpers = await kit.ok(owner, 'GET', `/class-sessions/${sessionId}/coach-candidates?role=assistant`);
    expect(helpers.find((c: { name: string }) => c.name === 'Ann').issues).toEqual([]);

    const refused = await assign(owner, sessionId, cat.userId);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toEqual({ code: 'coach_issues', message: 'Cat: Already on Rowing, 12:30 PM to 1:30 PM' });
    expect((await assign(ann, sessionId, ann.userId)).statusCode).toBe(403);
    const forced = (await assign(owner, sessionId, cat.userId, { allowIssues: true, assistantUserIds: [ann.userId] })).json();
    expect(forced.session.coaches).toMatchObject([{ name: 'Cat', role: 'lead' }, { name: 'Ann', role: 'assistant' }]);
    // The clash shows on the schedule, on both classes, until it is solved.
    expect((await sessionsOf(owner)).flatMap((s) => s.coachIssues.map((i) => i.message))).toEqual(['Already on Rowing, 12:30 PM to 1:30 PM', 'Already on Yoga, 12:00 PM to 1:00 PM']);
    // Colleagues' leave and qualifications are for those who plan with them, and who is booked is not for every role.
    expect((await sessionsOf(ann)).flatMap((s) => s.coachIssues)).toEqual([]);
    await kit.ok(owner, 'POST', '/roles', { name: 'Cleaner', permissions: [] });
    const cleaner = await addStaff(h, owner, 'Cleaner');
    const rosters = await Promise.all([cleaner, ann].map((a) => kit.call(a, 'GET', `/class-sessions/${sessionId}/roster`)));
    expect(rosters.map((r) => r.statusCode)).toEqual([403, 200]);

    expect((await assign(owner, sessionId, cat.userId, { assistantUserIds: [cat.userId] })).statusCode).toBe(400);
    const stranger = await registerOwner(h);
    expect((await assign(owner, sessionId, stranger.userId)).statusCode).toBe(400);
    expect((await assign(stranger, sessionId, stranger.userId)).statusCode).toBe(404);
  });

  it('judges a class before it exists, one-off or recurring', async () => {
    const { owner, ann, locationId } = await gym();
    await kit.addClass(owner, locationId, noon(3), { coachUserId: ann.userId });
    const about = { locationId, classTypeId: null, durationMinutes: 60 };
    const check = async (body: object) => (await kit.ok(owner, 'POST', '/coach-candidates', { ...about, ...body })).find((c: { name: string }) => c.name === 'Ann').issues;
    expect(await check({ startsAt: noon(3).toISOString() })).toEqual([{ kind: 'double_booked', message: 'Already on Yoga, 12:00 PM to 1:00 PM' }]);
    expect(await check({ startsAt: noon(4).toISOString() })).toEqual([]);
    const series = { weekdays: EVERY_DAY, startTime: '12:30', startsOn: addDays(today(), 1), endsOn: addDays(today(), 7) };
    expect(await check({ series })).toEqual([{ kind: 'double_booked', message: 'Already on Yoga, 12:00 PM to 1:00 PM (1 of 7 classes)' }]);
    expect((await kit.call(owner, 'POST', '/coach-candidates', about)).statusCode).toBe(400);
  });

  it('changes this class only, or this and all following, and leaves substitutes in place', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    const series = await daily(owner, locationId, { coachUserId: ann.userId, assistantUserIds: [cat.userId] });
    expect(names(series)).toBe('Ann+Cat');
    const before = await sessionsOf(owner);
    expect(new Set(before.map(names))).toEqual(new Set(['Ann+Cat']));

    // The tenth gets a substitute; then Ben takes over from the fifth on.
    await assign(owner, before[9]!.id, cat.userId);
    const result = (await assign(owner, before[4]!.id, ben.userId, { scope: 'following' })).json();
    expect(result).toMatchObject({ changed: before.length - 5, kept: 1 });
    const after = await sessionsOf(owner);
    expect(after.map(names)).toEqual(before.map((_, i) => (i === 9 ? 'Cat' : i < 4 ? 'Ann+Cat' : 'Ben')));
    expect(after.filter((s) => s.ownCoaches).map((s) => s.id)).toEqual([before[9]!.id]);

    // Its own sessions do not count as clashes, and one with its own coach is not judged.
    const seriesCandidates = await kit.ok(owner, 'GET', `/class-series/${series.id}/coach-candidates`);
    const clash = seriesCandidates.map((c: { name: string; issues: Array<{ message: string }> }) => [c.name, ...c.issues.map((i) => i.message)]);
    expect(clash).toEqual([['Ann'], ['Ben'], ['Cat']]);

    // Saving the recurring class without changing its coach does not drag the first four along.
    await kit.ok(owner, 'PATCH', `/class-series/${series.id}`, { capacity: 12, coachUserId: ben.userId });
    expect((await sessionsOf(owner)).map(names)).toEqual(after.map(names));
    // Later sessions are made with the new coach.
    await h.runJob('schedule.generate', new Date(Date.now() + 3 * DAY));
    expect((await sessionsOf(owner, 60)).slice(before.length).map(names)).toEqual(['Ben', 'Ben', 'Ben']);
    // A new coach for the recurring class goes to all but the substitute; giving that one back ends its exception.
    await kit.ok(owner, 'PATCH', `/class-series/${series.id}`, { coachUserId: ann.userId });
    expect((await sessionsOf(owner, 60)).map(names)).toEqual([...before, 1, 2, 3].map((_, i) => (i === 9 ? 'Cat' : 'Ann')));
    await assign(owner, before[9]!.id, ann.userId);
    expect((await sessionsOf(owner)).some((s) => s.ownCoaches)).toBe(false);

    const single = await kit.addClass(owner, locationId, noon(2));
    expect((await assign(owner, single, ann.userId, { scope: 'following', allowIssues: true })).statusCode).toBe(400);
  });

  it('puts right who taught a class that is over, but not a canceled one', async () => {
    const { owner, ann, ben, locationId } = await gym();
    const over = await kit.addClass(owner, locationId, noon(1), { coachUserId: ann.userId });
    await kit.shift(over, new Date(Date.now() - DAY));
    expect((await assign(owner, over, ben.userId)).json().session.coaches).toMatchObject([{ name: 'Ben' }]);
    const canceled = await kit.addClass(owner, locationId, noon(1));
    await kit.ok(owner, 'POST', `/class-sessions/${canceled}/cancel`);
    expect((await assign(owner, canceled, ben.userId)).statusCode).toBe(409);
  });

  it('never gives one coach two classes at the same time, however fast they are assigned', async () => {
    const { owner, ann, locationId } = await gym();
    const ids = await Promise.all([1, 2, 3].map(() => kit.addClass(owner, locationId, noon(2))));
    const answers = await Promise.all(ids.map((id) => assign(owner, id, ann.userId)));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409, 409]);
  });

  it('tells coaches about classes given to and taken from them, once per change', async () => {
    const { owner, ann, ben, locationId } = await gym();
    await daily(owner, locationId, { coachUserId: ann.userId });
    expect(await kit.inbox(ann)).toEqual(['You are coaching Strength']);
    const text = h.email.sent.findLast((m) => m.input.subject === 'You are coaching Strength')!.input.text;
    expect(text).toMatch(/every Monday, Tuesday, Wednesday, Thursday, Friday, Saturday and Sunday at 12:00 PM, from /);
    const [first] = await sessionsOf(owner);
    await assign(owner, first!.id, ben.userId, { scope: 'following' });
    expect(await kit.inbox(ann)).toEqual(['You are coaching Strength', 'You are no longer coaching Strength']);
    expect(await kit.inbox(ben)).toEqual(['You are coaching Strength']);
    // Ending the recurring class cancels four weeks of sessions, which is one message.
    await kit.ok(owner, 'PATCH', `/class-series/${(await kit.ok(owner, 'GET', '/class-series'))[0].id}`, { active: false });
    expect(await kit.inbox(ben)).toEqual(['You are coaching Strength', 'Canceled: Strength']);
    // Taking a class yourself is no news.
    const own = await kit.addClass(owner, locationId, noon(2));
    await assign(owner, own, owner.userId);
    expect((await kit.inbox(owner)).filter((s) => s.includes('coaching'))).toEqual([]);
  });
});

describe('time off', () => {
  it('goes to managers, and on approval lists and flags the classes left without their coach', async () => {
    const { owner, ann, ben, locationId } = await gym();
    await daily(owner, locationId, { coachUserId: ann.userId });
    const [from, to] = [addDays(today(), 3), addDays(today(), 5)];
    const body = { requestId: randomUUID(), startsOn: from, endsOn: to, startTime: '13:00', reason: 'Surgery' };
    const asked = await kit.ok(ann, 'POST', '/time-off', body);
    expect((await kit.ok(ann, 'POST', '/time-off', body)).id).toBe(asked.id);
    for (const change of [{ startsOn: today() }, { endsOn: addDays(to, 1) }, { startTime: null }, { endTime: '15:00' }, { reason: undefined }]) {
      const changed = await kit.call(ann, 'POST', '/time-off', { ...body, ...change });
      expect([changed.statusCode, changed.json().error.code]).toEqual([409, 'already_sent']);
    }
    expect(await kit.ok(ann, 'GET', '/time-off')).toHaveLength(1);
    expect(asked).toMatchObject({ status: 'requested', coachName: 'Ann', startTime: '13:00', endTime: null });
    // She leaves at 13:00 on the first day, as that day's class ends.
    expect(asked.classes.map((c: { startsAt: string }) => c.startsAt)).toEqual([noon(4).toISOString(), noon(5).toISOString()]);
    expect((await sessionsOf(owner)).flatMap((s) => s.coachIssues)).toEqual([]);

    const mail = await kit.inbox(owner);
    expect(mail.filter((s) => s.startsWith('Ann asks for time off'))).toHaveLength(1);
    // The reason is for whoever decides, not for the message log.
    const { rows } = await h.db.pool.query("select body_text from messages where org_id = $1 and template_key = 'time_off.requested'", [owner.orgId]);
    expect(rows[0].body_text).toContain('They have 2 classes in that time');
    expect(rows[0].body_text).not.toContain('Surgery');

    expect((await kit.call(ann, 'POST', `/time-off/${asked.id}/decision`, { approve: true })).statusCode).toBe(403);
    expect(await kit.ok(ben, 'GET', '/time-off')).toEqual([]);
    const approved = await kit.ok(owner, 'POST', `/time-off/${asked.id}/decision`, { approve: true, note: 'Get well' });
    expect(approved).toMatchObject({ status: 'approved', decisionNote: 'Get well', classes: [{ coverRequested: false }, { coverRequested: false }] });
    expect(await kit.ok(ann, 'POST', '/time-off', body)).toMatchObject({ id: asked.id, status: 'approved' });
    const flagged = (await sessionsOf(owner)).filter((s) => s.coachIssues.length);
    expect(flagged.map((s) => [s.startsAt, s.coachIssues[0]!.kind])).toEqual([[noon(4).toISOString(), 'on_leave'], [noon(5).toISOString(), 'on_leave']]);
    expect(await kit.inbox(ann)).toContainEqual(expect.stringMatching(/^Your time off, .*: approved$/));

    expect((await kit.call(owner, 'POST', `/time-off/${asked.id}/decision`, { approve: false })).json().error.message).toBe('This request has already been approved');
    expect((await kit.call(ben, 'POST', `/time-off/${asked.id}/cancel`)).statusCode).toBe(403);
    await kit.ok(ann, 'POST', `/time-off/${asked.id}/cancel`);
    expect((await sessionsOf(owner)).flatMap((s) => s.coachIssues)).toEqual([]);
  });

  it('asks for cover for every class at once when the manager wants that', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    await daily(owner, locationId, { coachUserId: ann.userId });
    const asked = await kit.ok(ann, 'POST', '/time-off', { requestId: randomUUID(), startsOn: addDays(today(), 3), endsOn: addDays(today(), 4) });
    const approved = await kit.ok(owner, 'POST', `/time-off/${asked.id}/decision`, { approve: true, askForCover: true });
    expect(approved.classes.map((c: { coverRequested: boolean }) => c.coverRequested)).toEqual([true, true]);
    for (const coach of [ben, cat]) expect(await kit.ok(coach, 'GET', '/cover-requests?status=open')).toHaveLength(2);
  });

  it('waits for someone who is changing one of the classes without holding up the coach, and overlooks no class', async () => {
    const { owner, ann, ben, locationId } = await gym();
    const [first, second] = [await kit.addClass(owner, locationId, noon(3), { coachUserId: ann.userId }), await kit.addClass(owner, locationId, noon(4), { coachUserId: ben.userId })];
    const asked = await kit.ok(ann, 'POST', '/time-off', { requestId: randomUUID(), startsOn: addDays(today(), 3), endsOn: addDays(today(), 4) });
    const approve = () => kit.call(owner, 'POST', `/time-off/${asked.id}/decision`, { approve: true, askForCover: true });
    const elsewhere = await h.db.pool.connect();
    try {
      await elsewhere.query('begin');
      const { pid } = (await elsewhere.query('select pg_backend_pid() as pid')).rows[0];
      await elsewhere.query('select 1 from class_sessions where id = $1 for update', [first]);
      const approving = approve();
      await expect.poll(async () => (await h.db.pool.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rowCount).toBe(1);
      // What assigning coaches takes next. If the approval held it already, each would wait for the other.
      await elsewhere.query('select 1 from coach_profiles where user_id = $1 for update nowait', [ann.userId]);
      await elsewhere.query('update class_sessions set coach_user_id = $1 where id = $2', [ann.userId, second]);
      await elsewhere.query('commit');
      const res = await approving;
      expect([res.statusCode, res.json().error.message]).toEqual([409, 'Their classes have just been changed. Look at the request again, then approve it']);
    } finally {
      await elsewhere.query('rollback');
      elsewhere.release();
    }
    expect((await approve()).json().classes.map((c: { coverRequested: boolean }) => c.coverRequested)).toEqual([true, true]);
  });

  it('refuses dates that make no sense and answers a declined request', async () => {
    const { owner, ann } = await gym();
    const ask = (body: object) => kit.call(ann, 'POST', '/time-off', { requestId: randomUUID(), ...body });
    const day = addDays(today(), 2);
    for (const body of [
      { startsOn: day, endsOn: addDays(day, -1) },
      { startsOn: day, endsOn: day, startTime: '14:00', endTime: '13:00' },
      { startsOn: '2020-01-01', endsOn: '2020-01-02' },
    ]) expect((await ask(body)).statusCode).toBe(400);
    const id = (await ask({ startsOn: day, endsOn: day })).json().id;
    await kit.ok(owner, 'POST', `/time-off/${id}/decision`, { approve: false });
    expect(await kit.inbox(ann)).toContainEqual(expect.stringMatching(/: declined$/));
    expect((await kit.call(ann, 'POST', `/time-off/${id}/cancel`)).statusCode).toBe(409);
  });
});

describe('cover', () => {
  it('asks those who are qualified and free, gives the class to the first, and shows the substitute everywhere', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    const dan = await addStaff(h, owner, 'Coach');
    await kit.makeCoach(owner, dan, 'Dan');
    const sessionId = await kit.addClass(owner, locationId, noon(3), { coachUserId: ann.userId });
    await kit.addClass(owner, locationId, noon(3), { name: 'Rowing', coachUserId: cat.userId });
    const member = await addMemberWithAccount(h, owner.orgId);
    await kit.ok(owner, 'POST', `/class-sessions/${sessionId}/reservations`, { personId: member.personId, override: true });
    await h.db.pool.query("update reservations set created_at = now() - interval '5 days' where session_id = $1", [sessionId]);

    expect((await askCover(ben, sessionId)).statusCode).toBe(409); // Not his class.
    expect((await askCover(ben, sessionId, { userId: ann.userId })).statusCode).toBe(403);
    const requestId = randomUUID();
    const cover = (await askCover(ann, sessionId, { requestId, note: 'At a wedding' })).json();
    expect((await askCover(ann, sessionId, { requestId, note: 'At a wedding' })).json().id).toBe(cover.id);
    for (const change of [{ note: 'Ill' }, {}, { note: 'At a wedding', respondBy: noon(2) }]) {
      expect(await refusal(askCover(ann, sessionId, { requestId, ...change }))).toEqual([409, 'already_sent']);
    }
    expect((await askCover(ann, sessionId)).json().error.message).toBe('Cover has already been asked for');
    expect(cover.asked.map((a: { name: string }) => a.name)).toEqual(['Ben', 'Dan']); // Cat is teaching.
    expect((await sessionsOf(owner)).find((s) => s.id === sessionId)!.cover).toMatchObject({ id: cover.id, escalated: false });
    expect(await kit.inbox(ben)).toEqual([expect.stringMatching(/^Can you cover Yoga, .* at 12:00 PM\?$/)]);
    expect(await kit.inbox(cat)).not.toContainEqual(expect.stringMatching(/cover/));

    // A coach who was asked sees only their own answer; one who was not sees nothing.
    expect((await kit.ok(ben, 'GET', '/cover-requests'))[0]).toMatchObject({ note: 'At a wedding', coach: { name: 'Ann' }, asked: [{ name: 'Ben', answer: null }] });
    expect(await kit.ok(cat, 'GET', '/cover-requests')).toEqual([]);
    expect((await kit.call(cat, 'POST', `/cover-requests/${cover.id}/accept`)).statusCode).toBe(404);

    const answers = await Promise.all([ben, dan].map((c) => kit.call(c, 'POST', `/cover-requests/${cover.id}/accept`)));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);
    const loser = answers.find((a) => a.statusCode === 409)!;
    expect(loser.json().error).toEqual({ code: 'cover_taken', message: 'Someone else has already taken this class' });
    const winner = answers[0]!.statusCode === 200 ? { actor: ben, name: 'Ben' } : { actor: dan, name: 'Dan' };
    await kit.ok(winner.actor, 'POST', `/cover-requests/${cover.id}/accept`); // Twice does no harm.

    const [staffView] = (await sessionsOf(owner)).filter((s) => s.id === sessionId);
    expect(staffView).toMatchObject({ coachUserId: winner.actor.userId, cover: null });
    const range = `from=${new Date().toISOString()}&to=${noon(5).toISOString()}`;
    const memberView = (await h.app.inject({ url: `/v1/my/orgs/${owner.orgId}/class-sessions?${range}`, headers: member.headers })).json();
    expect(names(memberView.find((s: { id: string }) => s.id === sessionId))).toBe(winner.name);
    expect(await kit.inbox(ann)).toContain(`${winner.name} is covering Yoga`);
    expect(await kit.inbox(winner.actor)).toHaveLength(1); // They know.

    // Member reminders are off until the gym wants them, and name the substitute.
    const reminded = async () => {
      await h.runJob('messages.class-reminders', new Date(noon(3).getTime() - 20 * HOUR));
      await h.deliverMessages(owner.orgId);
      return h.email.sent.filter((m) => m.input.to.address === member.email && m.input.subject.startsWith('Reminder: Yoga'));
    };
    expect(await reminded()).toHaveLength(0);
    await kit.ok(owner, 'PATCH', '/message-templates/booking.reminder', { enabled: true });
    expect(await reminded()).toHaveLength(1);
    // A later run does not go through the bookings it has already dealt with.
    const opened = vi.spyOn(h.db, 'withOrg');
    await h.runJob('messages.class-reminders', new Date(noon(3).getTime() - 19 * HOUR));
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
    const reminders = await reminded();
    expect(reminders).toHaveLength(1);
    expect(reminders[0]!.input.text).toContain(`With ${winner.name}`);
  });

  it('refuses someone who became busy or went on leave, but not for being outside their hours', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    const day = addDays(today(), 3);
    const sessionId = await kit.addClass(owner, locationId, noon(3), { coachUserId: owner.userId, assistantUserIds: [ann.userId] });
    const cover = (await askCover(ann, sessionId)).json();
    expect(cover.role).toBe('assistant');
    await kit.addClass(owner, locationId, noon(3), { name: 'Rowing', coachUserId: ben.userId });
    expect((await kit.call(ben, 'POST', `/cover-requests/${cover.id}/accept`)).json().error.message).toBe(
      'You cannot take this class: Already on Rowing, 12:00 PM to 1:00 PM',
    );
    await kit.ok(cat, 'PUT', `/coaches/${cat.userId}/hours`, { weekly: [{ locationId, weekday: weekdayOf(day), startTime: '06:00', endTime: '07:00' }] });
    await kit.ok(cat, 'POST', `/cover-requests/${cover.id}/accept`);
    const [session] = (await sessionsOf(owner)).filter((s) => s.id === sessionId);
    expect(session!.coaches).toMatchObject([{ role: 'lead' }, { name: 'Cat', role: 'assistant' }]);
  });

  it('does not let one coach take two classes at the same time', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    const covers = [];
    for (const coach of [ann, cat]) {
      const id = await kit.addClass(owner, locationId, noon(3), { coachUserId: coach.userId });
      covers.push((await askCover(coach, id)).json().id);
    }
    const answers = await Promise.all(covers.map((id) => kit.call(ben, 'POST', `/cover-requests/${id}/accept`)));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);
  });

  it('tells managers when nobody accepts in time, once, and lets someone accept after that', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    const sessionId = await kit.addClass(owner, locationId, noon(3), { coachUserId: ann.userId });
    expect((await askCover(ann, sessionId, { respondBy: noon(4).toISOString() })).statusCode).toBe(400);
    const respondBy = new Date(Date.now() + 2 * HOUR);
    const cover = (await askCover(ann, sessionId, { respondBy: respondBy.toISOString() })).json();
    const warnings = async () => (await kit.inbox(owner)).filter((s) => s.startsWith('Still no cover for Yoga'));
    await h.runJob('coaching.cover', new Date(respondBy.getTime() - 60_000));
    expect(await warnings()).toHaveLength(0);
    await Promise.all([1, 2].map(() => h.runJob('coaching.cover', new Date(respondBy.getTime() + 60_000))));
    await h.runJob('coaching.cover', new Date(respondBy.getTime() + HOUR));
    expect(await warnings()).toHaveLength(1);
    expect(await kit.inbox(ann)).toContainEqual(expect.stringMatching(/^Still no cover/));
    await kit.ok(ben, 'POST', `/cover-requests/${cover.id}/accept`);
    expect(await kit.inbox(owner)).toContain('Ben is covering Yoga');
    expect(await kit.ok(cat, 'GET', '/cover-requests?status=open')).toEqual([]);
  });

  it('tells managers at once when there is nobody to ask, or everybody has said no', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    const a = await kit.addClass(owner, locationId, noon(3), { coachUserId: ann.userId });
    const first = (await askCover(ann, a)).json();
    await kit.ok(ben, 'POST', `/cover-requests/${first.id}/decline`);
    expect((await sessionsOf(owner))[0]!.cover).toMatchObject({ escalated: false });
    await kit.ok(cat, 'POST', `/cover-requests/${first.id}/decline`);
    expect((await sessionsOf(owner))[0]!.cover).toMatchObject({ escalated: true });

    const b = await kit.addClass(owner, locationId, noon(5), { name: 'Rowing', coachUserId: ann.userId });
    for (const c of [ben, cat]) await kit.makeCoach(owner, c, 'Gone', { active: false });
    expect((await askCover(ann, b)).json()).toMatchObject({ asked: [], escalated: true });
    expect((await kit.inbox(owner)).filter((s) => s.startsWith('Still no cover'))).toHaveLength(2);
  });

  it('ends the search when it is withdrawn, the class is reassigned or canceled, or it begins', async () => {
    const { owner, ann, ben, cat, locationId } = await gym();
    const open = async (days: number) => {
      const sessionId = await kit.addClass(owner, locationId, noon(days), { coachUserId: ann.userId });
      return { sessionId, id: (await askCover(ann, sessionId)).json().id as string };
    };
    const status = async (id: string) => (await kit.ok(owner, 'GET', '/cover-requests')).find((c: { id: string }) => c.id === id).status;
    const withdrawn = await open(2);
    expect((await kit.call(ben, 'POST', `/cover-requests/${withdrawn.id}/cancel`)).statusCode).toBe(404);
    await kit.ok(ann, 'POST', `/cover-requests/${withdrawn.id}/cancel`);
    const reassigned = await open(3);
    await assign(owner, reassigned.sessionId, cat.userId);
    const canceled = await open(4);
    await kit.ok(owner, 'POST', `/class-sessions/${canceled.sessionId}/cancel`);
    for (const c of [withdrawn, reassigned, canceled]) {
      expect(await status(c.id)).toBe('canceled');
      expect((await kit.call(ben, 'POST', `/cover-requests/${c.id}/accept`)).json().error.message).toBe('This class no longer needs cover');
    }
    const begun = await open(5);
    await kit.shift(begun.sessionId, new Date(Date.now() - 60_000));
    expect((await kit.call(ben, 'POST', `/cover-requests/${begun.id}/accept`)).statusCode).toBe(409);
    await h.runJob('coaching.cover');
    expect(await status(begun.id)).toBe('expired');
  });
});

describe('my classes', () => {
  it('shows a coach their classes with who is new and who has to sign, and nobody else’s', async () => {
    const { owner, ann, ben, locationId } = await gym();
    const mine = await kit.addClass(owner, locationId, noon(1), { coachUserId: ann.userId });
    const assisting = await kit.addClass(owner, locationId, noon(2), { name: 'Rowing', coachUserId: ben.userId, assistantUserIds: [ann.userId] });
    const theirs = await kit.addClass(owner, locationId, noon(2), { coachUserId: ben.userId });
    const [regular, newcomer] = [await addMemberWithAccount(h, owner.orgId), await addMemberWithAccount(h, owner.orgId)];
    await kit.ok(owner, 'POST', '/checkins', { personId: regular.personId, locationId, method: 'staff', override: true, reason: 'Test visit' });
    const waiver = await kit.ok(owner, 'POST', '/documents', { name: 'Waiver', body: 'I accept the risk', required: true });
    await h.app.inject({ method: 'POST', url: `/v1/my/orgs/${owner.orgId}/documents/${waiver.id}/sign`, headers: regular.headers, payload: { signedName: 'Mia Member', version: 1 } });
    for (const m of [regular, newcomer]) await kit.ok(owner, 'POST', `/class-sessions/${mine}/reservations`, { personId: m.personId, override: true });

    const list = await kit.ok(ann, 'GET', `/coaching/classes?from=${new Date().toISOString()}&to=${noon(7).toISOString()}`);
    expect(list.map((c: { id: string; role: string }) => [c.id, c.role])).toEqual([[mine, 'lead'], [assisting, 'assistant']]);
    const detail = await kit.ok(ann, 'GET', `/coaching/classes/${mine}`);
    expect(detail.roster.map((r: { personId: string; isNew: boolean; unsigned: string[] }) => [r.personId, r.isNew, r.unsigned])).toEqual([
      [regular.personId, false, []],
      [newcomer.personId, true, ['Waiver']],
    ]);
    expect((await kit.call(ann, 'GET', `/coaching/classes/${theirs}`)).statusCode).toBe(404);
  });

  it('serves a calendar at a secret address that can be replaced and turned off, with nothing about members', async () => {
    const { owner, ann, ben, locationId } = await gym();
    const sessionId = await kit.addClass(owner, locationId, noon(1), { name: 'Yoga, slow; “flow”', coachUserId: ann.userId });
    await kit.addClass(owner, locationId, noon(2), { name: 'Not hers', coachUserId: ben.userId });
    const member = await addMemberWithAccount(h, owner.orgId);
    await kit.ok(owner, 'POST', `/class-sessions/${sessionId}/reservations`, { personId: member.personId, override: true });

    expect(await kit.ok(ann, 'GET', '/coaching/calendar-feed')).toEqual({ createdAt: null });
    const read = (url: string) => h.app.inject({ url: new URL(url).pathname });
    const first = await kit.ok(ann, 'POST', '/coaching/calendar-feed');
    const feed = await read(first.url);
    expect(feed.headers['content-type']).toContain('text/calendar');
    const start = noon(1).toISOString().replaceAll(/[-:]|\.\d{3}/g, '');
    expect(feed.body).toContain(`DTSTART:${start}\r\n`);
    expect(feed.body).toContain('SUMMARY:Yoga\\, slow\\; “flow”\r\n');
    expect(feed.body.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(feed.body).not.toMatch(/Mia|Member|booked|@example/);
    expect(feed.body.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    // The address is not kept, so it cannot be read back from the database either.
    const { rows } = await h.db.pool.query('select token_hash from coach_calendar_feeds where user_id = $1', [ann.userId]);
    expect(first.url).not.toContain(rows[0].token_hash);

    const second = await kit.ok(ann, 'POST', '/coaching/calendar-feed');
    expect((await read(first.url)).statusCode).toBe(404);
    expect((await read(second.url)).statusCode).toBe(200);
    await kit.ok(ann, 'DELETE', '/coaching/calendar-feed');
    expect((await read(second.url)).statusCode).toBe(404);
  });
});
