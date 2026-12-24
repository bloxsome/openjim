import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localDate, weekdayOf } from '../../lib/time.js';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, type Actor, type Harness } from '../../test/harness.js';
import { caller, eventsOf, time, trainingGym, type TrainingGym, type Workout } from '../../test/training.js';

let h: Harness;
let call: ReturnType<typeof caller>;
beforeAll(async () => {
  h = await startHarness();
  call = caller(h);
});
afterAll(() => h.close());

const week = (g: TrainingGym, actor: Actor, base = g.at) => call(actor, 'GET', `${base}/workouts?from=${g.day(-7)}&to=${g.day(14)}`);

describe('what a gym starts with', () => {
  it('has movements, two levels and a program of its own', async () => {
    const g = await trainingGym(h);
    const settings = (await call(g.owner, 'GET', `${g.at}/training-settings`)).body;
    expect(settings).toMatchObject({ loadUnit: 'lb', showOnLeaderboards: true, levelsFirst: true, levels: [{ name: 'Rx' }, { name: 'Scaled' }], divisions: [] });
    const movements = (await call(g.owner, 'GET', `${g.at}/movements`)).body;
    expect(movements.length).toBeGreaterThan(80);
    expect(movements.find((m: { name: string }) => m.name === 'Back squat')).toMatchObject({ category: 'barbell', measure: 'load', active: true });
    expect((await call(g.owner, 'GET', `${g.at}/programs`)).body).toMatchObject([{ name: 'Group classes', timezone: 'America/New_York', publishDaysBefore: 1, publishTime: '20:00' }]);
  });

  it('starts with kilograms outside the United States', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { email: `eu-${randomUUID()}@example.com`, password: 'correct horse battery', name: 'Eva', orgName: 'Kraft', defaultCurrency: 'EUR' },
    });
    const { token, memberships } = res.json();
    const settings = await h.app.inject({ url: `/v1/orgs/${memberships[0].org.id}/training-settings`, headers: { authorization: `Bearer ${token}` } });
    expect(settings.json().loadUnit).toBe('kg');
  });
});

