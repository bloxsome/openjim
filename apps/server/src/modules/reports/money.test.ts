import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerOwner, startHarness, type Harness } from '../../test/harness.js';
import { figuresOf, reportingGym, table, type Report, type ReportingGym } from '../../test/reporting.js';

/**
 * A small gym in New York, in the first months of 2024. The clocks went
 * forward on 10 March. The figures expected below were worked out by hand from
 * the comments here; amounts are what the member pays, tax included.
 *
 *   Unlimited $110 a month ($100 + $10 tax), Basic $60 a month, Weekly $15 a week, Yearly €1,200 a year
 */
let h: Harness;
let g: ReportingGym;
let revenue: Report;
let members: Report;

const MARCH = { from: '2024-03-01', to: '2024-03-31' };
const noon = (day: string) => `2024-${day}T17:00:00Z`;

beforeAll(async () => {
  h = await startHarness();
  g = await reportingGym(h);
  const unlimited = await g.plan('Unlimited');
  const basic = await g.plan('Basic', { price_amount: 6000 });
  const weekly = await g.plan('Weekly', { price_amount: 1500, interval_unit: 'week' });
  const yearly = await g.plan('Yearly', { price_amount: 120000, currency: 'EUR', interval_unit: 'year' });
  const dropIn = await g.plan('Drop-in', { kind: 'drop_in', class_credits: 1, price_amount: 2000, interval_unit: null, interval_count: null });
  const UNLIMITED = { amount: 10000, tax: 1000, planId: unlimited };
  const BASIC = { amount: 6000, planId: basic };

  /** Bill these days for a membership and have them paid on the spot. */
  const pays = async (personId: string, subscriptionId: string, sold: typeof BASIC, days: string[]) => {
    const payments: string[] = [];
    for (const day of days) payments.push(await g.payment(await g.invoice(personId, noon(day), [sold], { subscriptionId }), noon(day)));
    return payments;
  };

  // Ann has been a member since 15 January. Half of her February payment is refunded in March.
  const ann = await g.person('Ann');
  const annPaid = await pays(ann, await g.membership(ann, unlimited, 10000, noon('01-15')), UNLIMITED, ['01-15', '02-15', '03-15']);
  await g.refund(annPaid[1]!, noon('03-20'), 5500, { tax: 500 });

  // Ben changes from Basic to Unlimited on 5 March.
  const ben = await g.person('Ben');
  await pays(ben, await g.membership(ben, basic, 6000, noon('02-01'), noon('03-05'), { cancel_reason: 'plan_change' }), BASIC, ['02-01', '03-01']);
  await pays(ben, await g.membership(ben, unlimited, 10000, noon('03-05')), UNLIMITED, ['03-05']);

  // Cat pauses: stops on 10 February and begins again on 12 March.
  const cat = await g.person('Cat');
  await pays(cat, await g.membership(cat, basic, 6000, noon('01-01'), noon('02-10'), { cancel_reason: 'health' }), BASIC, ['01-01', '02-01']);
  await pays(cat, await g.membership(cat, basic, 6000, noon('03-12')), BASIC, ['03-12']);

  // Dee joins on 29 March with a bank debit that arrives on 3 April.
  const dee = await g.person('Dee');
  const deeSub = await g.membership(dee, yearly, 120000, noon('03-29'), null, { currency: 'EUR' });
  await g.payment(await g.invoice(dee, noon('03-29'), [{ amount: 120000, planId: yearly }], { subscriptionId: deeSub, currency: 'EUR' }), noon('03-29'), { settled: noon('04-03') });

  // Eve's renewal of 1 March fails twice and is paid on the second retry. A refund the bank rejected changes nothing.
  const eve = await g.person('Eve');
  const eveSub = await g.membership(eve, unlimited, 10000, noon('02-01'));
  await pays(eve, eveSub, UNLIMITED, ['02-01']);
  const late = await g.invoice(eve, noon('03-01'), [UNLIMITED], { subscriptionId: eveSub });
  await g.payment(late, noon('03-01'), { status: 'failed' });
  await g.payment(late, noon('03-04'), { status: 'failed' });
  await g.refund(await g.payment(late, noon('03-09')), noon('03-10'), 500, { status: 'failed' });

  // Fay's renewal of 4 March is never paid, and her membership ends on 19 March.
  const fay = await g.person('Fay');
  const faySub = await g.membership(fay, weekly, 1500, noon('02-05'), noon('03-19'));
  await pays(fay, faySub, { amount: 1500, planId: weekly }, ['02-05', '02-12', '02-19', '02-26']);
  const unpaid = await g.invoice(fay, noon('03-04'), [{ amount: 1500, planId: weekly }], { subscriptionId: faySub, status: 'uncollectible' });
  for (const day of ['03-04', '03-07', '03-12', '03-19']) await g.payment(unpaid, noon(day), { status: 'failed' });

  // Gus buys a drop-in ($20) and a shirt ($9.99) at 23:30 on 31 March, and gets $10 back at once; that refund is on its way.
  const gus = await g.person('Gus');
  const lastNight = '2024-04-01T03:30:00Z';
  await g.refund(await g.payment(await g.invoice(gus, lastNight, [{ amount: 2000, planId: dropIn }, { amount: 999, kind: 'product' }]), lastNight), lastNight, 1000, { status: 'pending' });

  // Hal's card is declined when he tries to join.
  const hal = await g.person('Hal');
  const halSub = await g.membership(hal, unlimited, 10000, noon('03-10'), noon('03-10'));
  await g.payment(await g.invoice(hal, noon('03-10'), [UNLIMITED], { subscriptionId: halSub, status: 'void' }), noon('03-10'), { status: 'failed' });

  // Ivy moves away on 20 March and is back on 2 April. Her March payment is refunded in April.
  const ivy = await g.person('Ivy');
  const ivyPaid = await pays(ivy, await g.membership(ivy, unlimited, 10000, noon('01-10'), noon('03-20'), { cancel_reason: 'moving' }), UNLIMITED, ['01-10', '02-10', '03-10']);
  await g.refund(ivyPaid[2]!, noon('04-05'), 11000, { tax: 1000 });
  await pays(ivy, await g.membership(ivy, unlimited, 10000, noon('04-02')), UNLIMITED, ['04-02']);

  // Jo drops in half an hour before March begins (winter time) and half an hour after it ends (summer time).
  const jo = await g.person('Jo');
  for (const at of ['2024-03-01T04:30:00Z', '2024-04-01T04:30:00Z']) await g.payment(await g.invoice(jo, at, [{ amount: 2000, planId: dropIn }]), at);

  // Kai has a class pack, which is not a membership.
  const kai = await g.person('Kai');
  await g.membership(kai, await g.plan('Ten classes', { kind: 'pack', interval_unit: null, interval_count: null, class_credits: 10 }), 15000, noon('03-02'));

  revenue = await g.report('revenue', MARCH);
  members = await g.report('membership', MARCH);
});

