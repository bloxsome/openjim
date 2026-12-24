import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMemberWithAccount, addStaff, startHarness, type Harness } from '../../test/harness.js';
import { reportingGym, table, type ReportingGym } from '../../test/reporting.js';
import { textCell, toCsv } from './csv.js';
import { bucketsOf, chooseBucket, periodRange, previousRange, resolveRange } from './range.js';
import { changesOf, recurringOn } from './recurring.js';
import type { Span } from './memberships.js';

describe('periods', () => {
  it('compares a period from the first of a month with the same days of earlier months, and any other with the days before', () => {
    expect(previousRange({ from: '2024-03-01', to: '2024-03-31' })).toEqual({ from: '2024-02-01', to: '2024-02-29' });
    expect(previousRange({ from: '2024-02-01', to: '2024-02-29' })).toEqual({ from: '2024-01-01', to: '2024-01-31' });
    expect(previousRange({ from: '2024-03-01', to: '2024-03-30' })).toEqual({ from: '2024-02-01', to: '2024-02-29' });
    expect(previousRange({ from: '2024-01-01', to: '2024-03-10' })).toEqual({ from: '2023-10-01', to: '2023-12-10' });
    expect(previousRange({ from: '2024-03-04', to: '2024-03-10' })).toEqual({ from: '2024-02-26', to: '2024-03-03' });
  });

  it('counts back from today and never past it', () => {
    expect(periodRange('last_12_months', '2024-03-31')).toEqual({ from: '2023-04-01', to: '2024-03-31' });
    expect(periodRange('last_month', '2024-03-31')).toEqual({ from: '2024-02-01', to: '2024-02-29' });
    expect(resolveRange({ from: '2024-03-01', to: '2024-12-31' }, '2024-03-10')).toEqual({ from: '2024-03-01', to: '2024-03-10' });
    for (const wrong of [{ from: '2024-03-02' }, { from: '2024-03-02', to: '2024-03-01' }, { from: '2024-03-11', to: '2024-03-12' }, { period: 'this_year' as const, from: '2024-01-01', to: '2024-01-02' }]) {
      expect(() => resolveRange(wrong, '2024-03-10')).toThrow();
    }
  });

  it('cuts weeks and months off where the period begins and ends', () => {
    expect(bucketsOf({ from: '2024-02-28', to: '2024-03-12' }, 'week')).toEqual([
      { from: '2024-02-28', to: '2024-03-03' },
      { from: '2024-03-04', to: '2024-03-10' },
      { from: '2024-03-11', to: '2024-03-12' },
    ]);
    expect(bucketsOf({ from: '2024-01-31', to: '2024-03-01' }, 'month').map((b) => b.from)).toEqual(['2024-01-31', '2024-02-01', '2024-03-01']);
    expect(() => chooseBucket({ from: '2020-01-01', to: '2024-01-01' }, 'day')).toThrow();
  });
});

it('calls a change of recurring revenue by what happened to the person', () => {
  const span = (id: string, start: string, end: string | null): Span => ({
    subscriptionId: id, personId: 'p', start, end, planId: id, plan: id, intervalUnit: 'month', intervalCount: 1, priceAmount: 0, currency: 'USD', paymentFailed: false, cancelReason: null,
  });
  const price = (subscriptionId: string, ...steps: Array<[string, number]>) => [subscriptionId, steps.map(([day, amount]) => ({ subscriptionId, day, amount, intervalUnit: 'month' as const, intervalCount: 1 }))] as const;
  // a: 100, later 120. b: a second membership of 50 for a while, five days of it on hold. c: takes over from a on the same day at 70.
  const spans = [span('a', '2024-01-01', '2024-05-01'), span('b', '2024-02-10', '2024-03-10'), span('c', '2024-05-01', '2024-06-01')];
  const holds = new Map([['b', [{ subscriptionId: 'b', start: '2024-02-15', end: '2024-02-20' }]]]);
  const changes = changesOf(spans, new Map([price('a', ['2024-01-01', 10000], ['2024-04-01', 12000]), price('b', ['2024-02-10', 5000]), price('c', ['2024-05-01', 7000])]), holds);
  expect(changes.map((c) => [c.day, c.kind, c.amount])).toEqual([
    ['2024-01-01', 'mrr_new', 10000],
    ['2024-02-10', 'mrr_expansion', 5000],
    ['2024-02-15', 'mrr_contraction', -5000],
    ['2024-02-20', 'mrr_expansion', 5000],
    ['2024-03-10', 'mrr_contraction', -5000],
    ['2024-04-01', 'mrr_expansion', 2000],
    ['2024-05-01', 'mrr_contraction', -5000],
    ['2024-06-01', 'mrr_churned', -7000],
  ]);
  expect(recurringOn(changes, '2024-05-31').get('USD')).toBe(7000);
});

