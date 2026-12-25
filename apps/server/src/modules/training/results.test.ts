import { randomUUID } from 'node:crypto';
import { rankResults } from '@openjim/training';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, type Harness } from '../../test/harness.js';
import { caller, eventsOf, kg, lifted, time, trainingGym, type Score, type TrainingGym } from '../../test/training.js';

let h: Harness;
let call: ReturnType<typeof caller>;
beforeAll(async () => {
  h = await startHarness();
  call = caller(h);
});
afterAll(() => h.close());

const join = (g: TrainingGym) => addMemberWithAccount(h, g.owner.orgId);
type Member = Awaited<ReturnType<typeof join>>;
const rename = (member: Member, first: string, last: string) => h.db.pool.query('update people set first_name = $2, last_name = $3 where id = $1', [member.personId, first, last]);
const today = async (g: TrainingGym, member: Member) => (await call(member, 'GET', `${g.my}/workouts?from=${g.today}&to=${g.today}`)).body[0];
/** Records in short: "3 improved" for lifts, "Dusty first" for benchmarks. */
const made = (res: { body: { records: Array<{ name: string; reps: number | null; kind: string }> } }) => res.body.records.map((r) => `${r.reps ?? r.name} ${r.kind}`);

describe('logging a result', () => {
  it('stores every kind of score exactly as it was given', async () => {
    const g = await trainingGym(h);
    const member = await join(g);
    const scores: Score[] = [
      time(225_500),
      time(null, 14),
      time(null),
      { type: 'rounds_reps', rounds: 5, reps: 12 },
      { type: 'load', sets: [{ reps: 5, grams: 102_058, unit: 'lb' }, { reps: 3, grams: 102_500, unit: 'kg' }] },
      { type: 'reps', reps: 0 },
      { type: 'distance', mm: 1_609_344, unit: 'mi' },
      { type: 'calories', calories: 41 },
      { type: 'pass_fail', passed: false },
    ];
    const workout = await g.published(scores.map((s, i) => g.part({ title: `Part ${i}`, scoring: s.type, timeCapSeconds: s.type === 'time' ? 600 : null })));
    for (const [i, score] of scores.entries()) {
      const res = await g.log(member, workout.parts[i]!.id, score, { note: 'Felt good' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.result).toMatchObject({ score, note: 'Felt good', private: false, level: null, sessionId: null });
    }
    expect((await today(g, member)).parts.map((p: { myResult: { score: Score } }) => p.myResult.score)).toEqual(scores);
    const history = await call(member, 'GET', `${g.my}/results?limit=4&offset=1`);
    expect(history.body).toHaveLength(4);
    expect(history.body[0]).toMatchObject({ date: g.today, workoutTitle: 'Tuesday', programName: 'Group classes' });
  });

  it('explains what is wrong with a result', async () => {
    const g = await trainingGym(h);
    const member = await join(g);
    const workout = await g.published([
      g.part({ title: 'Capped', timeCapSeconds: 600, levels: g.bothLevels }),
      g.part({ title: 'Open', scoring: 'time' }),
      g.part({ title: 'Rounds', scoring: 'rounds_reps', repsPerRound: 30 }),
      g.part({ title: 'Warm-up', scoring: 'none' }),
    ]);
    const [capped, open, rounds, warmUp] = workout.parts.map((p) => p.id) as [string, string, string, string];
    const bad: Array<[string, Score, object, RegExp]> = [
      [capped, time(600_001), { levelId: g.rx }, /time cap is 10:00/],
      [capped, time(1000), {}, /Choose how you did it/],
      [open, time(1000), { levelId: g.rx }, /does not offer that level/],
      [open, time(null, 3), {}, /no time cap/],
      [open, time(1000, 3), {}, /no reps left/],
      [open, { type: 'reps', reps: 3 }, {}, /not scored that way/],
      [rounds, { type: 'rounds_reps', rounds: 3, reps: 30 }, {}, /A round is 30 reps/],
      [warmUp, time(1000), {}, /not scored/],
      [open, time(1000), { sessionId: randomUUID() }, /not on the day/],
      [open, { type: 'load', sets: [] }, {}, /sets/],
    ];
    for (const [partId, score, extra, message] of bad) {
      const res = await g.log(member, partId, score, extra);
      expect(res.status, String(message)).toBe(400);
      expect(res.body.error.message).toMatch(message);
    }
    expect((await g.log(member, capped, time(600_000), { levelId: g.rx })).status).toBe(201);
    expect((await g.log(member, randomUUID(), time(1))).status).toBe(404);
  });

  it('takes past days but not days to come', async () => {
    const g = await trainingGym(h);
    const member = await join(g);
    const past = await g.published([g.part()], { date: g.day(-20) });
    const future = await g.published([g.part()], { date: g.day(1) });
    expect((await g.log(member, past.parts[0]!.id, time(1000))).status).toBe(201);
    const early = await g.log(member, future.parts[0]!.id, time(1000));
    expect(early.status).toBe(400);
    expect(early.body.error.message).toMatch(/has not taken place yet/);
  });

  it('logs once however often the request is repeated', async () => {
    const g = await trainingGym(h);
    const [member, other] = [await join(g), await join(g)];
    const workout = await g.published([g.part(), g.part()]);
    const [first, second] = workout.parts.map((p) => p.id) as [string, string];
    const requestId = randomUUID();
    const send = () => g.log(member, first, time(1000), { requestId });
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body).toEqual(a.body);
    expect(await eventsOf(h, g.owner.orgId, 'result.logged')).toHaveLength(1);

    const again = await g.log(member, first, time(900));
    expect(again).toMatchObject({ status: 409, body: { error: { code: 'already_logged' } } });
    const changed = async (ms: number, extra: object = {}) => {
      const res = await g.log(member, first, time(ms), { requestId, ...extra });
      return res.status === 409 ? res.body.error.code : res.status;
    };
    for (const extra of [{ note: 'Hot' }, { private: true }, { sessionId: randomUUID() }]) expect(await changed(1000, extra)).toBe('already_sent');
    expect(await changed(900)).toBe('already_sent');
    // Edited since, it no longer tells what was sent first.
    await call(member, 'PATCH', `${g.my}/results/${a.body.result.id}`, { score: time(800) });
    expect(await changed(1000)).toBe(201);

    expect((await g.log(member, second, time(900), { requestId })).status).toBe(409);
    expect((await g.log(other, first, time(900), { requestId })).status).toBe(409);
  });

  it('attaches the class they went to, unless told otherwise', async () => {
    const g = await trainingGym(h);
    const workout = await g.published([g.part()], { date: g.day(-1) });
    const partId = workout.parts[0]!.id;
    const session = async (name: string, date: string, programId: string | null) => {
      const series = await h.db.pool.query(
        `insert into class_series (org_id, location_id, name, weekdays, start_time, duration_minutes, capacity, starts_on, program_id)
         values ($1, $2, $3, '{1}', '12:00', 60, 10, $4, $5) returning id`,
        [g.owner.orgId, g.locationId, name, date, programId],
      );
      const { rows } = await h.db.pool.query(
        `insert into class_sessions (org_id, location_id, series_id, name, starts_at, ends_at, capacity)
         values ($1, $2, $3, $4, ($5::date + time '12:00') at time zone 'America/New_York', ($5::date + time '13:00') at time zone 'America/New_York', 10) returning id`,
        [g.owner.orgId, g.locationId, series.rows[0].id, name, date],
      );
      return rows[0].id as string;
    };
    const book = (m: Member, sessionId: string, status = 'booked') =>
      h.db.pool.query('insert into reservations (org_id, session_id, person_id, status) values ($1, $2, $3, $4)', [g.owner.orgId, sessionId, m.personId, status]);
    const yoga = await session('Yoga', g.day(-1), null);
    const open = await session('Open gym', g.day(-1), null);
    const noon = await session('Noon', g.day(-1), g.programId);
    const otherDay = await session('Noon', g.day(-2), g.programId);
    const sessionOf = async (m: Member, extra: object = {}) => {
      const res = await g.log(m, partId, time(1000), extra);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.result.sessionId;
    };

    const both = await join(g);
    await Promise.all([yoga, noon, otherDay].map((s) => book(both, s)));
    expect(await sessionOf(both)).toBe(noon);
    const single = await join(g);
    await h.db.pool.query("insert into checkins (org_id, person_id, session_id, location_id, method) values ($1, $2, $3, $4, 'app')", [g.owner.orgId, single.personId, yoga, g.locationId]);
    expect(await sessionOf(single)).toBe(yoga);
    const unclear = await join(g);
    await Promise.all([yoga, open].map((s) => book(unclear, s)));
    expect(await sessionOf(unclear)).toBeNull();
    const waiting = await join(g);
    await book(waiting, noon, 'waitlisted');
    expect(await sessionOf(waiting)).toBeNull();
    const chosen = await join(g);
    await book(chosen, noon);
    expect(await sessionOf(chosen, { sessionId: null })).toBeNull();
    expect((await g.log(await join(g), partId, time(1), { sessionId: otherDay })).status).toBe(400);

    const board = (await call(both, 'GET', `${g.my}/workout-parts/${partId}/leaderboard?sessionId=${noon}`)).body;
    expect(board.entries).toHaveLength(1);
    expect(board.filters.sessions.map((s: { name: string }) => s.name).sort()).toEqual(['Noon', 'Yoga']);
  });
});