describe('settings, movements, programs and benchmarks', () => {
  it('reorders, renames, adds and retires levels', async () => {
    const g = await trainingGym(h);
    const saved = await call(g.owner, 'PATCH', `${g.at}/training-settings`, {
      loadUnit: 'kg',
      levels: [{ id: g.rx, name: 'As prescribed' }, { name: 'Intermediate' }],
      divisions: [{ name: 'Masters 40+' }, { name: 'Teens' }],
    });
    expect(saved.status).toBe(200);
    expect(saved.body.levels.map((l: { name: string }) => l.name)).toEqual(['As prescribed', 'Intermediate']);
    const [masters] = saved.body.divisions;
    const again = await call(g.owner, 'PATCH', `${g.at}/training-settings`, { levels: [{ id: g.scaled, name: 'Scaled' }, { id: g.rx, name: 'Rx' }], divisions: [masters] });
    expect(again.body).toMatchObject({ loadUnit: 'kg', levels: [{ id: g.scaled }, { id: g.rx }], divisions: [{ name: 'Masters 40+' }] });

    expect((await call(g.owner, 'PATCH', `${g.at}/training-settings`, { levels: [] })).status).toBe(400);
    expect((await call(g.owner, 'PATCH', `${g.at}/training-settings`, { levels: [{ name: 'Rx' }, { name: 'rx' }] })).status).toBe(400);
    expect((await call(g.owner, 'PATCH', `${g.at}/training-settings`, { divisions: [{ id: randomUUID(), name: 'Gone' }] })).status).toBe(400);
  });

  it('keeps names unique and edits what is given', async () => {
    const g = await trainingGym(h);
    expect((await call(g.owner, 'POST', `${g.at}/movements`, { name: 'back SQUAT', category: 'barbell', measure: 'load' })).status).toBe(409);
    const added = await call(g.owner, 'POST', `${g.at}/movements`, { name: 'Zercher squat', category: 'barbell', measure: 'load', description: 'In the elbows' });
    expect(added.status).toBe(201);
    const retired = await call(g.owner, 'PATCH', `${g.at}/movements/${added.body.id}`, { active: false });
    expect(retired.body).toMatchObject({ name: 'Zercher squat', description: 'In the elbows', active: false });
    expect((await call(g.owner, 'PATCH', `${g.at}/movements/${added.body.id}`, { name: 'Deadlift' })).status).toBe(409);
    expect((await call(g.owner, 'PATCH', `${g.at}/movements/${randomUUID()}`, { active: false })).status).toBe(404);

    const id = await g.benchmark('Dusty', 'time');
    expect((await call(g.owner, 'POST', `${g.at}/benchmarks`, { name: 'dusty', scoring: 'reps' })).status).toBe(409);
    expect((await call(g.owner, 'PATCH', `${g.at}/benchmarks/${id}`, { name: 'Dusty mile' })).body).toMatchObject({ id, name: 'Dusty mile', scoring: 'time' });
    expect((await call(g.owner, 'PATCH', `${g.at}/benchmarks/${randomUUID()}`, { name: 'Nobody' })).status).toBe(404);
  });

  it('gives a program the time zone of its location, else of the first one', async () => {
    const g = await trainingGym(h);
    const tokyo = (await call(g.owner, 'POST', `${g.at}/locations`, { name: 'Tokyo', timezone: 'Asia/Tokyo' })).body;
    const program = await call(g.owner, 'POST', `${g.at}/programs`, { name: 'Lifting', locationId: tokyo.id, publishDaysBefore: 0, publishTime: '05:00' });
    expect(program).toMatchObject({ status: 201, body: { timezone: 'Asia/Tokyo' } });
    expect((await call(g.owner, 'PATCH', `${g.at}/programs/${program.body.id}`, { locationId: null })).body).toMatchObject({ name: 'Lifting', timezone: 'America/New_York' });
    expect((await call(g.owner, 'PATCH', `${g.at}/programs/${program.body.id}`, { locationId: randomUUID() })).status).toBe(400);
    expect((await call(g.owner, 'POST', `${g.at}/programs`, { name: 'Late', publishTime: '25:00' })).status).toBe(400);

    await call(g.owner, 'PATCH', `${g.at}/programs/${program.body.id}`, { active: false });
    expect((await call(g.owner, 'POST', `${g.at}/workouts`, g.body([], { programId: program.body.id }))).body.error.message).toBe('Lifting is no longer in use');
  });
});

