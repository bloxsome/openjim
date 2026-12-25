import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toCsv } from '../../lib/csv.js';
import { addDays } from '../../lib/time.js';
import { coachingKit } from '../../test/coaching.js';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, type Harness } from '../../test/harness.js';

let h: Harness;
let kit: ReturnType<typeof coachingKit>;
beforeAll(async () => {
  h = await startHarness();
  kit = coachingKit(h);
});
afterAll(() => h.close());

const day = (offset: number) => addDays(new Date().toISOString().slice(0, 10), offset);
const at = (offset: number, time = '12:00') => new Date(`${day(offset)}T${time}:00Z`);

async function gym() {
  const owner = await registerOwner(h);
  const ann = await addStaff(h, owner, 'Coach');
  const ben = await addStaff(h, owner, 'Coach');
  await kit.makeCoach(owner, ann, 'Ann');
  await kit.makeCoach(owner, ben, 'Ben');
  const locationId = await kit.addLocation(owner);
  /** A class that has taken place. */
  const taught = async (startsAt: Date, minutes: number, extra: object) => {
    const id = await kit.addClass(owner, locationId, at(3), extra);
    await kit.shift(id, startsAt, minutes);
    return id;
  };
  const rate = (userId: string, body: object) =>
    kit.call(owner, 'POST', `/coaches/${userId}/private/rates`, { role: 'lead', basis: 'class', amount: 3000, effectiveFrom: day(-60), ...body });
  const period = async (from: number, to: number) => (await kit.ok(owner, 'POST', '/pay-periods', { startsOn: day(from), endsOn: day(to) })).id as string;
  const checkIn = async (sessionId: string, count: number) => {
    for (let i = 0; i < count; i++) {
      const m = await addMemberWithAccount(h, owner.orgId);
      await h.db.pool.query(
        "insert into checkins (org_id, person_id, location_id, session_id, method, checked_in_at) select org_id, $2, location_id, id, 'staff', starts_at from class_sessions where id = $1",
        [sessionId, m.personId],
      );
    }
  };
  return { owner, ann, ben, locationId, taught, rate, period, checkIn };
}