afterAll(() => h.close());

describe('revenue', () => {
  it('goes by the day the money moved, in the gym’s time zone, currency by currency', () => {
    expect(revenue).toMatchObject({ range: MARCH, previous: { from: '2024-02-01', to: '2024-02-29' }, timezone: 'America/New_York', partial: false });
    expect(figuresOf(revenue)).toMatchObject({
      // Ann 110, Ben 60 + 110, Cat 60, Eve 110, Gus 29.99, Ivy 110. February: Ann 110, Ben 60, Cat 60, Eve 110, Fay 4 x 15, Ivy 110, Jo 20.
      'collected USD': [58999, 53000],
      // Ann 55, Gus 10
      'refunded USD': [6500, 0],
      'net_revenue USD': [52499, 53000],
      // Four times 10, minus Ann's 5
      'net_tax USD': [3500, 3000],
      // Collected, plus Fay's 15 that never came
      'billed USD': [60499, 53000],
      // Dee's debit was sent in March and arrives in April
      'collected EUR': [0, 0],
      'billed EUR': [120000, 0],
      // Eve and Fay
      failed_renewals: [2, 0],
      recovered: [0.5, null],
    });
  });

  it('adds up to the same totals by day, by category and by plan', () => {
    const days = table(revenue, 'over_time', ['date', 'currency', 'collected', 'refunded', 'net_revenue']);
    expect(days.filter(([, currency]) => currency === 'USD')).toHaveLength(31);
    const of = (day: string) => days.find(([date, currency]) => date === day && currency === 'USD');
    expect(of('2024-03-20')).toEqual(['2024-03-20', 'USD', 0, 5500, -5500]);
    expect(of('2024-03-31')).toEqual(['2024-03-31', 'USD', 2999, 1000, 1999]);

    // Gus's $10 is split 20 : 9.99, to 6.67 and 3.33.
    expect(table(revenue, 'categories', ['category', 'currency', 'collected', 'refunded', 'net_revenue'])).toEqual([
      ['Memberships', 'USD', 56000, 5500, 50500],
      ['Drop-ins', 'USD', 2000, 667, 1333],
      ['Retail', 'USD', 999, 333, 666],
    ]);
    expect(table(revenue, 'plans', ['plan', 'net_revenue'])).toEqual([['Unlimited', 38500], ['Basic', 12000], ['Drop-in', 1333]]);
  });

  it('leaves a past month as it was when a payment is refunded later', async () => {
    const april = figuresOf(await g.report('revenue', { from: '2024-04-01', to: '2024-04-30' }));
    // Ivy's new membership 110 and Jo 20, minus Ivy's refund 110; the previous figures are those of March above.
    expect(april).toMatchObject({ 'collected USD': [13000, 58999], 'refunded USD': [11000, 6500], 'net_revenue USD': [2000, 52499], 'net_revenue EUR': [120000, 0] });
  });

  it('works out recurring revenue per month and explains every change of it', () => {
    // February: Ann 100, Ben 60, Eve 100, Fay 15 x 52 / 12 = 65, Ivy 100. March: Ann 100, Ben 100, Cat 60, Eve 100. Dee: 1,200 / 12.
    expect(figuresOf(revenue)).toMatchObject({ 'mrr USD': [36000, 42500], 'mrr EUR': [10000, 0] });
    const rows = table(revenue, 'recurring_movement', ['currency', 'start', 'mrr_new', 'mrr_returned', 'mrr_expansion', 'mrr_contraction', 'mrr_churned', 'end']);
    const usd = rows.filter(([currency]) => currency === 'USD');
    const total = (column: number) => usd.reduce((n, row) => n + (row[column] as number), 0);
    expect([usd[0]![1], total(2), total(3), total(4), total(5), total(6), usd.at(-1)![7]]).toEqual([42500, 0, 6000, 4000, 0, 16500, 36000]);
    expect(rows.filter(([currency]) => currency === 'EUR').at(-3)).toEqual(['EUR', 0, 10000, 0, 0, 0, 0, 10000]);
  });

  it('follows failed renewals to what became of them', () => {
    expect(table(revenue, 'recovery', ['outcome', 'count', 'share', 'amount'])).toEqual([
      ['Paid on the 2nd retry', 1, 0.5, 11000],
      ['Written off, membership ended', 1, 0.5, 1500],
    ]);
  });
});