describe('programming', () => {
  it('saves parts in order with everything they carry', async () => {
    const g = await trainingGym(h);
    const squat = g.movement('Back squat');
    const workout = await g.create(
      [
        g.part({ kind: 'warm_up', title: 'Warm-up', scoring: 'none', description: '3 rounds' }),
        g.part({ kind: 'strength', title: 'Squat', scoring: 'load', movementId: squat, prescription: [{ sets: 3, reps: 5, percent: 75 }, { sets: 1, reps: 5, percent: null }] }),
        g.part({ scoring: 'rounds_reps', repsPerRound: 30, levels: g.bothLevels }),
      ],
      { coachNotes: 'Watch their knees', description: 'Heavy day' },
    );
    expect(workout).toMatchObject({ status: 'draft', publishAt: null, visible: false, resultCount: 0, coachNotes: 'Watch their knees', program: { name: 'Group classes' } });
    expect(workout.parts.map((p) => p.title)).toEqual(['Warm-up', 'Squat', 'Metcon']);
    expect(workout.parts[1]).toMatchObject({ movement: { id: squat, name: 'Back squat' }, prescription: [{ sets: 3, reps: 5, percent: 75 }, { percent: null }] });
    expect(workout.parts[2]!.levels).toEqual([
      { levelId: g.rx, name: 'Rx', description: '43 kg' },
      { levelId: g.scaled, name: 'Scaled', description: null },
    ]);
    expect(await eventsOf(h, g.owner.orgId, 'workout.created')).toEqual([{ workoutId: workout.id, programId: g.programId, date: g.today, title: 'Tuesday' }]);
  });

  it('reorders, edits, adds and removes parts on save', async () => {
    const g = await trainingGym(h);
    const workout = await g.create([g.part({ title: 'A' }), g.part({ title: 'B', levels: g.bothLevels }), g.part({ title: 'C' })]);
    const [a, b] = workout.parts;
    const saved = await call(g.owner, 'PUT', `${g.at}/workouts/${workout.id}`, g.body([
      g.part({ id: b!.id, title: 'B2', levels: [{ levelId: g.scaled, description: 'Lighter' }] }),
      g.part({ title: 'New' }),
      g.part({ id: a!.id, title: 'A' }),
    ], { title: 'Changed' }));
    expect(saved.status).toBe(200);
    expect(saved.body.title).toBe('Changed');
    expect(saved.body.parts.map((p: { title: string }) => p.title)).toEqual(['B2', 'New', 'A']);
    expect(saved.body.parts[0]).toMatchObject({ id: b!.id, levels: [{ levelId: g.scaled, description: 'Lighter' }] });
    expect((await call(g.owner, 'PUT', `${g.at}/workouts/${workout.id}`, g.body([g.part({ id: randomUUID() })]))).status).toBe(400);
    expect((await call(g.owner, 'PUT', `${g.at}/workouts/${randomUUID()}`, g.body([]))).status).toBe(404);
  });

  it('does not overwrite what someone else saved in the meantime', async () => {
    const g = await trainingGym(h);
    const workout = await g.create([g.part({ title: 'A' })]);
    const save = (title: string, updatedAt: string) => call(g.owner, 'PUT', `${g.at}/workouts/${workout.id}`, { ...g.body([g.part({ title })]), updatedAt });
    const first = await save('First', workout.updatedAt);
    expect(first.status).toBe(200);
    const second = await save('Second', workout.updatedAt);
    expect([second.status, second.body.error.message]).toEqual([409, expect.stringContaining('Someone else has changed this workout')]);
    expect((await call(g.owner, 'GET', `${g.at}/workouts/${workout.id}`)).body.parts).toMatchObject([{ title: 'First' }]);
    expect((await save('Third', first.body.updatedAt)).status).toBe(200);
  });

  it('refuses parts that contradict themselves', async () => {
    const g = await trainingGym(h);
    const benchmarkId = await g.benchmark('Row test', 'distance');
    const bad: Array<[object, RegExp]> = [
      [{ scoring: 'reps', timeCapSeconds: 600 }, /time cap/],
      [{ scoring: 'time', repsPerRound: 30 }, /reps per round/],
      [{ scoring: 'none', levels: g.bothLevels }, /no score/],
      [{ levels: [g.bothLevels[0], g.bothLevels[0]] }, /twice/],
      [{ scoring: 'load', prescription: [{ sets: 1, reps: 1, percent: 90 }] }, /Choose a movement/],
      [{ benchmarkId }, /scored like the benchmark Row test/],
      [{ movementId: randomUUID() }, /Unknown movement/],
      [{ benchmarkId: randomUUID() }, /Unknown benchmark/],
      [{ levels: [{ levelId: randomUUID(), description: null }] }, /Unknown scaling level/],
    ];
    for (const [fields, message] of bad) {
      const res = await call(g.owner, 'POST', `${g.at}/workouts`, g.body([g.part(fields)]));
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(message);
    }
  });

  it('has one workout per program and date', async () => {
    const g = await trainingGym(h);
    await g.create([]);
    const other = await g.create([], { date: g.day(1) });
    const second = await call(g.owner, 'POST', `${g.at}/workouts`, g.body([]));
    expect(second.status).toBe(409);
    expect(second.body.error.message).toMatch(/^Group classes already has a workout on /);
    expect((await call(g.owner, 'PUT', `${g.at}/workouts/${other.id}`, g.body([]))).status).toBe(409);
  });

  it('lists a limited range of days', async () => {
    const g = await trainingGym(h);
    const program = (await call(g.owner, 'POST', `${g.at}/programs`, { name: 'Lifting' })).body;
    await g.create([], { date: g.day(1), title: 'Second' });
    await g.create([], { title: 'First' });
    await g.create([], { title: 'Lifting day', programId: program.id });
    const titles = async (query: string) => (await call(g.owner, 'GET', `${g.at}/workouts?${query}`)).body.map((w: Workout) => w.title);
    expect(await titles(`from=${g.today}&to=${g.day(1)}`)).toEqual(['First', 'Lifting day', 'Second']);
    expect(await titles(`from=${g.today}&to=${g.today}&programId=${program.id}`)).toEqual(['Lifting day']);
    expect((await call(g.owner, 'GET', `${g.at}/workouts?from=${g.day(1)}&to=${g.today}`)).status).toBe(400);
    expect((await call(g.owner, 'GET', `${g.at}/workouts?from=${g.today}&to=${g.day(62)}`)).status).toBe(400);
  });
});