describe('hours and pay', () => {
  it('works out classes by the rate of their day: per class, per hour and per head', async () => {
    const { owner, ann, ben, taught, rate, period, checkIn } = await gym();
    await rate(ann.userId, { amount: 3000 });
    await rate(ann.userId, { basis: 'hour', amount: 4001, effectiveFrom: day(-8) });
    await rate(ann.userId, { role: 'assistant', amount: 1000 });
    await rate(ben.userId, { basis: 'head', amount: 250 });
    await taught(at(-9), 90, { coachUserId: ann.userId });
    await taught(at(-8), 90, { coachUserId: ann.userId });
    const full = await taught(at(-7), 60, { coachUserId: ben.userId, assistantUserIds: [ann.userId] });
    await checkIn(full, 3);
    await taught(at(-11), 60, { coachUserId: ann.userId }); // Before the period.
    const canceled = await taught(at(-6), 60, { coachUserId: ann.userId });
    await h.db.pool.query("update class_sessions set status = 'canceled' where id = $1", [canceled]);
    const nobody = await taught(at(-6), 60, {});

    const report = await kit.ok(owner, 'GET', `/pay-periods/${await period(-10, -5)}`);
    expect(report.lines.map((l: Record<string, unknown>) => [l.coachName, l.role, l.basis, l.minutes, l.attended, l.amount])).toEqual([
      ['Ann', 'lead', 'class', 90, 0, 3000],
      ['Ann', 'lead', 'hour', 90, 0, 6002], // 1.5 × 40.01, to the nearest cent
      ['Ann', 'assistant', 'class', 60, 3, 1000],
      ['Ben', 'lead', 'head', 60, 3, 750],
    ]);
    expect(report.totals).toMatchObject([
      { coachName: 'Ann', classes: 3, minutes: 240, amount: 10_002, unrated: 0 },
      { coachName: 'Ben', classes: 1, minutes: 60, amount: 750 },
    ]);
    expect(report.uncoached.map((u: { sessionId: string }) => u.sessionId)).toEqual([nobody]);
  });

  it('puts a class in the period of its own local day', async () => {
    const { owner, ann, period } = await gym();
    const auckland = await kit.addLocation(owner, 'Pacific/Auckland');
    const id = await kit.addClass(owner, auckland, at(3), { coachUserId: ann.userId });
    await kit.shift(id, at(-11, '20:00')); // Already the next morning there.
    expect((await kit.ok(owner, 'GET', `/pay-periods/${await period(-10, -5)}`)).lines).toHaveLength(1);
  });

  it('never changes a closed period, whatever happens to the schedule, names or rates', async () => {
    const { owner, ann, ben, taught, rate, period } = await gym();
    await rate(ann.userId, {});
    const sessionId = await taught(at(-6), 60, { coachUserId: ann.userId });
    const id = await period(-10, -5);
    const correction = { requestId: randomUUID(), userId: ann.userId, minutes: 30, amount: -500, reason: 'Left early' };
    await kit.ok(owner, 'POST', `/pay-periods/${id}/corrections`, correction);
    const once = await kit.ok(owner, 'POST', `/pay-periods/${id}/corrections`, correction);
    expect(once.corrections).toHaveLength(1);
    expect(once.totals).toMatchObject([{ minutes: 90, classAmount: 3000, correctionAmount: -500, amount: 2500 }]);
    for (const change of [{ amount: -50 }, { minutes: 31 }, { reason: 'Left late' }, { userId: ben.userId }]) {
      const changed = await kit.call(owner, 'POST', `/pay-periods/${id}/corrections`, { ...correction, ...change });
      expect([changed.statusCode, changed.json().error.code]).toEqual([409, 'already_sent']);
    }
    expect((await kit.ok(owner, 'GET', `/pay-periods/${id}`)).corrections).toEqual(once.corrections);
    expect((await kit.call(owner, 'POST', `/pay-periods/${id}/corrections`, { ...correction, requestId: randomUUID(), reason: ' ' })).statusCode).toBe(400);
    expect((await kit.call(owner, 'DELETE', `/pay-periods/${id}`)).json().error.message).toContain('has corrections');

    const closed = await kit.ok(owner, 'POST', `/pay-periods/${id}/close`, {});
    expect(closed.period.closedAt).not.toBeNull();
    const csv = (await kit.call(owner, 'GET', `/pay-periods/${id}/export.csv`)).body;

    await kit.ok(owner, 'PUT', `/class-sessions/${sessionId}/coaches`, { coachUserId: ben.userId });
    await kit.makeCoach(owner, ann, 'Renamed');
    await kit.ok(owner, 'POST', `/pay-periods/${id}/close`, {}); // Again does nothing.
    expect(await kit.ok(owner, 'POST', `/pay-periods/${id}/corrections`, correction)).toEqual(closed);
    expect(await kit.ok(owner, 'GET', `/pay-periods/${id}`)).toEqual(closed);
    expect((await kit.call(owner, 'GET', `/pay-periods/${id}/export.csv`)).body).toBe(csv);

    // Neither rates nor corrections reach back into it, and it cannot be removed.
    expect((await rate(ann.userId, { effectiveFrom: day(-5) })).statusCode).toBe(409);
    const { rates } = await kit.ok(owner, 'GET', `/coaches/${ann.userId}/private`);
    expect(rates[0].removable).toBe(false);
    expect((await kit.call(owner, 'DELETE', `/coaches/${ann.userId}/private/rates/${rates[0].id}`)).statusCode).toBe(409);
    expect((await rate(ann.userId, { effectiveFrom: day(-4) })).statusCode).toBe(201);
    expect((await kit.call(owner, 'POST', `/pay-periods/${id}/corrections`, { ...correction, requestId: randomUUID() })).json().error.message).toBe(
      'This period is closed. Enter the correction in the next one',
    );
    expect((await kit.call(owner, 'DELETE', `/pay-periods/${id}`)).statusCode).toBe(409);
    // The database itself refuses, too.
    await h.db.withOrg(owner.orgId, async (tx) => {
      expect((await tx.execute(`delete from pay_periods where id = '${id}'`)).rowCount).toBe(0);
    });
  });

  it('closes only what is over and has rates, unless told to go without them', async () => {
    const { owner, ann, taught, period } = await gym();
    await taught(at(-6), 60, { coachUserId: ann.userId });
    const past = await period(-10, -5);
    const refused = await kit.call(owner, 'POST', `/pay-periods/${past}/close`, {});
    expect(refused.json().error).toEqual({ code: 'missing_rates', message: 'Some of the work has no pay rate: Ann. Add the rates, or close the period with only their hours' });
    expect((await kit.ok(owner, 'POST', `/pay-periods/${past}/close`, { allowMissingRates: true })).totals).toMatchObject([{ minutes: 60, amount: 0, unrated: 1 }]);
    const running = await period(-4, 2);
    expect((await kit.call(owner, 'POST', `/pay-periods/${running}/close`, {})).json().error.message).toContain('not over yet');
    for (const [from, to] of [[-5, -5], [2, 10]] as const) {
      expect((await kit.call(owner, 'POST', '/pay-periods', { startsOn: day(from), endsOn: day(to) })).statusCode).toBe(409);
    }
    expect((await kit.call(owner, 'POST', '/pay-periods', { startsOn: day(10), endsOn: day(200) })).statusCode).toBe(400);
    await kit.ok(owner, 'DELETE', `/pay-periods/${running}`);
  });

  it('loses no correction made while the period is being closed', async () => {
    const { owner, ann, period } = await gym();
    const id = await period(-10, -5);
    const correct = () => kit.call(owner, 'POST', `/pay-periods/${id}/corrections`, { requestId: randomUUID(), userId: ann.userId, amount: 100, reason: 'Bonus' });
    const [a, closed, b] = await Promise.all([correct(), kit.call(owner, 'POST', `/pay-periods/${id}/close`, {}), correct()]);
    expect(closed!.statusCode).toBe(200);
    const accepted = [a, b].filter((r) => r!.statusCode === 201).length;
    const after = await kit.ok(owner, 'GET', `/pay-periods/${id}`);
    expect(after.corrections).toHaveLength(accepted);
    expect(closed!.json().corrections).toHaveLength(accepted);
  });

  it('exports rows that add up to the report and that no spreadsheet runs as a formula', async () => {
    const { owner, ann, ben, taught, rate, period } = await gym();
    await kit.makeCoach(owner, ann, '=A1&HYPERLINK("http://evil.example","Ann")');
    await rate(ann.userId, { basis: 'hour', amount: 3333 });
    await rate(ben.userId, {});
    await taught(at(-6), 50, { coachUserId: ann.userId, name: '+1, "strong"' });
    await taught(at(-7), 60, { coachUserId: ben.userId });
    const id = await period(-10, -5);
    await kit.ok(owner, 'POST', `/pay-periods/${id}/corrections`, { requestId: randomUUID(), userId: ben.userId, minutes: -15, amount: -1050, reason: '@late' });
    const report = await kit.ok(owner, 'GET', `/pay-periods/${id}`);
    const classes = await kit.call(owner, 'GET', `/pay-periods/${id}/export.csv`);
    expect(classes.headers['content-disposition']).toBe(`attachment; filename="pay-classes-${day(-10)}-to-${day(-5)}-draft.csv"`);
    expect(classes.body).toBe(
      [
        '\ufeffCoach,Kind,Date,Start,Class,Location,Role,Minutes,People,Paid,Rate,Amount,Currency,Reason',
        `"'=A1&HYPERLINK(""http://evil.example"",""Ann"")",class,${day(-6)},12:00,"'+1, ""strong""",Gym UTC,lead,50,0,per hour,33.33,27.78,USD,`,
        `Ben,class,${day(-7)},12:00,Yoga,Gym UTC,lead,60,0,per class,30,30,USD,`,
        "Ben,correction,,,,,,-15,,,,-10.5,USD,'@late",
        '',
      ].join('\r\n'),
    );
    const coaches = (await kit.call(owner, 'GET', `/pay-periods/${id}/export.csv?view=coaches`)).body;
    expect(coaches).toContain('Ben,1,0.75,0,30,-10.5,19.5,USD,0\r\n');
    expect(report.totals.reduce((sum: number, t: { amount: number }) => sum + t.amount, 0)).toBe(2778 + 3000 - 1050);
  });

  it('is there for payroll.read, changes with payroll.manage, and stays inside the gym', async () => {
    const { owner, ann, rate, period } = await gym();
    await rate(ann.userId, {});
    const id = await period(-10, -5);
    const role = await kit.ok(owner, 'POST', '/roles', { name: 'Bookkeeper', permissions: ['payroll.read'] });
    const keeper = await addStaff(h, owner, role.name);
    expect((await kit.call(keeper, 'GET', `/pay-periods/${id}`)).statusCode).toBe(200);
    const [{ id: rateId }] = (await kit.ok(keeper, 'GET', `/coaches/${ann.userId}/private`)).rates;
    for (const [method, path, body] of [
      ['POST', '/pay-periods', { startsOn: day(1), endsOn: day(2) }],
      ['POST', `/pay-periods/${id}/close`, {}],
      ['POST', `/pay-periods/${id}/corrections`, { requestId: randomUUID(), userId: ann.userId, amount: 1, reason: 'x' }],
      ['DELETE', `/pay-periods/${id}`, undefined],
      ['POST', `/coaches/${ann.userId}/private/rates`, { role: 'lead', basis: 'class', amount: 1, effectiveFrom: day(1) }],
      ['DELETE', `/coaches/${ann.userId}/private/rates/${rateId}`, undefined],
    ] as const) {
      expect((await kit.call(keeper, method, path, body)).statusCode, `${method} ${path}`).toBe(403);
    }
    const stranger = await registerOwner(h);
    for (const path of [`/pay-periods/${id}`, `/pay-periods/${id}/export.csv`, `/coaches/${ann.userId}/private`]) {
      expect((await kit.call(stranger, 'GET', path)).statusCode).toBe(404);
      expect((await kit.call(ann, 'GET', path)).statusCode).toBe(403);
    }
  });
});

it('guards every way a cell can start a formula, and leaves numbers alone', () => {
  for (const start of ['=', '+', '-', '@', '\t=', ' =', '＝']) expect(toCsv([[`${start}1`]])).toContain(`'${start}1`);
  expect(toCsv([[-5, 'a-b', null]])).toBe('\ufeff-5,a-b,\r\n');
});