describe('changing a result', () => {
  it('lets members change and delete their own only', async () => {
    const g = await trainingGym(h);
    const [member, other] = [await join(g), await join(g)];
    const workout = await g.published([g.part({ scoring: 'load', levels: g.bothLevels })]);
    const { result } = (await g.log(member, workout.parts[0]!.id, lifted([5, 100], [5, 105]), { levelId: g.rx, note: 'Hard' })).body;
    const url = `${g.my}/results/${result.id}`;

    const changed = await call(member, 'PATCH', url, { score: lifted([3, 90]), levelId: g.scaled, private: true, note: '' });
    expect(changed.body.result).toMatchObject({ score: lifted([3, 90]), level: { name: 'Scaled' }, private: true, note: null });
    expect((await call(member, 'PATCH', url, { note: 'Only this' })).body.result).toMatchObject({ score: lifted([3, 90]), private: true, note: 'Only this' });
    expect((await call(member, 'PATCH', url, { score: time(1) })).status).toBe(400);
    expect((await call(member, 'PATCH', url, { levelId: null })).status).toBe(400);

    expect((await call(other, 'PATCH', url, { note: 'x' })).status).toBe(404);
    expect((await call(other, 'DELETE', url)).status).toBe(404);
    expect((await call(member, 'DELETE', url)).status).toBe(204);
    expect((await call(member, 'DELETE', url)).status).toBe(404);
    expect((await today(g, member)).parts[0].myResult).toBeNull();
    expect(await eventsOf(h, g.owner.orgId, 'result.updated')).toHaveLength(2);
    expect(await eventsOf(h, g.owner.orgId, 'result.deleted')).toMatchObject([{ personId: member.personId, workoutId: workout.id, private: true }]);
    // The place is free again.
    expect((await g.log(member, workout.parts[0]!.id, lifted([1, 100]), { levelId: g.rx })).status).toBe(201);
  });

  it('lets coaches log for members and see private results, and front desk neither', async () => {
    const g = await trainingGym(h);
    const [coach, desk, member] = [await addStaff(h, g.owner, 'Coach'), await addStaff(h, g.owner, 'Front desk'), await join(g)];
    const workout = await g.published([g.part()]);
    const post = `${g.at}/workout-parts/${workout.parts[0]!.id}/results`;
    const body = { requestId: randomUUID(), personId: member.personId, score: time(5000) };
    expect((await call(desk, 'POST', post, body)).status).toBe(403);
    const logged = await call(coach, 'POST', post, body);
    expect(logged.status).toBe(201);
    expect((await call(coach, 'POST', post, { ...body, requestId: randomUUID(), personId: randomUUID() })).status).toBe(404);

    const mine = (await today(g, member)).parts[0].myResult;
    expect(mine.score).toEqual(time(5000));
    await call(member, 'PATCH', `${g.my}/results/${mine.id}`, { private: true });
    const list = `${g.at}/workouts/${workout.id}/results`;
    expect((await call(coach, 'PATCH', `${g.at}/results/${mine.id}`, { private: false })).status).toBe(403);
    expect((await call(coach, 'GET', list)).body).toMatchObject([{ private: true, person: { id: member.personId } }]);
    expect((await call(desk, 'GET', list)).status).toBe(403);
    expect((await call(coach, 'PATCH', `${g.at}/results/${mine.id}`, { score: time(4000) })).body.result).toMatchObject({ score: time(4000), private: true });

    for (const path of ['records', 'results', `records/movements/${g.movement('Deadlift')}`]) {
      expect((await call(coach, 'GET', `${g.at}/people/${member.personId}/${path}`)).status, path).toBe(200);
      expect((await call(desk, 'GET', `${g.at}/people/${member.personId}/${path}`)).status, path).toBe(403);
      expect((await call(coach, 'GET', `${g.at}/people/${randomUUID()}/${path}`)).status, path).toBe(404);
    }
    expect((await call(desk, 'DELETE', `${g.at}/results/${mine.id}`)).status).toBe(403);
    expect((await call(coach, 'DELETE', `${g.at}/results/${mine.id}`)).status).toBe(204);
  });

  it('keeps gyms apart', async () => {
    const [g, other] = [await trainingGym(h), await trainingGym(h)];
    const member = await join(g);
    const workout = await g.published([g.part()]);
    const { result } = (await g.log(member, workout.parts[0]!.id, time(5000))).body;
    const partId = workout.parts[0]!.id;
    expect((await call(other.owner, 'PATCH', `${other.at}/results/${result.id}`, { note: 'x' })).status).toBe(404);
    expect((await call(other.owner, 'GET', `${other.at}/workout-parts/${partId}/leaderboard`)).status).toBe(404);
    const theirs = await join(other);
    expect((await other.log(theirs, partId, time(1))).status).toBe(404);
    expect((await call(theirs, 'GET', `${g.my}/workouts?from=${g.today}&to=${g.today}`)).status).toBe(404);
    expect((await call(await registerOwner(h), 'GET', `${g.at}/people/${member.personId}/records`)).status).toBe(404);
  });
});