describe('publishing', () => {
  it('hides a workout from members until its time, and never shows coach notes', async () => {
    const g = await trainingGym(h);
    const member = await addMemberWithAccount(h, g.owner.orgId);
    const workout = await g.create([g.part()], { coachNotes: 'SECRET-NOTE', date: g.today });
    expect((await week(g, member, g.my)).body).toEqual([]);

    const later = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [workout.id], at: later });
    expect(scheduled.body[0]).toMatchObject({ status: 'published', publishAt: later, visible: false });
    expect((await week(g, member, g.my)).body).toEqual([]);
    expect((await call(member, 'GET', `${g.my}/workout-parts/${workout.parts[0]!.id}/leaderboard`)).status).toBe(404);
    expect((await g.log(member, workout.parts[0]!.id, time(1000))).status).toBe(404);
    expect((await call(g.owner, 'GET', `${g.at}/workout-display?programId=${g.programId}`)).body).toEqual({ today: g.today, workout: null });

    await call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [workout.id], at: 'now' });
    const visible = await week(g, member, g.my);
    expect(visible.body).toHaveLength(1);
    const display = await call(g.owner, 'GET', `${g.at}/workout-display?programId=${g.programId}`);
    expect(display.body.workout.id).toBe(workout.id);
    for (const shown of [visible.body, display.body]) {
      expect(JSON.stringify(shown)).not.toContain('SECRET-NOTE');
      expect(JSON.stringify(shown)).not.toContain('coachNotes');
    }

    const hidden = await call(g.owner, 'POST', `${g.at}/workouts/${workout.id}/unpublish`);
    expect(hidden.body).toMatchObject({ status: 'draft', publishAt: null });
    expect((await week(g, member, g.my)).body).toEqual([]);
  });

  it('follows the program’s publish time on the gym’s clock, across daylight-saving changes', async () => {
    const g = await trainingGym(h);
    // New York clocks go forward on 14 March 2027.
    const before = await g.create([], { date: '2027-03-14' });
    const after = await g.create([], { date: '2027-03-15' });
    const res = await call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [after.id, before.id, before.id] });
    expect(res.body.map((w: Workout) => w.publishAt)).toEqual(['2027-03-14T01:00:00.000Z', '2027-03-15T00:00:00.000Z']);

    // Moved, it follows the time of its new date.
    const moved = await call(g.owner, 'PUT', `${g.at}/workouts/${before.id}`, g.body([], { date: '2027-07-04' }));
    expect(moved.body.publishAt).toBe('2027-07-04T00:00:00.000Z');
    // Edited in place, it keeps the time it was given.
    await call(g.owner, 'PATCH', `${g.at}/programs/${g.programId}`, { publishTime: '06:00' });
    expect((await call(g.owner, 'PUT', `${g.at}/workouts/${before.id}`, g.body([], { date: '2027-07-04', title: 'Holiday' }))).body.publishAt).toBe('2027-07-04T00:00:00.000Z');
    expect((await call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [randomUUID()] })).status).toBe(404);
  });

  it('announces each workout once, when members can see it', async () => {
    const g = await trainingGym(h);
    const now = await g.published([]);
    const announced = () => eventsOf(h, g.owner.orgId, 'workout.published').then((e) => e.map((p) => p.workoutId));
    expect(await announced()).toEqual([now.id]);

    const later = await g.create([], { date: g.day(3) });
    const [scheduled] = (await call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [later.id] })).body;
    const due = new Date(scheduled.publishAt);
    await h.runJob('workouts.publish', new Date(due.getTime() - 1000));
    expect(await announced()).toEqual([now.id]);
    await Promise.all([h.runJob('workouts.publish', due), h.runJob('workouts.publish', due)]);
    await h.runJob('workouts.publish', new Date(due.getTime() + 60_000));
    expect(await announced()).toEqual([now.id, later.id]);

    // Hidden and published again is not news.
    await call(g.owner, 'POST', `${g.at}/workouts/${now.id}/unpublish`);
    await call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [now.id], at: 'now' });
    expect(await announced()).toEqual([now.id, later.id]);
  });
});