describe('members', () => {
  it('counts people, not memberships, and only recurring ones that really began', () => {
    expect(figuresOf(members)).toMatchObject({
      // February ends with Ann, Ben, Eve, Fay, Ivy; March with Ann, Ben, Cat, Dee, Eve.
      active_members: [5, 5],
      joined: [1, 3],
      returned: [1, 0],
      left: [2, 1],
      // Fay and Ivy of five; in February Cat, of Ann, Cat and Ivy
      churn: [2 / 5, 1 / 3],
    });
    // Days so far: Ann 77, Ben 60, Cat 40 + 20, Dee 3, Eve 60
    expect(figuresOf(members).tenure![0]).toBeCloseTo(260 / 5 / (365.25 / 12), 10);
  });

  it('puts joining and leaving on the day it happened, and a change of plan nowhere', () => {
    const moved = table(members, 'movement', ['date', 'joined', 'returned', 'left']).filter((row) => row.slice(1).some(Boolean));
    expect(moved).toEqual([['2024-03-12', 0, 1, 0], ['2024-03-19', 0, 0, 1], ['2024-03-20', 0, 0, 1], ['2024-03-29', 1, 0, 0]]);
    const active = Object.fromEntries(table(members, 'members', ['date', 'active_members']));
    expect([active['2024-03-01'], active['2024-03-12'], active['2024-03-20'], active['2024-03-29']]).toEqual([5, 6, 4, 5]);
    expect(table(members, 'plans', ['plan', 'active_members'])).toEqual([['Unlimited', 3], ['Basic', 1], ['Yearly', 1]]);
  });

  it('says who left and why, and whether they came back', () => {
    expect(table(members, 'reasons', ['reason', 'left'])).toEqual([['Moving away', 1], ['Payment failed and was not recovered', 1]]);
    expect(table(members, 'leavers', ['name', 'left_on', 'plan', 'reason', 'back'])).toEqual([
      ['Ivy Member', '2024-03-20', 'Unlimited', 'Moving away', 'Yes'],
      ['Fay Member', '2024-03-19', 'Weekly', 'Payment failed and was not recovered', 'No'],
    ]);
  });

  it('follows each month’s new members, and counts someone again who comes back', () => {
    expect(table(members, 'cohorts', ['month', 'joined', 'm1', 'm2', 'm3'])).toEqual([
      // Ann, Cat, Ivy: Cat is away at the end of February, Ivy at the end of March, neither at the end of April.
      ['2024-01', 3, 2 / 3, 2 / 3, 1],
      // Ben, Eve, Fay
      ['2024-02', 3, 2 / 3, 2 / 3, 2 / 3],
      ['2024-03', 1, 1, 1, 1],
    ]);
  });
});

