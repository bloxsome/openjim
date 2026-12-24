import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, localDate } from '../../lib/time.js';
import { registerOwner, startHarness, type Harness } from '../../test/harness.js';
import { membershipKit } from '../../test/memberships.js';
import { createHold } from './holds.service.js';
import { creditsToAdd } from './member-switches.js';
import { previewSwitch, switchPlan } from './switching.js';

let h: Harness;
let kit: ReturnType<typeof membershipKit>;
beforeAll(async () => {
  h = await startHarness();
  kit = membershipKit(h);
});
afterAll(() => h.close());

type Gym = Awaited<ReturnType<ReturnType<typeof membershipKit>['gym']>>;
type Member = Awaited<ReturnType<Gym['member']>>;
type Json = Record<string, any>;

const at = (iso: string) => new Date(iso);
const DAY = 86_400_000;
const soon = (days: number) => new Date(Date.now() + days * DAY);

/** A gym that lets members change at once, with a dearer, a cheaper and a closed plan. */
async function openGym(settings: object = { memberPlanChanges: 'now' }, credits: { basic?: number; plus?: number } = {}) {
  const g = await kit.gym('UTC', settings);
  const open = { membersMayChoose: true };
  const basic = await g.plan({ name: 'Basic', priceAmount: 6000, classCredits: credits.basic ?? null, ...open });
  const plus = await g.plan({ name: 'Plus', priceAmount: 12000, classCredits: credits.plus ?? null, ...open });
  const closed = await g.plan({ name: 'Staff only', priceAmount: 9000 });
  return { ...g, basic, plus, closed };
}
const quote = (who: Member, id: string, planId: string, timing = 'renewal') => kit.my(who, 'GET', `/subscriptions/${id}/plan-switch-preview?planId=${planId}&timing=${timing}`);
const send = (who: Member, id: string, body: object) => kit.my(who, 'POST', `/subscriptions/${id}/plan-switch`, { requestId: randomUUID(), ...body });
const withdraw = (who: Member, id: string) => kit.my(who, 'DELETE', `/subscriptions/${id}/plan-switch`);
/** Confirm what is shown now. */
async function change(g: Gym, who: Member, id: string, planId: string, timing = 'renewal', extra: object = {}) {
  const shown = await kit.expectOk(quote(who, id, planId, timing));
  const payment = timing === 'now' && shown.amount > 0 ? { payment: g.payWith(who) } : {};
  return send(who, id, { planId, timing, expectedAmount: shown.amount, expectedCredits: shown.credits, ...payment, ...extra });
}
const mine = async (who: Member): Promise<Json[]> => (await kit.expectOk(kit.my(who, 'GET', '/subscriptions'))) as Json[];

/** The same at another time, past the routes. */
const as = (who: Member) => ({ personId: who.personId, selfId: who.personId });
const quoteAt = (g: Gym, who: Member, id: string, planId: string, now: string, timing: 'now' | 'renewal' = 'now') =>
  h.db.withOrg(g.owner.orgId, (tx) => previewSwitch(tx, id, { planId, timing }, at(now), as(who)));
async function changeAt(g: Gym, who: Member, id: string, planId: string, now: string, timing: 'now' | 'renewal' = 'now') {
  const shown = await quoteAt(g, who, id, planId, now, timing);
  await switchPlan(kit.deps, {
    orgId: g.owner.orgId, subscriptionId: id, byUserId: who.userId, member: as(who), now: at(now), requestId: randomUUID(), planId, timing,
    expectedAmount: shown.amount, expectedPayBackAmount: 0, expectedCredits: shown.credits, payment: g.payWith(who),
  });
  return shown;
}
const setCredits = (id: string, n: number) => kit.rows('update subscriptions set credits_remaining = $2 where id = $1', id, n);