describe('copying', () => {
  it('copies a week to another one and to another program, as drafts, and can be repeated safely', async () => {
    const g = await trainingGym(h);
    const lifting = (await call(g.owner, 'POST', `${g.at}/programs`, { name: 'Lifting' })).body;
    await g.published([g.part({ title: 'Mon', levels: g.bothLevels, timeCapSeconds: 600 })], { date: g.day(-7), coachNotes: 'Notes' });
    await g.published([g.part({ title: 'Wed' })], { date: g.day(-5) });
    await g.create([], { date: g.day(2), title: 'Already here' });

    const copy = { fromProgramId: g.programId, from: g.day(-7), to: g.day(-1), toProgramId: g.programId, toDates: [g.today] };
    const first = await call(g.owner, 'POST', `${g.at}/workouts/copy`, copy);
    expect(first.status).toBe(200);
    expect(first.body.skippedDates).toEqual([g.day(2)]);
    expect(first.body.created).toHaveLength(1);
    expect(first.body.created[0]).toMatchObject({ date: g.today, status: 'draft', coachNotes: 'Notes', parts: [{ title: 'Mon', timeCapSeconds: 600, levels: [{ name: 'Rx' }, { name: 'Scaled' }] }] });
    expect((await call(g.owner, 'POST', `${g.at}/workouts/copy`, copy)).body).toEqual({ created: [], skippedDates: [g.today, g.day(2)] });

    const across = await call(g.owner, 'POST', `${g.at}/workouts/copy`, { ...copy, toProgramId: lifting.id, toDates: [g.day(7), g.day(14), g.day(7)] });
    expect(across.body.created.map((w: Workout) => [w.program.name, w.date])).toEqual([7, 9, 14, 16].map((n) => ['Lifting', g.day(n)]));
    expect((await call(g.owner, 'POST', `${g.at}/workouts/copy`, { ...copy, from: g.day(-30), to: g.day(-29) })).status).toBe(400);
  });

  it('leaves out levels the gym has retired', async () => {
    const g = await trainingGym(h);
    await g.create([g.part({ levels: g.bothLevels })]);
    await call(g.owner, 'PATCH', `${g.at}/training-settings`, { levels: [{ id: g.rx, name: 'Rx' }] });
    const res = await call(g.owner, 'POST', `${g.at}/workouts/copy`, { fromProgramId: g.programId, from: g.today, to: g.today, toProgramId: g.programId, toDates: [g.day(1)] });
    expect(res.body.created[0].parts[0].levels.map((l: { name: string }) => l.name)).toEqual(['Rx']);
  });

  it('offers a benchmark as it was last programmed', async () => {
    const g = await trainingGym(h);
    const benchmarkId = await g.benchmark('Dusty', 'time');
    await g.create([g.part({ benchmarkId, description: 'Old', levels: g.bothLevels })], { date: g.day(-30) });
    await g.create([g.part({ benchmarkId, description: 'New' })], { date: g.day(-1) });
    const [benchmark] = (await call(g.owner, 'GET', `${g.at}/benchmarks`)).body;
    expect(benchmark).toMatchObject({ name: 'Dusty', timesUsed: 2, lastDate: g.day(-1), latest: { description: 'New', benchmark: { name: 'Dusty' } } });
  });
});

