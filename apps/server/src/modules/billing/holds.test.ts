import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../lib/time.js';
import { appointmentWorld } from '../../test/appointments.js';
import { addMemberWithAccount, addStaff, registerOwner, startHarness, type Actor, type Harness } from '../../test/harness.js';
import { membershipKit } from '../../test/memberships.js';
import { changeHold, createHold, finishHold } from './holds.service.js';

let h: Harness;
let kit: ReturnType<typeof membershipKit>;
beforeAll(async () => {
  h = await startHarness();
  kit = membershipKit(h);
});
afterAll(() => h.close());

const at = (iso: string) => new Date(iso);
const by = (owner: Actor) => ({ kind: 'staff', userId: owner.userId }) as const;
/** A day from now at the gym, which is in New York unless a test says otherwise. */
const day = (n: number, zone = 'America/New_York') => addDays(localDate(new Date(), zone), n);
const body = (startsOn: string, endsOn?: string, extra: object = {}) => ({ requestId: randomUUID(), startsOn, endsOn, reason: 'travel' as const, ...extra });
const holdOf = async (subscriptionId: string) => (await kit.rows('select * from membership_holds where subscription_id = $1 order by created_at desc', subscriptionId))[0]!;

describe('a hold', () => {
  it('moves the renewal by the days on hold, at the same time of day when the clocks change', async () => {
    const g = await kit.gym();
    const id = await g.sold(await g.member(), (await g.plan()).id, '2024-02-20T15:00:00Z');
    expect(await kit.periodEnd(id)).toBe('2024-03-20T14:00:00.000Z');
    await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2024-03-05', '2024-03-15'), at('2024-03-01T12:00:00Z'));

    // Shown as it will be; the row itself only moves once the hold is over.
    const [shown] = await kit.ok(g.owner, 'GET', `/people/${(await kit.sub(id)).person_id}/subscriptions`);
    expect(shown).toMatchObject({ currentPeriodEnd: '2024-03-30T14:00:00.000Z', renewalAmount: 15000, hold: { status: 'scheduled', startsAt: '2024-03-05T05:00:00.000Z', endsAt: '2024-03-15T04:00:00.000Z' } });

    await h.runJob('billing.holds', at('2024-03-06T00:00:00Z'));
    expect((await holdOf(id)).status).toBe('active');
    // Twice at once, and late.
    await Promise.all([h.runJob('billing.holds', at('2024-03-20T15:00:00Z')), h.runJob('billing.holds', at('2024-03-20T15:00:00Z')), h.runJob('billing.renewals', at('2024-03-20T15:00:00Z'))]);
    expect((await holdOf(id)).status).toBe('ended');
    expect(await kit.periodEnd(id)).toBe('2024-03-30T14:00:00.000Z');
    expect(await kit.bills(id)).toHaveLength(1);

    await h.runJob('billing.renewals', at('2024-03-30T14:00:00Z'));
    expect(await kit.bills(id)).toEqual([[15000, 0, 'paid'], [15000, 0, 'paid']]);
    expect(await kit.periodEnd(id)).toBe('2024-04-30T14:00:00.000Z');
    expect(await kit.eventsOf(g.owner.orgId, 'subscription.hold')).toEqual(['subscription.hold_set', 'subscription.hold_started', 'subscription.hold_ended']);
  });

  it('without an end lasts until it is ended, and then bills once whatever else runs', async () => {
    const g = await kit.gym();
    const id = await g.sold(await g.member(), (await g.plan()).id, '2023-01-10T15:00:00Z');
    await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2023-01-30'), at('2023-01-30T15:00:00Z'));
    for (const now of ['2023-02-10T15:00:00Z', '2023-04-01T15:00:00Z']) {
      await h.runJob('billing.holds', at(now));
      await h.runJob('billing.renewals', at(now));
    }
    expect(await kit.bills(id)).toHaveLength(1);
    const [shown] = await kit.ok(g.owner, 'GET', `/people/${(await kit.sub(id)).person_id}/subscriptions`);
    expect(shown.renewalAmount).toBeNull();

    // On hold from Jan 30 to Apr 10: the 11 days that were left run until Apr 21.
    const end = at('2023-04-10T14:00:00Z');
    const { id: holdId } = await holdOf(id);
    await Promise.all([finishHold(kit.deps, g.owner.orgId, holdId, by(g.owner), end), h.runJob('billing.renewals', end), finishHold(kit.deps, g.owner.orgId, holdId, by(g.owner), end)]);
    expect(await kit.periodEnd(id)).toBe('2023-04-21T14:00:00.000Z');
    expect(await kit.bills(id)).toHaveLength(1);
    await Promise.all([h.runJob('billing.renewals', at('2023-04-21T14:00:00Z')), h.runJob('billing.renewals', at('2023-04-21T14:00:00Z'))]);
    expect(await kit.bills(id)).toHaveLength(2);
    expect(await kit.periodEnd(id)).toBe('2023-05-21T14:00:00.000Z');
  });

  it('that begins as the period ends bills the next one as soon as it is over', async () => {
    const g = await kit.gym();
    const id = await g.sold(await g.member(), (await g.plan()).id, '2022-01-10T05:00:00Z');
    await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2022-02-10', '2022-03-01'), at('2022-02-01T15:00:00Z'));
    await h.runJob('billing.renewals', at('2022-02-10T05:00:00Z'));
    expect(await kit.bills(id)).toHaveLength(1);
    await h.runJob('billing.holds', at('2022-02-10T05:00:00Z'));
    await h.runJob('billing.holds', at('2022-03-01T05:00:00Z'));
    expect(await kit.bills(id)).toHaveLength(2);
    expect(await kit.periodEnd(id)).toBe('2022-04-01T04:00:00.000Z');
  });

  it('that comes and goes before a late renewal gives its days to the period that renewal bills', async () => {
    const g = await kit.gym('UTC');
    const id = await g.sold(await g.member(), (await g.plan()).id, '2021-01-10T10:00:00Z');
    await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2021-02-12', '2021-02-15'), at('2021-01-20T10:00:00Z'));
    await h.runJob('billing.holds', at('2021-02-20T10:00:00Z'));
    await h.runJob('billing.holds', at('2021-02-20T10:15:00Z'));
    await h.runJob('billing.renewals', at('2021-02-20T10:15:00Z'));
    expect(await kit.bills(id)).toHaveLength(2);
    expect(await kit.periodEnd(id)).toBe('2021-03-13T10:00:00.000Z');
  });

  it('keeps the billing day of the gym and charges the days up to it', async () => {
    const g = await kit.gym('UTC', { billingDay: 1 });
    const id = await g.sold(await g.member(), (await g.plan({ priceAmount: 3100 })).id, '2020-05-01T00:00:00Z');
    await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2020-05-22', '2020-06-01'), at('2020-05-20T00:00:00Z'));
    await h.runJob('billing.holds', at('2020-05-22T00:00:00Z'));
    await h.runJob('billing.holds', at('2020-06-01T00:00:00Z'));
    await h.runJob('billing.renewals', at('2020-06-11T00:00:00Z'));
    // Ten days back run to June 11, and the 20 days from there to July 1 are two thirds of June.
    expect(await kit.bills(id)).toEqual([[3100, 0, 'paid'], [2067, 0, 'paid']]);
    expect(await kit.periodEnd(id)).toBe('2020-07-01T00:00:00.000Z');
  });

  it('charges its fee with tax as it begins and for every further period, and a declined one costs nobody their membership', async () => {
    const g = await kit.gym('UTC');
    const taxRateId = await g.taxRate(10);
    const plan = await g.plan({ holdFeeAmount: 1000, taxRateId });
    const mia = await g.member();
    const id = await g.sold(mia, plan.id, '2019-01-10T10:00:00Z');
    await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2019-01-15', '2019-03-20'), at('2019-01-15T10:00:00Z'));
    const fees = () => kit.rows("select i.amount, i.tax_amount, i.status from invoices i join invoice_lines l on l.invoice_id = i.id where i.org_id = $1 and l.kind = 'fee' order by i.created_at", g.owner.orgId);
    expect(await fees()).toMatchObject([{ amount: 1100, tax_amount: 100, status: 'paid' }]);

    await kit.rows('update subscriptions set payment_method_id = $2 where id = $1', id, await mia.card(FAKE_METHODS.decline));
    await Promise.all([h.runJob('billing.holds', at('2019-02-15T10:00:00Z')), h.runJob('billing.holds', at('2019-02-15T10:00:00Z'))]);
    await h.runJob('billing.holds', at('2019-03-15T10:00:00Z'));
    await h.runJob('billing.holds', at('2019-03-20T00:00:00Z'));
    expect((await fees()).map((f) => f.status)).toEqual(['paid', 'open', 'open']);
    expect(await kit.sub(id)).toMatchObject({ status: 'active' });
    expect((await holdOf(id)).status).toBe('ended');
  });

  it('is agreed once for a request sent twice, and only one at a time', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const id = (await g.sell(mia, (await g.plan({ holdFeeAmount: 500 })).id)).id;
    const payload = body(day(0), day(20), { waiveFee: true });
    const path = `/subscriptions/${id}/holds`;
    const both = await Promise.all([kit.call(g.owner, 'POST', path, payload), kit.call(g.owner, 'POST', path, payload)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(both[0]!.json().hold).toMatchObject({ id: both[1]!.json().hold.id, status: 'active', feeAmount: 0 });
    expect(await kit.rows("select 1 from invoice_lines where org_id = $1 and kind = 'fee'", g.owner.orgId)).toEqual([]);
    expect(await kit.refusal(kit.call(g.owner, 'POST', path, body(day(30), day(40))))).toEqual([409, 'conflict']);

    const later = await kit.ok(g.owner, 'PATCH', `/holds/${both[0]!.json().hold.id}`, { endsOn: day(40) });
    expect(later.hold.endsAt > both[0]!.json().hold.endsAt).toBe(true);
    expect((await kit.ok(g.owner, 'POST', `/holds/${later.hold.id}/end`)).hold).toBeNull();
    // Nobody is told of a hold that is over by the time the message would go out.
    expect(await kit.mail(g.owner.orgId, mia.email)).toEqual(['Receipt from Iron Works: $150.00']);
  });

  it('says so when a request is repeated with something else in it', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const plan = await g.plan({ holdFeeAmount: 500 });
    const id = (await g.sell(mia, plan.id)).id;
    await kit.expectOk(kit.my(mia, 'POST', '/reservations', { sessionId: await kit.addClass(g.owner, g.locationId, new Date(Date.now() + 10 * 86_400_000)) }));
    const send = (what: object) => kit.call(g.owner, 'POST', `/subscriptions/${id}/holds`, what);
    const sent = body(day(5), day(20), { note: 'Knee', bookings: 'cancel' });
    const { hold } = await kit.expectOk(send(sent));
    for (const change of [{ startsOn: day(6) }, { endsOn: day(21) }, { endsOn: undefined }, { reason: 'work' }, { note: 'Hip' }, { bookings: 'keep' }, { waiveFee: true }]) {
      expect(await kit.refusal(send({ ...sent, ...change }))).toEqual([409, 'already_sent']);
    }
    // The bookings are canceled by now, so the form no longer asks about them.
    for (const again of [sent, { ...sent, bookings: undefined }]) expect((await kit.expectOk(send(again))).hold).toEqual(hold);

    // What was changed about it since does not make the first request another one.
    const moved = await kit.ok(g.owner, 'PATCH', `/holds/${hold.id}`, { endsOn: day(30) });
    expect((await kit.expectOk(send(sent))).hold).toEqual(moved.hold);
    await kit.ok(g.owner, 'POST', `/holds/${hold.id}/end`);
    expect((await kit.expectOk(send(sent))).hold).toBeNull();
  });

  it('that has been ended is not made again by the request that made it', async () => {
    const g = await kit.gym();
    const id = (await g.sell(await g.member(), (await g.plan()).id)).id;
    const send = (what: object) => kit.call(g.owner, 'POST', `/subscriptions/${id}/holds`, what);
    const sent = body(day(0), day(20));
    const { hold } = await kit.expectOk(send(sent));
    await kit.ok(g.owner, 'POST', `/holds/${hold.id}/end`);
    expect((await kit.expectOk(send(sent))).hold).toBeNull();
  });

  it('is refused where it makes no sense', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const pack = await g.sell(mia, (await g.plan({ name: 'Ten classes', kind: 'pack', classCredits: 10, intervalUnit: undefined })).id);
    const ahead = await g.sell(mia, (await g.plan()).id, { startsOn: day(10) });
    const running = await g.sell(mia, (await g.plan()).id);
    const hold = async (id: string, dates: object) => (await kit.call(g.owner, 'POST', `/subscriptions/${id}/holds`, dates)).statusCode;
    expect(await hold(pack.id, body(day(0), day(5)))).toBe(409);
    expect(await hold(ahead.id, body(day(5), day(15)))).toBe(409);
    expect(await hold(running.id, body(day(-1), day(5)))).toBe(400);
    expect(await hold(running.id, body(day(5), day(5)))).toBe(400);
    await kit.rows("update subscriptions set status = 'past_due' where id = $1", running.id);
    expect(await hold(running.id, body(day(0), day(5)))).toBe(409);
  });
});