describe('leaderboards', () => {
  const board = async (g: TrainingGym, viewer: Member, partId: string, query = '') => (await call(viewer, 'GET', `${g.my}/workout-parts/${partId}/leaderboard${query}`)).body;
  const short = (b: { entries: Array<{ rank: number; name: string }> }) => b.entries.map((e) => `${e.rank} ${e.name}`);

  async function field() {
    const g = await trainingGym(h);
    const workout = await g.published([g.part({ timeCapSeconds: 600, levels: g.bothLevels })]);
    const partId = workout.parts[0]!.id;
    const entries: Array<[string, Score, string]> = [
      ['Ana', time(300_000), g.rx],
      ['Ben', time(300_000), g.rx],
      ['Cal', time(null, 5), g.rx],
      ['Dee', time(200_000), g.scaled],
    ];
    const members = [];
    for (const [name, score, levelId] of entries) {
      const m = await join(g);
      await rename(m, name, 'Smith');
      expect((await g.log(m, partId, score, { levelId })).status).toBe(201);
      members.push(m);
    }
    return { g, partId, members: members as [Member, Member, Member, Member] };
  }

  it('ranks by the shared ordering, with Rx first only if the gym wants that', async () => {
    const { g, partId, members } = await field();
    const seen = await board(g, members[1], partId);
    expect(short(seen)).toEqual(['1 Ana S.', '1 Ben S.', '3 Cal S.', '4 Dee S.']);
    expect(seen.entries.map((e: { isMe: boolean }) => e.isMe)).toEqual([false, true, false, false]);
    expect(short(await board(g, members[0], partId, `?levelId=${g.scaled}`))).toEqual(['1 Dee S.']);

    const staff = (await call(g.owner, 'GET', `${g.at}/workout-parts/${partId}/leaderboard`)).body;
    expect(staff.entries[0].name).toBe('Ana S.');
    // What the board says is what the shared function says about the same results.
    const positions = new Map([[g.rx, 0], [g.scaled, 1]]);
    const again = rankResults(staff.entries.map((e: { score: Score; level: { id: string } }) => ({ ...e, levelPosition: positions.get(e.level.id)! })), true);
    expect(again.map((e) => e.rank)).toEqual(staff.entries.map((e: { rank: number }) => e.rank));

    await call(g.owner, 'PATCH', `${g.at}/training-settings`, { levelsFirst: false });
    expect(short(await board(g, members[0], partId))).toEqual(['1 Dee S.', '2 Ana S.', '2 Ben S.', '4 Cal S.']);
  });

  it('never shows private results or people who opted out, but tells them their own', async () => {
    const { g, partId, members } = await field();
    const [ana, ben, cal, dee] = members;
    await call(ana, 'PATCH', `${g.my}/training`, { showOnLeaderboards: false });
    const mine = (await today(g, cal)).parts[0].myResult;
    await call(cal, 'PATCH', `${g.my}/results/${mine.id}`, { private: true });

    expect(short(await board(g, ben, partId))).toEqual(['1 Ben S.', '2 Dee S.']);
    expect((await board(g, ben, partId)).hidden).toBeNull();
    expect(await board(g, ana, partId)).toMatchObject({ entries: [{ name: 'Ben S.' }, { name: 'Dee S.' }], hidden: { reason: 'opted_out', score: time(300_000) } });
    expect(await board(g, cal, partId)).toMatchObject({ hidden: { reason: 'private', score: time(null, 5) } });
    // Staff show this board on a screen, so it hides them there too.
    expect((await call(g.owner, 'GET', `${g.at}/workout-parts/${partId}/leaderboard`)).body.entries).toHaveLength(2);

    // A gym that leaves people out by default lists only those who chose to be.
    await call(g.owner, 'PATCH', `${g.at}/training-settings`, { showOnLeaderboards: false });
    await call(dee, 'PATCH', `${g.my}/training`, { showOnLeaderboards: true });
    expect(short(await board(g, ben, partId))).toEqual(['1 Dee S.']);
  });

  it('filters by the groups members put themselves in', async () => {
    const { g, partId, members } = await field();
    const saved = await call(g.owner, 'PATCH', `${g.at}/training-settings`, { divisions: [{ name: 'Masters' }, { name: 'Women' }] });
    const [masters, women] = saved.body.divisions as [{ id: string }, { id: string }];
    const chosen = await call(members[0], 'PATCH', `${g.my}/training`, { divisionIds: [women.id, women.id] });
    expect(chosen.body.divisions).toEqual([{ id: masters.id, name: 'Masters', mine: false }, { id: women.id, name: 'Women', mine: true }]);
    await call(members[2], 'PATCH', `${g.my}/training`, { divisionIds: [masters.id, women.id] });
    expect(short(await board(g, members[1], partId, `?divisionId=${women.id}`))).toEqual(['1 Ana S.', '2 Cal S.']);
    await call(members[0], 'PATCH', `${g.my}/training`, { divisionIds: [] });
    expect(short(await board(g, members[1], partId, `?divisionId=${women.id}`))).toEqual(['1 Cal S.']);
    expect((await call(members[0], 'PATCH', `${g.my}/training`, { divisionIds: [randomUUID()] })).status).toBe(400);
  });
});