describe('what the gym allows', () => {
  it('is nothing until it says so, then changes at the renewal, then also at once', async () => {
    const g = await openGym({});
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    expect((await kit.expectOk(kit.my(mia, 'GET', '/billing-settings'))).memberPlanChanges).toBe('off');
    const body = { planId: g.plus.id, expectedAmount: 12000, expectedCredits: null };
    expect((await quote(mia, id, g.plus.id)).statusCode).toBe(403);
    expect((await send(mia, id, { ...body, timing: 'renewal' })).statusCode).toBe(403);

    await kit.ok(g.owner, 'PATCH', '/billing-settings', { memberPlanChanges: 'renewal' });
    expect((await quote(mia, id, g.plus.id, 'now')).statusCode).toBe(403);
    expect((await send(mia, id, { ...body, timing: 'now', expectedAmount: 6000, payment: g.payWith(mia) })).statusCode).toBe(403);
    expect((await kit.expectOk(change(g, mia, id, g.plus.id))).nextPlan).toMatchObject({ name: 'Plus', byMember: true });
    await kit.expectOk(withdraw(mia, id));

    await kit.ok(g.owner, 'PATCH', '/billing-settings', { memberPlanChanges: 'now' });
    expect(await kit.expectOk(change(g, mia, id, g.plus.id, 'now'))).toMatchObject({ planName: 'Plus', planChange: { fromPlanName: 'Basic', byMember: true } });
    expect(await kit.bills(id)).toEqual([[6000, 0, 'paid'], [6000, 0, 'paid']]);
  });

  it('is the plans marked for it, with one answer for all others', async () => {
    const g = await openGym();
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    const retired = await g.plan({ name: 'Retired', membersMayChoose: true });
    await kit.ok(g.owner, 'PATCH', `/plans/${retired.id}`, { active: false });
    const euro = await g.plan({ name: 'Euro', currency: 'EUR', membersMayChoose: true });
    const pack = await g.plan({ kind: 'pack', classCredits: 5, intervalUnit: undefined, membersMayChoose: true });
    expect(pack.membersMayChoose).toBe(false);
    const elsewhere = await (await kit.gym()).plan({ membersMayChoose: true });
    const answers = new Set<string>();
    for (const planId of [g.closed.id, retired.id, euro.id, pack.id, elsewhere.id, randomUUID()]) {
      answers.add((await quote(mia, id, planId)).body);
      answers.add((await send(mia, id, { planId, timing: 'renewal', expectedAmount: 0, expectedCredits: null })).body);
    }
    expect([...answers]).toEqual([expect.stringContaining('Members cannot change to this plan themselves')]);
    // One that stops being open while it is on the screen is refused too.
    await kit.ok(g.owner, 'PATCH', `/plans/${g.plus.id}`, { membersMayChoose: false });
    expect((await send(mia, id, { planId: g.plus.id, timing: 'renewal', expectedAmount: 12000, expectedCredits: null })).statusCode).toBe(400);
  });

  it('is only for their own membership, and paid with their own method', async () => {
    const g = await openGym();
    const [mia, max] = [await g.member(), await g.member()];
    const { id } = await g.sell(mia, g.basic.id);
    expect((await quote(max, id, g.plus.id)).statusCode).toBe(404);
    expect((await send(max, id, { planId: g.plus.id, timing: 'renewal', expectedAmount: 12000, expectedCredits: null })).statusCode).toBe(404);
    expect((await withdraw(max, id)).statusCode).toBe(404);
    const stranger = await registerOwner(h);
    expect((await h.app.inject({ method: 'DELETE', url: `/v1/my/orgs/${g.owner.orgId}/subscriptions/${id}/plan-switch`, headers: stranger.headers })).statusCode).toBe(404);
    expect((await change(g, mia, id, g.plus.id, 'now', { payment: { type: 'method', paymentMethodId: max.methodId } })).statusCode).toBe(400);
    expect((await change(g, mia, id, g.plus.id, 'now', { payment: { type: 'manual' } })).statusCode).toBe(403);
    expect((await change(g, mia, id, g.plus.id, 'now', { payment: undefined })).statusCode).toBe(400);
    expect((await mine(mia))[0]).toMatchObject({ planName: 'Basic', nextPlan: null });
  });
});