it('puts off the reminder of a renewal, which then names the plan and price it renews to', async () => {
  const g = await kit.gym('UTC');
  const mia = await g.member();
  await kit.ok(g.owner, 'PATCH', '/message-templates/billing.renewal_reminder', { enabled: true });
  const id = await g.sold(mia, (await g.plan()).id, '2014-01-10T10:00:00Z');
  await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2014-02-01', '2014-02-15'), at('2014-01-20T10:00:00Z'));
  const plus = await g.plan({ name: 'Plus', priceAmount: 18000 });
  await kit.ok(g.owner, 'POST', `/subscriptions/${id}/plan-switch`, { requestId: randomUUID(), planId: plus.id, timing: 'renewal', expectedAmount: 18000 });
  const reminders = () => kit.rows("select subject, body_text from messages where org_id = $1 and template_key = 'billing.renewal_reminder'", g.owner.orgId);
  await h.runJob('messages.renewal-reminders', at('2014-02-07T10:00:00Z'));
  expect(await reminders()).toEqual([]);
  await h.runJob('billing.holds', at('2014-02-15T00:00:00Z'));
  await h.runJob('billing.holds', at('2014-02-15T00:15:00Z'));
  await h.runJob('messages.renewal-reminders', at('2014-02-22T10:00:00Z'));
  const [reminder] = await reminders();
  expect(reminder!.body_text).toContain('Plus');
  expect(reminder!.body_text).toContain('$180.00');
});