describe('once members have logged results', () => {
  it('protects what the results depend on and lets the rest change', async () => {
    const g = await trainingGym(h);
    const member = await addMemberWithAccount(h, g.owner.orgId);
    const workout = await g.published([g.part({ levels: g.bothLevels }), g.part({ title: 'Free' })]);
    const [part, free] = workout.parts;
    expect((await g.log(member, part!.id, time(60_000), { levelId: g.rx })).status).toBe(201);
    const url = `${g.at}/workouts/${workout.id}`;
    const save = (parts: object[], fields = {}) => call(g.owner, 'PUT', url, g.body(parts as never, fields));
    const kept = g.part({ id: part!.id, levels: g.bothLevels });

    const refusals: Array<[Promise<{ status: number; body: { error: { message: string } } }>, RegExp]> = [
      [save([]), /cannot be removed/],
      [save([{ ...kept, scoring: 'reps' }]), /scoring cannot change/],
      [save([{ ...kept, levels: [g.bothLevels[1]] }]), /level you removed/],
      [save([kept], { date: g.day(1) }), /cannot move/],
      [call(g.owner, 'DELETE', url), /cannot be deleted/],
      [call(g.owner, 'POST', `${url}/unpublish`), /cannot be hidden/],
      [call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [workout.id], at: '2099-01-01T00:00:00Z' }), /cannot be hidden/],
    ];
    for (const [request, message] of refusals) {
      const res = await request;
      expect(res.status).toBe(409);
      expect(res.body.error.message).toMatch(message);
    }
    // A refused save leaves everything as it was.
    expect((await call(g.owner, 'GET', url)).body).toMatchObject({ resultCount: 1, parts: [{ id: part!.id, levels: [{}, {}] }, { id: free!.id }] });

    const allowed = await save([{ ...kept, title: 'Renamed', levels: [g.bothLevels[0]] }]);
    expect(allowed.body.parts).toMatchObject([{ title: 'Renamed', levels: [{ name: 'Rx' }] }]);
  });

  it('deletes a workout without results', async () => {
    const g = await trainingGym(h);
    const workout = await g.create([g.part()]);
    expect((await call(g.owner, 'DELETE', `${g.at}/workouts/${workout.id}`)).status).toBe(204);
    expect((await call(g.owner, 'GET', `${g.at}/workouts/${workout.id}`)).status).toBe(404);
    expect(await eventsOf(h, g.owner.orgId, 'workout.deleted')).toHaveLength(1);
  });
});

describe('the workout of a class', () => {
  it('is that of the class’s program on its local date', async () => {
    const g = await trainingGym(h);
    const member = await addMemberWithAccount(h, g.owner.orgId);
    const date = g.day(2);
    // Late enough in New York that the date in UTC is already the next day.
    const series = await call(g.owner, 'POST', `${g.at}/class-series`, {
      locationId: g.locationId, name: 'Evening', weekdays: [weekdayOf(date)], startTime: '21:30', durationMinutes: 60, capacity: 10, startsOn: date, endsOn: date, programId: g.programId,
    });
    expect(series.body.programId).toBe(g.programId);
    const { rows } = await h.db.pool.query('select id, starts_at from class_sessions where series_id = $1', [series.body.id]);
    expect(localDate(rows[0].starts_at, 'UTC')).toBe(addDays(date, 1));
    const paths = { staff: `${g.at}/class-sessions/${rows[0].id}/workout`, my: `${g.my}/class-sessions/${rows[0].id}/workout` };

    expect((await call(g.owner, 'GET', paths.staff)).body).toEqual({ workout: null });
    const workout = await g.create([], { date, coachNotes: 'For staff' });
    expect((await call(g.owner, 'GET', paths.staff)).body.workout).toMatchObject({ id: workout.id, coachNotes: 'For staff' });
    expect((await call(member, 'GET', paths.my)).body).toEqual({ workout: null });
    await call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [workout.id], at: 'now' });
    expect((await call(member, 'GET', paths.my)).body.workout.id).toBe(workout.id);

    await call(g.owner, 'PATCH', `${g.at}/class-series/${series.body.id}`, { programId: null });
    expect((await call(member, 'GET', paths.my)).body).toEqual({ workout: null });
    expect((await call(member, 'GET', `${g.my}/class-sessions/${randomUUID()}/workout`)).status).toBe(404);
    expect((await call(g.owner, 'PATCH', `${g.at}/class-series/${series.body.id}`, { programId: randomUUID() })).status).toBe(400);
  });
});