describe('a change at the renewal', () => {
  it('bills the new plan then; the member can replace or withdraw it until it happens', async () => {
    const g = await openGym({ memberPlanChanges: 'renewal' }, { basic: 4, plus: 9 });
    const mia = await g.member();
    const { id, currentPeriodEnd } = await g.sell(mia, g.basic.id);
    expect(await kit.expectOk(quote(mia, id, g.plus.id))).toMatchObject({ amount: 12000, credits: 9, startsAt: currentPeriodEnd, bookings: [] });
    await kit.expectOk(change(g, mia, id, g.plus.id));
    expect(await kit.expectOk(withdraw(mia, id))).toMatchObject({ nextPlan: null, renewalAmount: 6000 });
    // Withdrawing twice changes nothing.
    await kit.expectOk(withdraw(mia, id));
    await kit.expectOk(change(g, mia, id, g.plus.id));
    await kit.rows("update subscriptions set current_period_end = now() - interval '1 minute' where id = $1", id);
    await h.runJob('billing.renewals');
    expect((await mine(mia))[0]).toMatchObject({ planName: 'Plus', creditsRemaining: 9, nextPlan: null, planChange: { byMember: true } });
    expect((await kit.bills(id)).map((b) => b[0]).sort((a, b) => a - b)).toEqual([6000, 12000]);
  });

  it('can be to a cheaper plan, and be planned with a payment overdue or a hold to come, but not once it is canceled', async () => {
    const g = await openGym({ memberPlanChanges: 'renewal' });
    const mia = await g.member();
    const { id } = await g.sell(mia, g.plus.id);
    await kit.rows("update subscriptions set status = 'past_due' where id = $1", id);
    expect((await kit.expectOk(change(g, mia, id, g.basic.id))).nextPlan.name).toBe('Basic');
    await kit.rows("update subscriptions set status = 'active' where id = $1", id);
    const today = localDate(new Date(), 'UTC');
    await kit.ok(g.owner, 'POST', `/subscriptions/${id}/holds`, { requestId: randomUUID(), startsOn: today, endsOn: addDays(today, 10), reason: 'work' });
    const [held] = await mine(mia);
    expect((await kit.expectOk(quote(mia, id, g.basic.id))).startsAt).toBe(held!.currentPeriodEnd);

    expect((await kit.expectOk(kit.my(mia, 'POST', `/subscriptions/${id}/cancel`, {}))).nextPlan).toBeNull();
    expect((await quote(mia, id, g.basic.id)).statusCode).toBe(409);
    await kit.expectOk(kit.my(mia, 'POST', `/subscriptions/${id}/resume`));
    expect((await mine(mia))[0]!.nextPlan).toBeNull();
  });

  it('asks again when the price has changed since it was shown', async () => {
    const g = await openGym();
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    await kit.ok(g.owner, 'PATCH', `/plans/${g.plus.id}`, { priceAmount: 13000 });
    const body = { planId: g.plus.id, timing: 'renewal', expectedAmount: 12000, expectedCredits: null };
    expect(await kit.refusal(send(mia, id, body))).toEqual([409, 'amount_changed']);
    expect(await kit.refusal(send(mia, id, { ...body, timing: 'now', expectedAmount: 6000, payment: g.payWith(mia) }))).toEqual([409, 'amount_changed']);
    await kit.ok(g.owner, 'PATCH', `/plans/${g.plus.id}`, { classCredits: 3 });
    expect(await kit.refusal(send(mia, id, { ...body, expectedAmount: 13000 }))).toEqual([409, 'amount_changed']);
  });

  it('that staff planned stays with staff, who can also call off one of a member', async () => {
    const g = await openGym();
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    const byStaff = (planId: string, expectedAmount: number) => kit.ok(g.owner, 'POST', `/subscriptions/${id}/plan-switch`, { requestId: randomUUID(), planId, timing: 'renewal', expectedAmount });
    const planned = await byStaff(g.closed.id, 9000);
    expect(planned.nextPlan).toMatchObject({ name: 'Staff only', byMember: false, byName: expect.any(String) });
    expect((await mine(mia))[0]!.nextPlan).toMatchObject({ name: 'Staff only', byMember: false, byName: null });
    expect((await withdraw(mia, id)).statusCode).toBe(409);
    for (const timing of ['now', 'renewal']) expect((await quote(mia, id, g.plus.id, timing)).statusCode).toBe(409);
    await kit.ok(g.owner, 'DELETE', `/subscriptions/${id}/plan-switch`);
    expect(await kit.mail(g.owner.orgId, mia.email)).not.toContain('Your change to Staff only was called off');

    await kit.expectOk(change(g, mia, id, g.plus.id));
    const [shown] = await kit.ok(g.owner, 'GET', `/people/${mia.personId}/subscriptions`);
    expect(shown.nextPlan).toMatchObject({ byMember: true, byName: 'Mia Member' });
    expect(await kit.mail(g.owner.orgId, mia.email)).toContain('Your membership changes to Plus');
    await kit.ok(g.owner, 'DELETE', `/subscriptions/${id}/plan-switch`);
    expect(await kit.mail(g.owner.orgId, mia.email)).toContain('Your change to Plus was called off');
    // Replacing it is news as well; what the gym has stopped allowing can still be withdrawn.
    await kit.expectOk(change(g, mia, id, g.plus.id));
    await byStaff(g.closed.id, 9000);
    expect((await kit.mail(g.owner.orgId, mia.email)).filter((s) => s === 'Your change to Plus was called off')).toHaveLength(2);
    await kit.ok(g.owner, 'DELETE', `/subscriptions/${id}/plan-switch`);
    await kit.expectOk(change(g, mia, id, g.plus.id));
    await kit.ok(g.owner, 'PATCH', '/billing-settings', { memberPlanChanges: 'off' });
    expect((await kit.expectOk(withdraw(mia, id))).nextPlan).toBeNull();
  });
});