describe('a hold and a cancellation', () => {
  it('lets the paid time run out after the hold, and needs an end for it', async () => {
    const g = await kit.gym('UTC');
    const id = await g.sold(await g.member(), (await g.plan()).id, '2018-01-10T10:00:00Z');
    await kit.rows('update subscriptions set cancel_at_period_end = true where id = $1', id);
    await expect(createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2018-01-20'), at('2018-01-20T10:00:00Z'))).rejects.toThrow('set to end');
    await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2018-01-20', '2018-01-30'), at('2018-01-20T10:00:00Z'));
    await expect(changeHold(kit.deps, g.owner.orgId, (await holdOf(id)).id, by(g.owner), { endsOn: null }, at('2018-01-21T10:00:00Z'))).rejects.toThrow('set to end');
    await h.runJob('billing.renewals', at('2018-02-10T10:00:00Z'));
    expect((await kit.sub(id)).status).toBe('active');
    await h.runJob('billing.holds', at('2018-02-10T10:00:00Z'));
    await h.runJob('billing.renewals', at('2018-02-20T10:00:00Z'));
    expect(await kit.sub(id)).toMatchObject({ status: 'canceled' });
    expect(await kit.bills(id)).toHaveLength(1);
  });

  it('ends an open hold when the member cancels, so that the days that are paid for can be used', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const { id } = await g.sell(mia, (await g.plan()).id);
    await kit.ok(g.owner, 'POST', `/subscriptions/${id}/holds`, body(day(0)));
    expect(await kit.expectOk(kit.my(mia, 'POST', `/subscriptions/${id}/cancel`, {}))).toMatchObject({ hold: null, cancelAtPeriodEnd: true, renewalAmount: null });

    const other = await g.sell(mia, (await g.plan()).id);
    await kit.ok(g.owner, 'POST', `/subscriptions/${other.id}/holds`, body(day(0), day(9)));
    await kit.ok(g.owner, 'POST', `/subscriptions/${other.id}/cancel`, { atPeriodEnd: false });
    expect((await holdOf(other.id)).status).toBe('ended');
  });
});