describe('personal records', () => {
  /** Log a lift of the back squat on a day, and return the answer. */
  async function squatter() {
    const g = await trainingGym(h);
    const member = await join(g);
    const movementId = g.movement('Back squat');
    const squat = async (day: number, score: Score) => {
      const workout = await g.published([g.part({ title: 'Squat', scoring: 'load', movementId })], { date: g.day(day) });
      const res = await g.log(member, workout.parts[0]!.id, score);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res;
    };
    const maxes = async () => {
      const { movements } = (await call(member, 'GET', `${g.my}/records`)).body;
      return Object.fromEntries((movements[0]?.maxes ?? []).map((m: { reps: number; lift: { grams: number } }) => [m.reps, m.lift.grams / 1000]));
    };
    return { g, member, movementId, squat, maxes };
  }

  it('are detected when logging and put back when the result is deleted or corrected', async () => {
    const { g, member, squat, maxes } = await squatter();
    expect(made(await squat(-10, lifted([5, 100])))).toEqual(['5 first']);
    expect(made(await squat(-9, lifted([5, 95], [3, 100])))).toEqual([]);
    const best = await squat(-8, lifted([5, 105], [1, 120]));
    expect(made(best)).toEqual(['1 improved', '5 improved']);
    expect(await maxes()).toEqual({ 1: 120, 3: 105, 5: 105 });

    const url = `${g.my}/results/${best.body.result.id}`;
    expect((await call(member, 'PATCH', url, { score: lifted([5, 102.5], [1, 90]) })).body.records).toEqual([]);
    expect(await maxes()).toEqual({ 1: 102.5, 3: 102.5, 5: 102.5 });
    expect((await call(member, 'PATCH', url, { note: 'Belt' })).body.records).toEqual([]);
    expect(made(await call(member, 'PATCH', url, { score: lifted([5, 107.5], [1, 90]) }))).toEqual(['5 improved']);
    await call(member, 'DELETE', url);
    expect(await maxes()).toEqual({ 3: 100, 5: 100 });

    const events = await eventsOf(h, g.owner.orgId, 'record.set');
    // Two records of one result are announced at the same instant, in no particular order.
    expect(events.map((e) => `${e.reps}${e.first ? ' first' : ''}`).sort()).toEqual(['1', '5', '5', '5 first']);
    expect(events[0]).toMatchObject({ personId: member.personId, name: 'Back squat', benchmarkId: null, liftId: null, private: false });
  });

  it('do not count a correction of the only result as news', async () => {
    const { g, member, squat } = await squatter();
    const only = await squat(0, lifted([5, 100]));
    expect((await call(member, 'PATCH', `${g.my}/results/${only.body.result.id}`, { score: lifted([5, 110]) })).body.records).toEqual([]);
  });

  it('answers a repeated request with the same records', async () => {
    const { g, member, movementId } = await squatter();
    const workout = await g.published([g.part({ scoring: 'load', movementId })]);
    const requestId = randomUUID();
    const send = () => g.log(member, workout.parts[0]!.id, lifted([2, 80]), { requestId });
    const first = await send();
    expect(made(first)).toEqual(['2 first']);
    expect((await send()).body).toEqual(first.body);
    for (const score of [lifted([2, 85]), lifted([3, 80]), lifted([2, 80], [2, 80])]) {
      expect(await g.log(member, workout.parts[0]!.id, score, { requestId })).toMatchObject({ status: 409, body: { error: { code: 'already_sent' } } });
    }
    expect(await eventsOf(h, g.owner.orgId, 'record.set')).toHaveLength(1);
  });

  it('claims a record once when two results arrive together', async () => {
    const { g, member, movementId, squat } = await squatter();
    await squat(-1, lifted([1, 100]));
    const workout = await g.published([g.part({ scoring: 'load', movementId }), g.part({ scoring: 'load', movementId })]);
    const both = await Promise.all(workout.parts.map((p) => g.log(member, p.id, lifted([1, 110]))));
    expect(both.flatMap(made)).toEqual(['1 improved']);
  });

  it('include lifts added by hand', async () => {
    const { g, member, movementId, squat, maxes } = await squatter();
    await squat(-1, lifted([1, 100]));
    const lift = { requestId: randomUUID(), movementId, reps: 1, ...kg(130), performedOn: g.day(-400) };
    const added = await call(member, 'POST', `${g.my}/lifts`, lift);
    expect(added).toMatchObject({ status: 201, body: { records: [{ kind: 'improved', reps: 1, name: 'Back squat' }] } });
    expect((await call(member, 'POST', `${g.my}/lifts`, lift)).body).toEqual(added.body);
    for (const change of [{ reps: 2 }, kg(140), { performedOn: g.day(-401) }]) {
      expect(await call(member, 'POST', `${g.my}/lifts`, { ...lift, ...change })).toMatchObject({ status: 409, body: { error: { code: 'already_sent' } } });
    }
    expect(await maxes()).toEqual({ 1: 130 });
    const history = (await call(member, 'GET', `${g.my}/records/movements/${movementId}`)).body;
    expect(history.lifts).toMatchObject([{ grams: 100_000, workoutTitle: 'Tuesday', manualLiftId: null }, { grams: 130_000, workoutTitle: null, manualLiftId: added.body.id }]);

    const refuse = async (change: object, actor = member) => (await call(actor, 'POST', `${g.my}/lifts`, { ...lift, requestId: randomUUID(), ...change })).status;
    expect(await refuse({ performedOn: g.day(1) })).toBe(400);
    expect(await refuse({ movementId: g.movement('Run') })).toBe(400);
    expect(await refuse({ movementId: randomUUID() })).toBe(404);
    const other = await join(g);
    expect(await refuse({ requestId: lift.requestId }, other)).toBe(409);
    expect((await call(other, 'DELETE', `${g.my}/lifts/${added.body.id}`)).status).toBe(404);
    expect((await call(member, 'DELETE', `${g.my}/lifts/${added.body.id}`)).status).toBe(204);
    expect(await maxes()).toEqual({ 1: 100 });

    const offered = (await call(member, 'GET', `${g.my}/movements`)).body.map((m: { name: string }) => m.name);
    expect(offered).toContain('Back squat');
    expect(offered).not.toContain('Run');
  });

  it('turn percentages into weights that can be loaded, in the member’s unit', async () => {
    const { g, member, movementId, squat } = await squatter();
    await squat(-5, lifted([3, 100]));
    await g.published([
      g.part({ scoring: 'load', movementId, prescription: [{ sets: 5, reps: 3, percent: 75 }, { sets: 1, reps: 1, percent: null }] }),
      g.part({ scoring: 'load', movementId: g.movement('Deadlift'), prescription: [{ sets: 1, reps: 1, percent: 90 }] }),
    ]);
    await call(member, 'PATCH', `${g.my}/training`, { loadUnit: 'kg' });
    // Three at 100 suggests a single at 110; 75% of that is 82.5.
    const [squatPart, deadlift] = (await today(g, member)).parts;
    expect(squatPart.percentOf).toMatchObject({ grams: 110_000, unit: 'kg', estimatedFrom: { reps: 3, grams: 100_000 } });
    expect(squatPart.workingLoads).toEqual([kg(82.5), null]);
    expect(deadlift).toMatchObject({ percentOf: null, workingLoads: [null] });

    await call(member, 'PATCH', `${g.my}/training`, { loadUnit: 'lb' });
    // 82.5 kg is 181.9 lb, and a bar goes up in steps of 5 lb.
    expect((await today(g, member)).parts[0].workingLoads[0]).toEqual({ grams: 81_647, unit: 'lb' });
  });

  it('compare benchmarks over time', async () => {
    const g = await trainingGym(h);
    const member = await join(g);
    const benchmarkId = await g.benchmark('Dusty', 'time');
    const attempt = async (day: number, ms: number, levelId: string) => {
      const workout = await g.published([g.part({ benchmarkId, levels: g.bothLevels })], { date: g.day(day) });
      return g.log(member, workout.parts[0]!.id, time(ms), { levelId });
    };
    expect(made(await attempt(-30, 300_000, g.scaled))).toEqual(['Dusty first']);
    const rx = await attempt(-20, 400_000, g.rx);
    expect(made(rx)).toEqual(['Dusty improved']);
    const last = await attempt(-10, 390_000, g.scaled);
    expect(made(last)).toEqual([]);

    const url = `${g.my}/records/benchmarks/${benchmarkId}`;
    const history = (await call(member, 'GET', url)).body;
    expect(history).toMatchObject({ benchmark: { name: 'Dusty', scoring: 'time' }, best: { resultId: rx.body.result.id } });
    expect(history.attempts.map((a: { on: string }) => a.on)).toEqual([-10, -20, -30].map(g.day));
    expect((await call(member, 'GET', `${g.my}/records`)).body.benchmarks).toMatchObject([{ benchmark: { name: 'Dusty' }, attempts: 3, best: { level: { name: 'Rx' } } }]);

    // Moving a slower time up to Rx is not a record; a faster one is.
    expect(made(await call(member, 'PATCH', `${g.my}/results/${last.body.result.id}`, { levelId: g.rx }))).toEqual(['Dusty improved']);
    expect(made(await call(member, 'PATCH', `${g.my}/results/${last.body.result.id}`, { levelId: g.scaled }))).toEqual([]);
    await call(member, 'DELETE', `${g.my}/results/${rx.body.result.id}`);
    expect((await call(member, 'GET', url)).body.best.score).toEqual(time(300_000));
    expect((await call(member, 'GET', `${g.my}/records/benchmarks/${randomUUID()}`)).status).toBe(404);
    expect((await call(member, 'GET', `${g.my}/records/movements/${randomUUID()}`)).status).toBe(404);
    const unseen = await g.benchmark('Untried', 'reps');
    expect((await call(member, 'GET', `${g.my}/records/benchmarks/${unseen}`)).body).toMatchObject({ best: null, attempts: [] });
  });
});