describe('a change at once', () => {
  it('never pays anything back: a plan worth less waits for the renewal', async () => {
    const g = await openGym();
    const mia = await g.member();
    const { id } = await g.sell(mia, g.plus.id);
    const refused = await quote(mia, id, g.basic.id, 'now');
    expect([refused.statusCode, refused.json().error.message]).toEqual([409, expect.stringContaining('costs less than the time that is already paid for')]);
    expect((await send(mia, id, { planId: g.basic.id, timing: 'now', expectedAmount: 0, expectedCredits: null })).statusCode).toBe(409);
    expect(await kit.rows('select id from refunds where org_id = $1', g.owner.orgId)).toEqual([]);
    await kit.expectOk(change(g, mia, id, g.basic.id));
  });

  it('leaves the credits that were used used: the old plan counts for the days gone, the new one for those to come', async () => {
    const g = await openGym({ memberPlanChanges: 'now' }, { basic: 8, plus: 12 });
    const mia = await g.member();
    const sold = () => g.sold(mia, g.basic.id, '2024-04-01T10:00:00Z');
    const after = async (left: number, now: string) => {
      const id = await sold();
      await setCredits(id, left);
      const { credits } = await changeAt(g, mia, id, g.plus.id, now);
      expect((await kit.sub(id)).credits_remaining).toBe(credits);
      return credits;
    };
    // On the first day it is as if Plus had been bought: twelve, less the eight that were used.
    expect(await after(0, '2024-04-01T12:00:00Z')).toBe(4);
    // Ten of thirty days gone: a third of 8 and two thirds of 12 are 10.67.
    expect(await after(8, '2024-04-11T09:00:00Z')).toBe(10);
    expect(await after(0, '2024-04-11T09:00:00Z')).toBe(2);
    // The day before the renewal a thirtieth of the difference is paid, and buys no class.
    expect(await after(0, '2024-04-30T09:00:00Z')).toBe(0);
  });

  it('is refused when more credits were used than the new plan includes', async () => {
    const g = await openGym();
    const [many, few] = [await g.plan({ name: 'Many', priceAmount: 6000, classCredits: 10 }), await g.plan({ name: 'Few', priceAmount: 9000, classCredits: 4, membersMayChoose: true })];
    const mia = await g.member();
    const id = await g.sold(mia, many.id, '2024-04-01T10:00:00Z');
    await setCredits(id, 0);
    await expect(quoteAt(g, mia, id, few.id, '2024-04-02T09:00:00Z')).rejects.toThrow('More classes have been used');
    await setCredits(id, 10);
    expect((await quoteAt(g, mia, id, few.id, '2024-04-02T09:00:00Z')).credits).toBe(4);
  });

  it('does not carry unused credits into a new period, but does count what was used too early', async () => {
    const g = await openGym();
    const [monthly, yearly] = [await g.plan({ name: 'Monthly', priceAmount: 6000, classCredits: 8 }), await g.plan({ name: 'Yearly', priceAmount: 60000, intervalUnit: 'year', classCredits: 100, membersMayChoose: true })];
    const mia = await g.member();
    const id = await g.sold(mia, monthly.id, '2023-04-01T10:00:00Z');
    expect((await quoteAt(g, mia, id, yearly.id, '2023-04-30T09:00:00Z')).credits).toBe(100);
    await setCredits(id, 0);
    expect((await quoteAt(g, mia, id, yearly.id, '2023-04-16T09:00:00Z')).credits).toBe(96);
    expect((await changeAt(g, mia, id, yearly.id, '2023-04-16T09:00:00Z')).amount).toBe(57000);
  });

  it('happens once in a paid period, whoever made it, so that going back and forth gains nothing', async () => {
    const g = await openGym();
    const twin = await g.plan({ name: 'Twin', priceAmount: 12000, classCredits: 5, membersMayChoose: true });
    const mia = await g.member();
    const id = await g.sold(mia, g.basic.id, '2024-04-01T10:00:00Z');
    await changeAt(g, mia, id, g.plus.id, '2024-04-05T10:00:00Z');
    await expect(quoteAt(g, mia, id, twin.id, '2024-04-05T11:00:00Z')).rejects.toThrow('has already changed');
    await changeAt(g, mia, id, twin.id, '2024-04-05T11:00:00Z', 'renewal');
    await h.runJob('billing.renewals', at('2024-05-01T10:00:00Z'));
    expect(await kit.sub(id)).toMatchObject({ plan_id: twin.id, credits_remaining: 5 });
    expect((await changeAt(g, mia, id, g.plus.id, '2024-05-02T10:00:00Z')).amount).toBe(0);
  });

  it('waits for the renewal on its last day, on hold, and with an unpaid or unfinished period', async () => {
    const g = await openGym();
    const mia = await g.member();
    const id = await g.sold(mia, g.basic.id, '2024-04-01T10:00:00Z');
    const now = '2024-04-11T10:00:00Z';
    await expect(quoteAt(g, mia, id, g.plus.id, '2024-05-01T09:00:00Z')).rejects.toThrow('renews today');
    await expect(quoteAt(g, mia, id, g.plus.id, '2024-05-01T10:00:00Z')).rejects.toThrow('just being renewed');
    await kit.rows("update subscriptions set status = 'past_due' where id = $1", id);
    await expect(quoteAt(g, mia, id, g.plus.id, now)).rejects.toThrow('unpaid invoice');
    await kit.rows("update subscriptions set status = 'active' where id = $1", id);
    const actor = { kind: 'staff', userId: g.owner.userId } as const;
    await createHold(kit.deps, g.owner.orgId, id, actor, { requestId: randomUUID(), startsOn: '2024-04-10', endsOn: '2024-04-20', reason: 'work' }, at('2024-04-09T10:00:00Z'));
    await expect(quoteAt(g, mia, id, g.plus.id, now)).rejects.toThrow('on hold');
    await h.runJob('billing.holds', at('2024-04-20T00:00:00Z'));
    // Twenty-one days were left when the hold began, and still are.
    expect((await quoteAt(g, mia, id, g.plus.id, '2024-04-20T10:00:00Z')).amount).toBe(4200);
  });

  it('needs bookings that the new plan does not pay for canceled first, and shows them to nobody but the member', async () => {
    const g = await openGym();
    const [yoga, rowing] = await Promise.all(['Yoga', 'Rowing'].map((name) => kit.ok(g.owner, 'POST', '/class-types', { name })));
    const yogaOnly = await g.plan({ name: 'Yoga plus', priceAmount: 9000, classTypeIds: [yoga.id], membersMayChoose: true });
    const counted = await g.plan({ name: 'Counted', priceAmount: 9000, classCredits: 10, membersMayChoose: true });
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    const book = async (classTypeId: string, days: number) => {
      const sessionId = await kit.addClass(g.owner, g.locationId, soon(days));
      await kit.rows('update class_sessions set class_type_id = $2 where id = $1', sessionId, classTypeId);
      return kit.expectOk(kit.my(mia, 'POST', '/reservations', { sessionId }));
    };
    await book(yoga.id, 2);
    expect((await kit.expectOk(quote(mia, id, yogaOnly.id, 'now'))).bookings).toEqual([]);
    const row = await book(rowing.id, 3);
    const shown = await kit.expectOk(quote(mia, id, yogaOnly.id, 'now'));
    expect(shown.bookings).toMatchObject([{ id: row.id, kind: 'class', waitlisted: false }]);
    expect(await kit.refusal(change(g, mia, id, yogaOnly.id, 'now'))).toEqual([409, 'bookings_not_covered']);
    // Booked without a credit, they would come on top of those of a plan that counts.
    expect((await kit.expectOk(quote(mia, id, counted.id, 'now'))).bookings).toHaveLength(2);
    expect((await kit.expectOk(quote(mia, id, yogaOnly.id))).bookings).toEqual([]);
    await kit.expectOk(kit.my(mia, 'DELETE', `/reservations/${row.id}`));
    expect((await kit.expectOk(change(g, mia, id, yogaOnly.id, 'now'))).planName).toBe('Yoga plus');
  });

  it('keeps count of what is booked while the bank takes its time', async () => {
    const g = await openGym({ memberPlanChanges: 'now' }, { basic: 8, plus: 12 });
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    const charge = vi.spyOn(h.fake, 'charge').mockRejectedValueOnce(new Error('unreachable'));
    const requestId = randomUUID();
    const shown = await kit.expectOk(quote(mia, id, g.plus.id, 'now'));
    const body = { requestId, planId: g.plus.id, timing: 'now', expectedAmount: shown.amount, expectedCredits: shown.credits, payment: g.payWith(mia) };
    expect((await send(mia, id, body)).statusCode).toBe(502);
    charge.mockRestore();
    await kit.expectOk(kit.my(mia, 'POST', '/reservations', { sessionId: await kit.addClass(g.owner, g.locationId, soon(2)) }));
    // Sent again, it is the same request and the same charge.
    expect(await kit.expectOk(send(mia, id, body))).toMatchObject({ planName: 'Plus', creditsRemaining: 11 });
    expect((await kit.expectOk(send(mia, id, body))).creditsRemaining).toBe(11);
    expect(await kit.bills(id)).toHaveLength(2);
  });

  it('changes nothing when the card is declined, and can be tried again with another', async () => {
    const g = await openGym();
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    const bad = { type: 'method', paymentMethodId: await mia.card(FAKE_METHODS.decline) };
    expect((await change(g, mia, id, g.plus.id, 'now', { payment: bad })).statusCode).toBe(402);
    expect((await mine(mia))[0]).toMatchObject({ planName: 'Basic', status: 'active', planChange: null });
    await kit.expectOk(change(g, mia, id, g.plus.id, 'now'));
  });
});