describe('bookings during a hold', () => {
  it('are shown, and canceled or kept as someone chooses', async () => {
    const g = await kit.gym();
    const [mia, max] = [await g.member(), await g.member()];
    const { id } = await g.sell(mia, (await g.plan()).id);
    await g.sell(max, (await g.plan()).id);
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);
    const [soon, full, after] = [await kit.addClass(g.owner, g.locationId, inDays(3)), await kit.addClass(g.owner, g.locationId, inDays(4), { capacity: 1 }), await kit.addClass(g.owner, g.locationId, inDays(12))];
    const book = (who: typeof mia, sessionId: string) => kit.my(who, 'POST', '/reservations', { sessionId });
    await kit.expectOk(book(max, full));
    for (const s of [soon, full, after]) await kit.expectOk(book(mia, s));

    const dates = { startsOn: day(1), endsOn: day(9) };
    const preview = await kit.ok(g.owner, 'GET', `/subscriptions/${id}/hold-preview?startsOn=${dates.startsOn}&endsOn=${dates.endsOn}`);
    expect(preview.bookings.map((b: { waitlisted: boolean }) => b.waitlisted)).toEqual([false, true]);
    expect(preview).toMatchObject({ feeAmount: 0, timezone: 'America/New_York' });
    expect(await kit.refusal(kit.call(g.owner, 'POST', `/subscriptions/${id}/holds`, body(dates.startsOn, dates.endsOn)))).toEqual([409, 'bookings_in_hold']);

    const kept = await kit.ok(g.owner, 'POST', `/subscriptions/${id}/holds`, body(dates.startsOn, dates.endsOn, { bookings: 'keep' }));
    const booked = async () => (await kit.rows("select session_id from reservations where person_id = $1 and status in ('booked', 'waitlisted')", mia.personId)).map((r) => r.session_id).sort();
    expect(await booked()).toEqual([soon, full, after].sort());
    const refused = await book(mia, await kit.addClass(g.owner, g.locationId, inDays(5)));
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.message).toContain('Unlimited is on hold until');

    await kit.ok(g.owner, 'PATCH', `/holds/${kept.hold.id}`, { endsOn: dates.endsOn, bookings: 'cancel' });
    expect(await booked()).toEqual([after]);
  });

  it('that are kept are not paid for by the membership on hold', async () => {
    const g = await kit.gym('UTC');
    const mia = await g.member();
    const { id } = await g.sell(mia, (await g.plan()).id);
    const session = await kit.addClass(g.owner, g.locationId, new Date(Date.now() + 86_400_000));
    await kit.expectOk(kit.my(mia, 'POST', '/reservations', { sessionId: session }));
    await kit.ok(g.owner, 'POST', `/subscriptions/${id}/holds`, body(day(0, 'UTC'), day(5, 'UTC'), { bookings: 'keep' }));
    await kit.shift(session, new Date());
    const checkIn = { personId: mia.personId, sessionId: session, locationId: g.locationId };
    const refused = await kit.call(g.owner, 'POST', '/checkins', checkIn);
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect(refused.json().error.message).toContain('is on hold until');
    // Another pack pays for it all the same.
    await g.sell(mia, (await g.plan({ name: 'Ten classes', kind: 'pack', classCredits: 10, intervalUnit: undefined })).id);
    await kit.ok(g.owner, 'POST', '/checkins', checkIn);
  });
});