describe('CSV', () => {
  it('writes text a spreadsheet will not run', () => {
    expect(['=1+1', '+1', '-1', '@SUM(A1)', ' =1', '\t=1', '\u200B=1', '\uFF1D1'].map((t) => textCell(t).replace(/^"/, '')[0])).toEqual(Array(8).fill("'"));
    expect(textCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(textCell('Anne-Marie, "Ann"')).toBe('"Anne-Marie, ""Ann"""');
    expect(textCell('2024-03-01')).toBe('2024-03-01');
  });

  it('writes money in the units of its currency and percentages as numbers', () => {
    const column = (key: string, unit: 'text' | 'money' | 'percent') => ({ key, label: key, unit, definition: null });
    const columns = [column('currency', 'text'), column('net', 'money'), column('share', 'percent')];
    const rows = [{ currency: 'USD', net: -5, share: 1 / 3 }, { currency: 'JPY', net: 1200, share: null }, { currency: 'KWD', net: 12345, share: 1 }];
    expect(toCsv({ columns, rows })).toBe('\uFEFFcurrency,net,share (%)\r\nUSD,-0.05,33.33\r\nJPY,1200,\r\nKWD,12.345,100\r\n');
  });
});

describe('access', () => {
  let h: Harness;
  let g: ReportingGym;
  beforeAll(async () => {
    h = await startHarness();
    g = await reportingGym(h);
  });
  afterAll(() => h.close());

  it('asks for more to see money than to see attendance', async () => {
    const admin = await addStaff(h, g.owner, 'Admin');
    const coach = await addStaff(h, g.owner, 'Coach');
    const member = await addMemberWithAccount(h, g.owner.orgId);
    const status = async (path: string, who: typeof coach) => (await g.read(path, {}, who)).status;
    expect(await status('revenue', admin)).toBe(200);
    expect(await status('revenue', coach)).toBe(403);
    expect((await g.csv('revenue', 'over_time', {}, coach)).statusCode).toBe(403);
    expect(await status('attendance', coach)).toBe(200);
    expect(await status('attendance', member)).toBeGreaterThanOrEqual(403);
    // Pay has a permission of its own, which reports do not get around.
    expect([await status('coaches', admin), await status('coaches', coach), await status('coaches', g.owner)]).toEqual([403, 403, 200]);

    await g.payment(await g.invoice(await g.person('Buyer'), new Date().toISOString(), [{ amount: 500, kind: 'fee' }]), new Date().toISOString());
    const seen = async (who: typeof coach) => new Set((await g.report('overview', {}, who)).tiles.map((t) => (t as { report?: string }).report));
    expect(await seen(admin)).toEqual(new Set(['revenue', 'membership', 'attendance', 'workouts', 'leads']));
    expect(await seen(coach)).toEqual(new Set(['membership', 'attendance', 'workouts', 'leads']));
  });

  it('shows names only to those who may see people', async () => {
    const { body: role } = await g.call(g.owner, 'POST', `${g.at}/roles`, { name: 'Analyst', permissions: ['report.read'] });
    const analyst = await addStaff(h, g.owner, 'Analyst');
    expect(role.permissions).toEqual(['report.read']);
    const keys = (await g.report('membership', {}, analyst)).sections.map((s) => s.key);
    expect(keys).toContain('members');
    expect(keys).not.toContain('leavers');
    expect(keys).not.toContain('at_risk');
    expect((await g.csv('membership', 'leavers', {}, analyst)).statusCode).toBe(404);
    expect((await g.csv('membership', 'toString')).statusCode).toBe(404);
  });

  it('exports the same table as the page, with names made safe', async () => {
    const plan = await g.plan('+Unlimited');
    await g.membership(await g.person('=cmd()', 'Evil'), plan, 10000, '2024-01-01T12:00:00Z', '2024-03-10T12:00:00Z', { cancel_reason: 'cost' });
    const query = { from: '2024-03-01', to: '2024-03-31' };
    const file = await g.csv('membership', 'leavers', query);
    expect(file.headers['content-type']).toContain('text/csv');
    expect(file.headers['content-disposition']).toBe('attachment; filename="membership-leavers-2024-03-01-to-2024-03-31.csv"');
    const lines = file.body.replace('\uFEFF', '').trimEnd().split('\r\n');
    expect(lines).toEqual(['Member,Left on,Last plan,Reason,Months as a member,Member again now', `"'=cmd() Evil",2024-03-10,"'+Unlimited",Too expensive,2.27,No`]);
    const page = table(await g.report('membership', query), 'leavers', ['name', 'left_on']);
    expect(page).toEqual([['=cmd() Evil', '2024-03-10']]);
  });

  it('keeps the reason a membership was canceled for, until the member stays after all', async () => {
    const member = await addMemberWithAccount(h, g.owner.orgId);
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const id = await g.membership(member.personId, await g.plan('Basic'), 6000, new Date().toISOString(), null, { current_period_end: soon });
    const reason = async () => (await h.db.pool.query('select cancel_reason from subscriptions where id = $1', [id])).rows[0].cancel_reason;
    const my = `/my/orgs/${g.owner.orgId}/subscriptions/${id}`;
    expect((await g.call(member, 'POST', `${my}/cancel`, { reason: 'nonsense' })).status).toBe(400);
    expect((await g.call(member, 'POST', `${my}/cancel`, { reason: 'time' })).status).toBe(200);
    expect(await reason()).toBe('time');
    expect((await g.call(g.owner, 'POST', `${g.at}/subscriptions/${id}/resume`)).status).toBe(200);
    expect(await reason()).toBeNull();
    expect((await g.call(g.owner, 'POST', `${g.at}/subscriptions/${id}/cancel`, { atPeriodEnd: false, reason: 'moving' })).status).toBe(200);
    expect(table(await g.report('membership', { period: 'last_7_days' }), 'reasons', ['reason', 'left'])).toEqual([]);
    expect(await reason()).toBe('moving');
  });
});

describe('summary emails', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(() => h.close());

  const summaries = async (orgId: string) =>
    (await h.db.pool.query("select recipient, subject, body_text from messages where org_id = $1 and template_key = 'report.summary' order by created_at", [orgId])).rows;
  /** As if the last summary had been the one for the week ending on this Sunday. */
  const coveredTo = (orgId: string, day: string) => h.db.pool.query('update report_summaries set covered_to = $2 where org_id = $1', [orgId, day]);
  const run = (at: string) => h.runJob('reports.summaries', new Date(at));

  it('go to staff who asked, once a week, on Monday morning at the gym', async () => {
    const g = await reportingGym(h);
    const path = `${g.at}/report-summary`;
    expect((await g.call(g.owner, 'GET', path)).body).toEqual({ frequency: null });
    expect((await g.call(g.owner, 'PUT', path, { frequency: 'weekly' })).status).toBe(200);
    expect((await g.call(g.owner, 'GET', path)).body).toEqual({ frequency: 'weekly' });
    await run(new Date().toISOString());
    expect(await summaries(g.owner.orgId)).toHaveLength(0);

    await g.payment(await g.invoice(await g.person('Buyer'), '2024-03-06T12:00:00Z', [{ amount: 5000, kind: 'fee' }]), '2024-03-06T12:00:00Z');
    await coveredTo(g.owner.orgId, '2024-03-03');
    // Monday 11 March, the day after the clocks changed: 7:00 is 11:00 UTC.
    await run('2024-03-11T10:59:00Z');
    expect(await summaries(g.owner.orgId)).toHaveLength(0);
    await Promise.all([run('2024-03-11T11:10:00Z'), run('2024-03-11T11:10:00Z')]);
    await run('2024-03-12T11:10:00Z');
    const [sent, ...more] = await summaries(g.owner.orgId);
    expect(more).toEqual([]);
    expect(sent.recipient).toBe(g.owner.email);
    expect(sent.subject).toContain('Mar 4, 2024 to Mar 10, 2024');
    expect(sent.body_text).toContain('Net revenue: $50.00 (before: $0.00)');
    expect(sent.body_text).toContain('Active members: 0 (before: 0)');

    // The worker was off for three weeks: only the latest week is still of use.
    await run('2024-04-03T00:00:00Z');
    expect((await summaries(g.owner.orgId)).map((m) => m.subject.split(' for ')[1])).toEqual(['Mar 4, 2024 to Mar 10, 2024', 'Mar 25, 2024 to Mar 31, 2024']);
  });

  it('show only what the reader’s role allows when they are sent, and stop when they leave', async () => {
    const g = await reportingGym(h);
    const coach = await addStaff(h, g.owner, 'Coach');
    await g.payment(await g.invoice(await g.person('Buyer'), '2024-02-06T12:00:00Z', [{ amount: 5000, kind: 'fee' }]), '2024-02-06T12:00:00Z');
    expect((await g.call(coach, 'PUT', `${g.at}/report-summary`, { frequency: 'monthly' })).status).toBe(200);
    await coveredTo(g.owner.orgId, '2024-01-31');
    await run('2024-03-01T13:00:00Z');
    const [sent] = await summaries(g.owner.orgId);
    expect(sent.subject).toContain('Feb 1, 2024 to Feb 29, 2024');
    expect(sent.body_text).toContain('Visits: 0');
    expect(sent.body_text).not.toContain('revenue');

    await h.db.pool.query('delete from org_members where user_id = $1', [coach.userId]);
    await run('2024-04-01T13:00:00Z');
    expect(await summaries(g.owner.orgId)).toHaveLength(1);
  });

  it('do not hold up other gyms when one fails', async () => {
    const [broken, fine] = [await reportingGym(h), await reportingGym(h)];
    for (const g of [broken, fine]) {
      await g.call(g.owner, 'PUT', `${g.at}/report-summary`, { frequency: 'weekly' });
      await coveredTo(g.owner.orgId, '2024-03-03');
    }
    // A time zone the server does not know
    await h.db.pool.query("update locations set timezone = 'Mars/Olympus' where org_id = $1", [broken.owner.orgId]);
    await run('2024-03-11T12:00:00Z');
    expect(await summaries(fine.owner.orgId)).toHaveLength(1);
    expect(h.errors.some((e) => (e.obj as { orgId?: string }).orgId === broken.owner.orgId)).toBe(true);
  });
});