describe('asking often', () => {
  it('is limited to a few changes a day, over all memberships and also when sent together', async () => {
    const g = await openGym();
    const mia = await g.member();
    const [one, two] = [await g.sell(mia, g.basic.id), await g.sell(mia, g.basic.id)];
    for (let i = 0; i < 4; i++) {
      await kit.expectOk(change(g, mia, one.id, g.plus.id));
      await kit.expectOk(withdraw(mia, one.id));
    }
    const both = await Promise.all([one, two].map(({ id }) => change(g, mia, id, g.plus.id)));
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 429]);
    // Staff still can, and the next day so can the member.
    await kit.ok(g.owner, 'POST', `/subscriptions/${two.id}/plan-switch`, { requestId: randomUUID(), planId: g.plus.id, timing: 'renewal', expectedAmount: 12000 });
    await kit.ok(g.owner, 'DELETE', `/subscriptions/${two.id}/plan-switch`);
    await kit.rows("update plan_switches set created_at = created_at - interval '1 day' where org_id = $1", g.owner.orgId);
    await kit.expectOk(change(g, mia, two.id, g.plus.id));
  });

  it('at the same moment changes the plan and charges once', async () => {
    const g = await openGym();
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    const body = { requestId: randomUUID(), planId: g.plus.id, timing: 'now', expectedAmount: 6000, expectedCredits: null, payment: g.payWith(mia) };
    const same = await Promise.all([send(mia, id, body), send(mia, id, body)]);
    expect(same.map((r) => r.statusCode)).toEqual([200, 200]);
    const others = await Promise.all([send(mia, id, { ...body, requestId: randomUUID() }), send(mia, id, { ...body, requestId: randomUUID() })]);
    expect(others.map((r) => r.statusCode)).toEqual([409, 409]);
    expect(await kit.bills(id)).toHaveLength(2);
  });

  it('writes to staff once for each change, and not again when it takes effect', async () => {
    const g = await openGym();
    const mia = await g.member();
    const { id } = await g.sell(mia, g.basic.id);
    await kit.expectOk(change(g, mia, id, g.plus.id, 'now'));
    const told = async () => (await kit.inbox(g.owner)).filter((s: string) => s.startsWith('Mia Member changes to'));
    expect(await told()).toEqual(['Mia Member changes to Plus']);
    await kit.expectOk(change(g, mia, id, g.basic.id));
    expect(await told()).toHaveLength(2);
    await kit.rows("update subscriptions set current_period_end = now() - interval '1 minute' where id = $1", id);
    await h.runJob('billing.renewals');
    expect(await told()).toHaveLength(2);
    expect(await kit.mail(g.owner.orgId, mia.email)).toEqual(expect.arrayContaining(['You are now on Plus', 'Your membership changes to Basic', 'You are now on Basic']));
  });
});

it('never leaves more credits than either plan has, for any day and use', () => {
  for (const [granted, next] of [[8, 12], [12, 8], [3, 3], [1, 30]] as const) {
    for (let days = 1; days <= 30; days++) {
      for (let used = 0; used <= granted; used++) {
        const left = granted - used;
        const add = creditsToAdd({ left, granted, unused: { days, ofDays: 30 }, next, part: { days, ofDays: 30 }, sameEnd: true });
        const fair = Math.floor((granted * (30 - days) + next * days) / 30);
        expect(add === undefined ? undefined : left + add + used).toBe(fair < used ? undefined : fair);
      }
    }
  }
});