describe('appointments during a hold', () => {
  const invoicesOf = (personId: string) => kit.rows("select description, amount, status from invoices where person_id = $1 and description like 'Late%'", personId);
  const bookingsOf = (personId: string) => kit.rows('select b.status, b.late from appointment_bookings b join appointments a on a.id = b.appointment_id where b.person_id = $1 order by a.starts_at', personId);

  /** Someone with sessions included in their membership: one tomorrow, too late to cancel at no cost, one in good time, and one after the hold. */
  async function booked() {
    const w = appointmentWorld(h);
    const g = await w.gym({ priceAmount: null, cancelCutoffMinutes: 48 * 60, lateCancelFeeAmount: 1500, lateCancelForfeits: true });
    await w.ok(g.owner, 'PATCH', '/billing-settings', { memberHolds: 'start' });
    const member = await g.member();
    const id = await g.sell(member.personId, null, [g.pt.id], { classCredits: 8 });
    await w.ok(g.owner, 'PUT', `/subscriptions/${id}/payment-method`, { paymentMethodId: await member.card() });
    for (const days of [1, 5, 12]) await w.created(g.staffBook(member.personId, w.at(days, '10:00'), { payment: { type: 'plan' } }));
    expect(await w.credits(id)).toBe(5);
    return { w, g, member, id, dates: body(day(1, 'UTC'), day(9, 'UTC')) };
  }

  it('are canceled under the rules for canceling late when the member starts the hold', async () => {
    const { w, g, member, id, dates } = await booked();
    const path = `/subscriptions/${id}/holds`;
    expect(await w.refusal(w.my(member, 'POST', path, dates))).toEqual([409, 'bookings_in_hold']);
    await w.created(w.my(member, 'POST', path, { ...dates, bookings: 'cancel' }));
    expect(await bookingsOf(member.personId)).toEqual([{ status: 'canceled', late: true }, { status: 'canceled', late: false }, { status: 'booked', late: false }]);
    // The late one costs its credit and the fee, once, however often the hold is looked at again.
    await Promise.all([h.runJob('billing.holds'), h.runJob('billing.holds')]);
    expect(await w.credits(id)).toBe(6);
    expect(await invoicesOf(member.personId)).toMatchObject([{ amount: 1500, status: 'paid' }]);
    expect(await w.events(g.owner.orgId, 'appointment.canceled')).toHaveLength(2);
  });

  it('cost nothing when staff put the membership on hold', async () => {
    const { w, g, member, id, dates } = await booked();
    const { bookings } = await w.ok(g.owner, 'GET', `/subscriptions/${id}/hold-preview?startsOn=${dates.startsOn}&endsOn=${dates.endsOn}`);
    expect(bookings).toMatchObject([{ kind: 'appointment', name: 'Personal training' }, { kind: 'appointment' }]);
    await w.ok(g.owner, 'POST', `/subscriptions/${id}/holds`, { ...dates, bookings: 'cancel' });
    expect(await bookingsOf(member.personId)).toEqual([{ status: 'canceled', late: false }, { status: 'canceled', late: false }, { status: 'booked', late: false }]);
    expect(await w.credits(id)).toBe(7);
    expect(await invoicesOf(member.personId)).toEqual([]);
  });
});