it('takes recurring revenue from the last bill before the days asked about', async () => {
  const other = await reportingGym(h);
  const plan = await other.plan('Dollars');
  const euros = await other.plan('Euros', { currency: 'EUR' });
  const bill = async (name: string, planId: string, currency: string, amounts: number[]) => {
    const person = await other.person(name);
    const subscriptionId = await other.membership(person, planId, 9900, noon('01-10'), null, { currency });
    return Promise.all(amounts.map((amount, i) => other.invoice(person, noon(`0${i + 1}-10`), [{ amount, planId }], { subscriptionId, currency })));
  };
  await bill('Lea', plan, 'USD', [5000, 6000, 7000]);
  // The switch Max was billed for in March was declined.
  const [, , declined] = await bill('Max', plan, 'USD', [1000, 1000, 4000]);
  const { rows: [subscription] } = await h.db.pool.query('select subscription_id as id from invoices where id = $1', [declined!.id]);
  await other.insert('plan_switches', {
    subscription_id: subscription.id, status: 'failed', from_plan_id: plan, to_plan_id: plan, price_amount: 4000, invoice_id: declined!.id, request_id: declined!.id,
  });
  // Nia has paid nothing since February.
  await bill('Nia', euros, 'EUR', [3000, 0, 0]);

  const week = await other.report('revenue', { from: '2024-04-08', to: '2024-04-14' });
  expect(figuresOf(week)).toMatchObject({ 'mrr USD': [8000, 8000], 'mrr EUR': [0, 0] });
});

it('shows a gym nothing of another gym, and an empty gym no made-up numbers', async () => {
  const other = await registerOwner(h);
  expect((await g.read('revenue', MARCH, other)).status).toBe(404);
  const res = await h.app.inject({ url: `/v1/orgs/${other.orgId}/reports/membership?from=2024-03-01&to=2024-03-31`, headers: other.headers });
  expect(figuresOf(res.json())).toMatchObject({ active_members: [0, 0], churn: [null, null], tenure: [null, null] });
  for (const report of ['revenue', 'attendance', 'workouts', 'overview']) {
    expect((await h.app.inject({ url: `/v1/orgs/${other.orgId}/reports/${report}`, headers: other.headers })).statusCode, report).toBe(200);
  }
});