describe('who may program', () => {
  it('lets coaches plan, front desk look, and nobody else in', async () => {
    const g = await trainingGym(h);
    const coach = await addStaff(h, g.owner, 'Coach');
    const desk = await addStaff(h, g.owner, 'Front desk');
    const member = await addMemberWithAccount(h, g.owner.orgId);
    const stranger = await registerOwner(h);

    const made = await call(coach, 'POST', `${g.at}/workouts`, g.body([]));
    expect(made.status).toBe(201);
    const url = `${g.at}/workouts/${made.body.id}`;
    expect((await call(desk, 'GET', url)).status).toBe(200);
    const writes: Array<['POST' | 'PUT' | 'PATCH' | 'DELETE', string, object?]> = [
      ['POST', `${g.at}/workouts`, g.body([])],
      ['PUT', url, g.body([])],
      ['DELETE', url],
      ['POST', `${url}/unpublish`],
      ['POST', `${g.at}/workouts/publish`, { workoutIds: [made.body.id] }],
      ['POST', `${g.at}/workouts/copy`, { fromProgramId: g.programId, from: g.today, to: g.today, toProgramId: g.programId, toDates: [g.day(1)] }],
      ['PATCH', `${g.at}/training-settings`, { loadUnit: 'kg' }],
      ['POST', `${g.at}/movements`, { name: 'X', category: 'cardio', measure: 'time' }],
      ['PATCH', `${g.at}/movements/${g.movement('Run')}`, { active: false }],
      ['POST', `${g.at}/programs`, { name: 'X' }],
      ['PATCH', `${g.at}/programs/${g.programId}`, { name: 'X' }],
      ['POST', `${g.at}/benchmarks`, { name: 'X', scoring: 'time' }],
      ['PATCH', `${g.at}/benchmarks/${randomUUID()}`, { name: 'X' }],
    ];
    for (const [method, path, payload] of writes) {
      expect((await call(desk, method, path, payload)).status, `${method} ${path}`).toBe(403);
      expect((await call(member, method, path, payload)).status, `${method} ${path}`).toBe(404);
      expect((await call(stranger, method, path, payload)).status, `${method} ${path}`).toBe(404);
    }
    expect((await call(member, 'GET', url)).status).toBe(404);
  });

  it('cannot reach into another gym', async () => {
    const g = await trainingGym(h);
    const other = await trainingGym(h);
    const theirs = await other.create([other.part()]);
    expect((await call(g.owner, 'GET', `${g.at}/workouts/${theirs.id}`)).status).toBe(404);
    expect((await call(g.owner, 'POST', `${g.at}/workouts`, g.body([], { programId: other.programId }))).status).toBe(404);
    expect((await call(g.owner, 'POST', `${g.at}/workouts`, g.body([g.part({ movementId: other.movement('Run') })]))).status).toBe(400);
    expect((await call(g.owner, 'POST', `${g.at}/workouts/publish`, { workoutIds: [theirs.id] })).status).toBe(404);
  });
});