it('cancels its bookings later if the server stopped before it could', async () => {
  const g = await kit.gym('UTC');
  const mia = await g.member();
  const { id } = await g.sell(mia, (await g.plan()).id);
  await kit.expectOk(kit.my(mia, 'POST', '/reservations', { sessionId: await kit.addClass(g.owner, g.locationId, new Date(Date.now() + 86_400_000)) }));
  await kit.ok(g.owner, 'POST', `/subscriptions/${id}/holds`, body(day(0, 'UTC'), day(5, 'UTC'), { bookings: 'keep' }));
  // As the hold is left when it is agreed with this choice and nothing after that has run.
  await kit.rows("update membership_holds set bookings = 'cancel' where subscription_id = $1", id);
  await Promise.all([h.runJob('billing.holds'), h.runJob('billing.holds')]);
  expect(await kit.rows('select status from reservations where person_id = $1', mia.personId)).toEqual([{ status: 'canceled' }]);
  expect((await holdOf(id)).bookings_canceled_at).not.toBeNull();
});

describe('members and holds', () => {
  it('may do what the gym allows: nothing, ask, or start one', async () => {
    const g = await kit.gym();
    const [mia, max] = [await g.member(), await g.member()];
    const { id } = await g.sell(mia, (await g.plan()).id);
    const path = `/subscriptions/${id}/holds`;
    const ask = (dates: object) => kit.my(mia, 'POST', path, dates);
    expect((await ask(body(day(1), day(9)))).statusCode).toBe(403);

    await kit.ok(g.owner, 'PATCH', '/billing-settings', { memberHolds: 'request', memberHoldMaxDays: 30, memberHoldsPerYear: 1 });
    expect((await ask(body(day(1)))).statusCode).toBe(400);
    expect((await ask(body(day(1), day(32)))).statusCode).toBe(400);
    expect((await kit.my(max, 'POST', path, body(day(1), day(9)))).statusCode).toBe(404);
    const { hold } = await kit.expectOk(ask(body(day(1), day(31), { note: 'Back in a month' })));
    expect(hold).toMatchObject({ status: 'requested', byMember: true });
    expect(await kit.inbox(g.owner)).toContain('Mia Member asks to put their membership on hold');
    expect(await kit.ok(g.owner, 'GET', '/holds')).toMatchObject([{ id: hold.id, person: { id: mia.personId }, planName: 'Unlimited' }]);
    expect((await kit.my(max, 'POST', `/holds/${hold.id}/end`)).statusCode).toBe(404);

    // Asking holds nothing.
    const [view] = await kit.expectOk(kit.my(mia, 'GET', '/subscriptions')) as Array<{ renewalAmount: number }>;
    expect(view!.renewalAmount).toBe(15000);
    await kit.ok(g.owner, 'POST', `/holds/${hold.id}/decline`);
    expect((await kit.call(g.owner, 'POST', `/holds/${hold.id}/approve`, {})).statusCode).toBe(409);
    const again = (await kit.expectOk(ask(body(day(1), day(9))))).hold;
    expect((await kit.ok(g.owner, 'POST', `/holds/${again.id}/approve`, {})).hold.status).toBe('scheduled');
    expect((await kit.my(mia, 'POST', `/holds/${again.id}/end`)).statusCode).toBe(403);
    expect(await kit.mail(g.owner.orgId, mia.email)).toEqual(expect.arrayContaining(['Your request to put your membership on hold', 'Your Iron Works membership goes on hold']));

    await kit.ok(g.owner, 'PATCH', '/billing-settings', { memberHolds: 'start' });
    expect((await kit.expectOk(kit.my(mia, 'POST', `/holds/${again.id}/end`))).hold).toBeNull();
    const started = (await kit.expectOk(ask(body(day(0), day(9))))).hold;
    expect(started.status).toBe('active');
    await kit.expectOk(kit.my(mia, 'POST', `/holds/${started.id}/end`));
    // One was called off before it began; the one that ran is the year's allowance.
    expect((await ask(body(day(2), day(9)))).statusCode).toBe(409);
  });

  it('may not ask again and again, which would write to staff each time', async () => {
    const g = await kit.gym('UTC', { memberHolds: 'request' });
    const mia = await g.member();
    const { id } = await g.sell(mia, (await g.plan()).id);
    const ask = () => kit.my(mia, 'POST', `/subscriptions/${id}/holds`, body(day(1, 'UTC'), day(9, 'UTC')));
    for (let i = 0; i < 5; i++) {
      const { hold } = await kit.expectOk(ask());
      await kit.expectOk(kit.my(mia, 'POST', `/holds/${hold.id}/end`));
    }
    expect(await kit.refusal(ask())).toEqual([429, 'rate_limited']);
    // Staff still can, and the next day so can the member.
    await kit.ok(g.owner, 'POST', `/subscriptions/${id}/holds`, body(day(1, 'UTC'), day(9, 'UTC')));
    await kit.ok(g.owner, 'POST', `/holds/${(await holdOf(id)).id}/end`);
    await kit.rows("update membership_holds set created_at = created_at - interval '1 day' where subscription_id = $1", id);
    await kit.expectOk(ask());
  });

  it('have their holds of a year counted also when two memberships are put on hold at once', async () => {
    const g = await kit.gym('UTC', { memberHolds: 'start', memberHoldsPerYear: 1 });
    for (let round = 0; round < 8; round++) {
      const mia = await g.member();
      const [one, two] = [await g.sell(mia, (await g.plan()).id), await g.sell(mia, (await g.plan({ name: 'Swimming' })).id)];
      const both = await Promise.all([one, two].map(({ id }) => kit.my(mia, 'POST', `/subscriptions/${id}/holds`, body(day(1, 'UTC'), day(9, 'UTC')))));
      expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    }
  });

  it('is for staff who may change billing, in their own gym', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const { id } = await g.sell(mia, (await g.plan()).id);
    const coach = await addStaff(h, g.owner, 'Coach');
    const stranger = await registerOwner(h);
    const path = `/subscriptions/${id}`;
    const tries = async (who: Actor) => [
      (await kit.call(who, 'POST', `${path}/holds`, body(day(0), day(5)))).statusCode,
      (await kit.call(who, 'GET', `${path}/hold-preview?startsOn=${day(0)}`)).statusCode,
      (await kit.call(who, 'GET', `${path}/plan-switch-preview?planId=${randomUUID()}&timing=now`)).statusCode,
      (await kit.call(who, 'POST', `${path}/pay-back`, { method: 'by_hand' })).statusCode,
    ];
    expect(await tries(coach)).toEqual([403, 403, 403, 403]);
    expect(await tries(stranger)).toEqual([404, 404, 404, 404]);
    expect((await kit.call(coach, 'GET', '/holds')).statusCode).toBe(403);
    expect((await kit.call(coach, 'PATCH', '/billing-settings', { billingDay: 1 })).statusCode).toBe(403);
    const { hold } = await kit.ok(g.owner, 'POST', `${path}/holds`, body(day(0), day(5), { note: 'Behind on rent' }));
    for (const action of ['approve', 'decline', 'end']) expect((await kit.call(stranger, 'POST', `/holds/${hold.id}/${action}`, {})).statusCode).toBe(404);
    // What staff write down for each other stays with them.
    const [view] = await kit.expectOk(kit.my(mia, 'GET', '/subscriptions')) as Array<{ hold: { note: string | null } }>;
    expect(view!.hold.note).toBeNull();
    const other = await addMemberWithAccount(h, stranger.orgId);
    expect((await h.app.inject({ url: `/v1/my/orgs/${g.owner.orgId}/billing-settings`, headers: other.headers })).statusCode).toBe(404);
  });
});

it('counts a member on hold, with no recurring revenue while it lasts', async () => {
  const g = await kit.gym('UTC');
  const id = await g.sold(await g.member(), (await g.plan()).id, '2024-01-01T10:00:00Z');
  await createHold(kit.deps, g.owner.orgId, id, by(g.owner), body('2024-01-10', '2024-02-10'), at('2024-01-10T10:00:00Z'));
  const figure = async (report: string, to: string, metric: string) =>
    (await kit.ok(g.owner, 'GET', `/reports/${report}?from=2024-01-01&to=${to}`)).tiles.find((t: { metric: string }) => t.metric === metric)?.value;
  expect(await figure('revenue', '2024-01-05', 'mrr')).toBe(15000);
  expect(await figure('revenue', '2024-01-20', 'mrr')).toBe(0);
  expect(await figure('revenue', '2024-02-15', 'mrr')).toBe(15000);
  expect(await figure('membership', '2024-01-20', 'active_members')).toBe(1);
  expect(await figure('membership', '2024-01-20', 'on_hold')).toBe(1);
  expect(await figure('membership', '2024-02-15', 'on_hold')).toBe(0);
});
