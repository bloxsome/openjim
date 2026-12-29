import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { describe, expect, it, vi } from 'vitest';
import { addDays, localDate } from '../../lib/time.js';
import { harnessForFile } from '../../test/harness.js';
import { membershipKit } from '../../test/memberships.js';
import { firstCharge } from './purchasing.js';
import { createHold } from './holds.service.js';
import { payBackAgain, previewSwitch, switchPlan } from './switching.js';

const h = harnessForFile();
const kit = membershipKit(h);

const at = (iso: string) => new Date(iso);
const day = (n: number) => addDays(localDate(new Date(), 'America/New_York'), n);

type Gym = Awaited<ReturnType<ReturnType<typeof membershipKit>['gym']>>;
type Change = { planId: string; timing?: 'now' | 'renewal'; payment?: { type: 'manual' } | { type: 'method'; paymentMethodId: string }; requestId?: string };

const preview = (g: Gym, id: string, planId: string, now: string, timing: 'now' | 'renewal' = 'now') =>
  h.db.withOrg(g.owner.orgId, (tx) => previewSwitch(tx, id, { planId, timing }, at(now)));
/** Confirm what the preview shows at that moment. */
async function change(g: Gym, id: string, { timing = 'now', requestId = randomUUID(), ...input }: Change, now: string) {
  const shown = await preview(g, id, input.planId, now, timing);
  await switchPlan(kit.deps, {
    ...input, timing, requestId, orgId: g.owner.orgId, subscriptionId: id, byUserId: g.owner.userId, now: at(now), expectedAmount: shown.amount, expectedPayBackAmount: shown.payBackAmount,
  });
  return shown;
}
const switches = async (id: string) => (await kit.rows('select status from plan_switches where subscription_id = $1 order by created_at', id)).map((s) => s.status);
const refundsOf = (g: Gym) => kit.rows('select amount, status, provider from refunds where org_id = $1 order by created_at', g.owner.orgId);

describe('the first charge', () => {
  it('is made at the sale for a membership that starts later, which admits from its first day', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const plan = await g.plan();
    const first = await kit.expectOk(kit.my(mia, 'GET', `/plans/${plan.id}/first-charge?startsOn=${day(10)}`));
    expect(first).toMatchObject({ amount: 15000, renewalAmount: 15000 });
    const payload = { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: mia.methodId }, startsOn: day(10) };
    const { subscription, invoice } = await kit.expectOk(kit.my(mia, 'POST', '/subscriptions', payload));
    expect(subscription).toMatchObject({ startedAt: first.startsAt, currentPeriodEnd: first.periodEnd });
    expect(localDate(at(subscription.startedAt), 'America/New_York')).toBe(day(10));
    expect(invoice.status).toBe('paid');

    const book = async (days: number) => kit.my(mia, 'POST', '/reservations', { sessionId: await kit.addClass(g.owner, g.locationId, new Date(Date.now() + days * 86_400_000)) });
    const early = await book(5);
    expect(early.statusCode).toBe(403);
    expect(early.json().error.message).toContain('Unlimited starts on');
    await kit.expectOk(book(12));
  });

  it('is made once, and says so when the request is repeated with something else in it', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const other = await mia.card(FAKE_METHODS.decline);
    const [plan, plus] = [await g.plan(), await g.plan({ name: 'Plus' })];
    const byCard = (paymentMethodId: string) => ({ type: 'method', paymentMethodId });
    const send = (body: object) => kit.my(mia, 'POST', '/subscriptions', body);
    const later = { requestId: randomUUID(), planId: plan.id, payment: byCard(mia.methodId!), startsOn: day(10) };
    const { subscription } = await kit.expectOk(send(later));
    for (const change of [{ startsOn: day(11) }, { startsOn: undefined }, { planId: plus.id }, { payment: byCard(other) }]) {
      expect(await kit.refusal(send({ ...later, ...change }))).toEqual([409, 'already_sent']);
    }
    expect((await kit.expectOk(send(later))).subscription.id).toBe(subscription.id);
    // Billed to another card since, it is still what the first request asked for.
    await kit.rows('update subscriptions set payment_method_id = $2 where id = $1', subscription.id, other);
    expect((await kit.expectOk(send(later))).subscription.id).toBe(subscription.id);

    const now = { ...later, requestId: randomUUID(), startsOn: undefined };
    const { subscription: running } = await kit.expectOk(send(now));
    expect(await kit.refusal(send({ ...now, startsOn: day(3) }))).toEqual([409, 'already_sent']);
    for (const again of [now, { ...now, startsOn: day(0) }]) expect((await kit.expectOk(send(again))).subscription.id).toBe(running.id);
    expect(await kit.rows('select 1 from subscriptions where person_id = $1', mia.personId)).toHaveLength(2);

    // One that was declined sold nothing, so there is nothing to check first.
    const declined = { ...now, requestId: randomUUID(), payment: byCard(other) };
    for (const again of [declined, { ...declined, planId: plus.id }]) expect((await kit.refusal(send(again)))[0]).toBe(402);
  });

  it('refuses a day that is past or too far ahead, and any for a pack', async () => {
    const g = await kit.gym();
    const mia = await g.member();
    const [plan, pack] = [await g.plan(), await g.plan({ kind: 'pack', classCredits: 10, intervalUnit: undefined })];
    const sell = async (planId: string, startsOn: string) =>
      (await kit.call(g.owner, 'POST', `/people/${mia.personId}/subscriptions`, { requestId: randomUUID(), planId, payment: { type: 'manual' }, startsOn })).statusCode;
    expect([await sell(plan.id, day(-1)), await sell(plan.id, day(366)), await sell(pack.id, day(1)), await sell(pack.id, day(0))]).toEqual([400, 400, 400, 201]);
  });

  it('covers the days up to the billing day of the gym, with class credits rounded up', async () => {
    const g = await kit.gym('America/New_York', { billingDay: 1 });
    const plan = await g.plan({ classCredits: 10, taxRateId: await g.taxRate(10) });
    const quote = await h.db.withOrg(g.owner.orgId, (tx) => firstCharge(tx, g.owner.orgId, plan.id, undefined, at('2024-02-20T15:00:00Z')));
    // Ten of the 29 days of February 2024: 5172.41 and 3.4 classes.
    expect(quote).toMatchObject({ days: 10, ofDays: 29, amount: 5689, taxAmount: 517, credits: 4, renewalAmount: 16500, periodEnd: '2024-03-01T05:00:00.000Z' });
    const id = await g.sold(await g.member(), plan.id, '2024-02-20T15:00:00Z');
    await h.runJob('billing.renewals', at('2024-03-01T05:00:00Z'));
    expect(await kit.bills(id)).toEqual([[5689, 517, 'paid'], [16500, 1500, 'paid']]);
    expect(await kit.sub(id)).toMatchObject({ credits_remaining: 10, current_period_end: at('2024-04-01T04:00:00Z') });

    const yearly = await g.plan({ intervalUnit: 'year' });
    expect(await h.db.withOrg(g.owner.orgId, (tx) => firstCharge(tx, g.owner.orgId, yearly.id, undefined, at('2024-02-20T15:00:00Z')))).toMatchObject({ days: 366, ofDays: 366, amount: 15000 });
  });
});

describe('switching now', () => {
  it('credits the unused days, charges the new plan for them on one invoice, and keeps the renewal date', async () => {
    const g = await kit.gym('UTC');
    const [ten, five] = [await g.taxRate(10), await g.taxRate(5)];
    const [basic, plus] = [await g.plan({ name: 'Basic', priceAmount: 6000, taxRateId: ten }), await g.plan({ name: 'Plus', priceAmount: 12000, taxRateId: five, classCredits: 12 })];
    const mia = await g.member();
    const id = await g.sold(mia, basic.id, '2024-04-01T10:00:00Z');
    const shown = await change(g, id, { planId: plus.id, payment: g.payWith(mia) }, '2024-04-11T09:00:00Z');
    // Twenty of thirty days: 8000 + 5% less 4000 + 10%.
    expect(shown).toMatchObject({ amount: 4000, taxAmount: 0, payBackAmount: 0, credits: 8, renewalAmount: 12600, periodEnd: '2024-05-01T10:00:00.000Z' });
    expect(shown.lines.map((l) => [l.description, l.amount, l.taxAmount])).toEqual([['Plus, 20 of 30 days', 8400, 400], ['Unused time on Basic, 20 of 30 days', -4400, -400]]);
    expect(await kit.sub(id)).toMatchObject({ plan_id: plus.id, price_amount: 12000, credits_remaining: 8, current_period_end: at('2024-05-01T10:00:00Z') });

    await h.runJob('billing.renewals', at('2024-05-01T10:00:00Z'));
    expect(await kit.bills(id)).toEqual([[6600, 600, 'paid'], [4000, 0, 'paid'], [12600, 600, 'paid']]);
    expect(await kit.eventsOf(g.owner.orgId, 'subscription.plan_changed')).toHaveLength(1);
    // The recurring revenue counts whole periods, not the part that was billed.
    const { tiles } = await kit.ok(g.owner, 'GET', '/reports/revenue?from=2024-04-01&to=2024-04-20');
    expect(tiles.find((t: { metric: string }) => t.metric === 'mrr').value).toBe(12000);
  });

  it('pays back what the new plan costs less, to how it was paid', async () => {
    const g = await kit.gym('UTC');
    const [plus, basic] = [await g.plan({ name: 'Plus', priceAmount: 12000, taxRateId: await g.taxRate(20, true) }), await g.plan({ name: 'Basic', priceAmount: 6000 })];
    const mia = await g.member();
    const id = await g.sold(mia, plus.id, '2024-04-01T10:00:00Z');
    const shown = await change(g, id, { planId: basic.id }, '2024-04-16T09:00:00Z');
    expect(shown).toMatchObject({ amount: 0, payBackAmount: 3000, payBackByHand: false });
    expect(await refundsOf(g)).toEqual([{ amount: 3000, status: 'succeeded', provider: 'fake' }]);
    expect((await kit.bills(id))[1]).toEqual([0, -500, 'paid']);

    // Back again the same day: only the money that is still there is credited.
    const back = await change(g, id, { planId: plus.id, payment: g.payWith(mia) }, '2024-04-16T12:00:00Z');
    expect(back.amount).toBe(3000);
    expect(await kit.sub(id)).toMatchObject({ plan_id: plus.id, current_period_end: at('2024-05-01T10:00:00Z') });
  });

  it('can be refunded when more tax was credited than charged', async () => {
    const g = await kit.gym('UTC');
    const [taxed, exempt] = [await g.plan({ priceAmount: 6000, taxRateId: await g.taxRate(20) }), await g.plan({ name: 'Exempt', priceAmount: 12000 })];
    const mia = await g.member();
    const id = await g.sold(mia, taxed.id, '2014-04-01T10:00:00Z');
    expect(await change(g, id, { planId: exempt.id, payment: g.payWith(mia) }, '2014-04-16T10:00:00Z')).toMatchObject({ amount: 2400, taxAmount: -600 });
    const [paid] = await kit.rows('select p.id from payments p join invoices i on i.id = p.invoice_id where i.subscription_id = $1 and i.amount = 2400', id);
    for (const amount of [1000, 1400]) await kit.ok(g.owner, 'POST', `/payments/${paid!.id}/refund`, { requestId: randomUUID(), amount });
    expect(await kit.rows('select amount, tax_amount from refunds where payment_id = $1 order by amount', paid!.id)).toEqual([{ amount: 1000, tax_amount: 0 }, { amount: 1400, tax_amount: 0 }]);
  });

  it('divides by the days of the period that was sold, however often it switches and after a hold', async () => {
    const g = await kit.gym('UTC');
    const [basic, plus, less] = [await g.plan({ priceAmount: 6200 }), await g.plan({ name: 'Plus', priceAmount: 12400 }), await g.plan({ name: 'Less', priceAmount: 3100 })];
    const mia = await g.member();
    const id = await g.sold(mia, basic.id, '2014-01-23T10:00:00Z');
    // A period of 31 days, moved by ten: counted back from its end it would seem to have 28.
    const hold = { requestId: randomUUID(), startsOn: '2014-02-01', endsOn: '2014-02-11', reason: 'work' } as const;
    await createHold(kit.deps, g.owner.orgId, id, { kind: 'staff', userId: g.owner.userId }, hold, at('2014-01-30T10:00:00Z'));
    await h.runJob('billing.holds', at('2014-02-11T00:00:00Z'));
    expect((await change(g, id, { planId: plus.id, payment: g.payWith(mia) }, '2014-02-23T10:00:00Z')).amount).toBe(2000);
    const shown = await change(g, id, { planId: less.id }, '2014-02-24T10:00:00Z');
    expect(shown.lines.map((l) => l.description)).toEqual(['Less, 9 of 31 days', 'Unused time on Plus, 9 of 10 days, less what is paid back']);
    expect(shown.payBackAmount).toBe(3600 - 900);
  });

  it('begins a new period when the new plan is billed at another pace', async () => {
    const g = await kit.gym('UTC');
    const [monthly, yearly] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Yearly', priceAmount: 60000, intervalUnit: 'year' })];
    const mia = await g.member(null);
    const id = await g.sold(mia, monthly.id, '2023-04-01T10:00:00Z');
    const shown = await change(g, id, { planId: yearly.id, payment: { type: 'manual' } }, '2023-04-11T10:00:00Z');
    expect(shown).toMatchObject({ amount: 56000, periodEnd: '2024-04-11T10:00:00.000Z' });
    expect(await kit.bills(id)).toEqual([[6000, 0, 'paid'], [56000, 0, 'paid']]);
    expect(await kit.periodEnd(id)).toBe('2024-04-11T10:00:00.000Z');
  });

  it('changes nothing when the payment is declined, and says so again to a repeated request', async () => {
    const g = await kit.gym('UTC');
    const [basic, plus] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Plus', priceAmount: 12000 })];
    const mia = await g.member();
    const id = await g.sold(mia, basic.id, '2024-04-01T10:00:00Z');
    const bad = { type: 'method', paymentMethodId: await mia.card(FAKE_METHODS.decline) } as const;
    const requestId = randomUUID();
    for (let i = 0; i < 2; i++) await expect(change(g, id, { planId: plus.id, payment: bad, requestId }, '2024-04-11T10:00:00Z')).rejects.toMatchObject({ statusCode: 402 });
    expect(await kit.sub(id)).toMatchObject({ plan_id: basic.id, status: 'active', price_amount: 6000 });
    expect((await kit.bills(id)).map((b) => b[2])).toEqual(['paid', 'void']);
    await h.runJob('billing.retries', at('2024-04-20T10:00:00Z'));
    await h.runJob('billing.renewals', at('2024-05-01T10:00:00Z'));
    expect((await kit.bills(id))[2]).toEqual([6000, 0, 'paid']);
    // Nor does the declined switch show as a renewal that failed or as revenue.
    const { tiles } = await kit.ok(g.owner, 'GET', '/reports/revenue?from=2024-04-01&to=2024-04-20');
    expect(tiles.find((t: { metric: string }) => t.metric === 'mrr').value).toBe(6000);
  });

  it('says so when a request is repeated with something else in it, and nothing else', async () => {
    const g = await kit.gym('UTC');
    const [basic, plus, gold] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Plus', priceAmount: 12000 }), await g.plan({ name: 'Gold', priceAmount: 20000 })];
    const mia = await g.member();
    const other = await mia.card(FAKE_METHODS.pending);
    const [id, now] = [await g.sold(mia, basic.id, '2016-04-01T10:00:00Z'), '2016-04-11T10:00:00Z'];
    const sent = (fields: object) => ({ orgId: g.owner.orgId, subscriptionId: id, byUserId: g.owner.userId, now: at(now), requestId: randomUUID(), expectedPayBackAmount: 0, ...fields });
    const refused = async (input: ReturnType<typeof sent>, changes: object[]) => {
      for (const change of changes) await expect(switchPlan(kit.deps, { ...input, ...change } as never)).rejects.toMatchObject({ statusCode: 409, code: 'already_sent' });
      await switchPlan(kit.deps, input as never);
    };

    const planned = sent({ planId: plus.id, timing: 'renewal', expectedAmount: 12000 });
    await switchPlan(kit.deps, planned as never);
    const others = [{ timing: 'now', payment: g.payWith(mia) }, { planId: gold.id }];
    await refused(planned, others);
    // The renewal has carried it out: it still was one for the renewal.
    await h.runJob('billing.renewals', at('2016-05-01T10:00:00Z'));
    expect(await switches(id)).toEqual(['applied']);
    await refused(planned, others);

    const shown = await preview(g, id, gold.id, '2016-05-11T10:00:00Z');
    const atOnce = { ...sent({ planId: gold.id, timing: 'now', expectedAmount: shown.amount, payment: g.payWith(mia) }), now: at('2016-05-11T10:00:00Z') };
    await switchPlan(kit.deps, atOnce as never);
    await refused(atOnce, [{ timing: 'renewal' }, { planId: plus.id }, { expectedAmount: 1 }, { payment: { type: 'manual' } }, { payment: { type: 'method', paymentMethodId: other } }]);
    expect(await switches(id)).toEqual(['applied', 'applied']);
  });

  it('waits for an answer the provider did not give, and holds back the renewal until then', async () => {
    const g = await kit.gym('UTC');
    const [basic, plus] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Plus', priceAmount: 12000 })];
    const mia = await g.member();
    const id = await g.sold(mia, basic.id, '2017-04-01T10:00:00Z');
    const charge = vi.spyOn(h.fake, 'charge').mockRejectedValueOnce(new Error('unreachable'));
    await expect(change(g, id, { planId: plus.id, payment: g.payWith(mia) }, '2017-04-30T10:00:00Z')).rejects.toMatchObject({ statusCode: 502 });
    charge.mockRestore();
    expect(await switches(id)).toEqual(['charging']);
    expect((await kit.call(g.owner, 'POST', `/subscriptions/${id}/cancel`, { atPeriodEnd: false })).statusCode).toBe(409);
    await expect(change(g, id, { planId: plus.id, timing: 'renewal' }, '2017-04-30T10:00:00Z')).rejects.toThrow('still being paid for');
    await h.runJob('billing.renewals', at('2017-05-01T10:00:00Z'));
    expect(await kit.bills(id)).toHaveLength(2);
    await kit.rows("update payments set created_at = '2017-04-30T10:00:00Z' where org_id = $1", g.owner.orgId);
    await h.runJob('billing.retries', at('2017-05-01T10:00:00Z'));
    expect(await switches(id)).toEqual(['applied']);
    await h.runJob('billing.renewals', at('2017-05-01T10:15:00Z'));
    expect(await kit.sub(id)).toMatchObject({ plan_id: plus.id, current_period_end: at('2017-06-01T10:00:00Z') });
    expect((await kit.bills(id)).map((b) => b[0])).toEqual([6000, 200, 12000]);
  });

  it('applies while a bank debit settles, and is collected like any late payment if that bounces', async () => {
    const g = await kit.gym('UTC');
    const [basic, plus] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Plus', priceAmount: 12000 })];
    const mia = await g.member();
    const { id } = await g.sell(mia, basic.id);
    const payment = { type: 'method', paymentMethodId: await mia.card(FAKE_METHODS.pending) } as const;
    await change(g, id, { planId: plus.id, payment }, new Date().toISOString());
    expect(await kit.sub(id)).toMatchObject({ plan_id: plus.id, status: 'active' });
    expect((await kit.bills(id)).map((b) => b[2])).toEqual(['paid', 'open']);
    const [debit] = await kit.rows("select provider_payment_id from payments where org_id = $1 and status = 'pending'", g.owner.orgId);
    const signed = h.fake.signWebhook([{ type: 'payment.failed', providerPaymentId: debit!.provider_payment_id, reason: 'insufficient_funds', retryable: true, metadata: {} }]);
    const headers = { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) };
    await h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/fake', headers, payload: signed.rawBody });
    expect(await kit.sub(id)).toMatchObject({ plan_id: plus.id, status: 'past_due' });
    expect((await kit.bills(id)).map((b) => b[2])).toEqual(['paid', 'open']);
  });

  it('happens once for requests sent together, and never against a renewal that runs at the same time', async () => {
    const g = await kit.gym('UTC');
    const [basic, plus] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Plus', priceAmount: 12000 })];
    const mia = await g.member();
    const id = await g.sold(mia, basic.id, '2016-04-01T10:00:00Z');
    const shown = await preview(g, id, plus.id, '2016-04-11T10:00:00Z');
    const same = {
      planId: plus.id, timing: 'now', payment: g.payWith(mia), requestId: randomUUID(), orgId: g.owner.orgId, subscriptionId: id, byUserId: g.owner.userId,
      now: at('2016-04-11T10:00:00Z'), expectedAmount: shown.amount, expectedPayBackAmount: shown.payBackAmount,
    } as const;
    await Promise.all([switchPlan(kit.deps, same), switchPlan(kit.deps, same)]);
    expect(await kit.bills(id)).toHaveLength(2);

    // The switch was confirmed a day before the renewal, which begins while it is carried out.
    const [done] = await Promise.allSettled([change(g, id, { planId: basic.id }, '2016-04-30T10:00:00Z'), h.runJob('billing.renewals', at('2016-05-01T10:00:00Z')), h.runJob('billing.renewals', at('2016-05-01T10:00:00Z'))]);
    await h.runJob('billing.renewals', at('2016-05-01T10:15:00Z'));
    const { plan_id, current_period_end } = await kit.sub(id);
    expect(current_period_end).toEqual(at('2016-06-01T10:00:00Z'));
    expect(plan_id).toBe(done.status === 'fulfilled' ? basic.id : plus.id);
    expect((await kit.bills(id)).at(-1)![0]).toBe(done.status === 'fulfilled' ? 6000 : 12000);
  });

  it('is refused when the amounts are not those that were shown, and where it cannot be worked out', async () => {
    const g = await kit.gym();
    const [basic, plus] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Plus', priceAmount: 12000 })];
    const mia = await g.member();
    const { id } = await g.sell(mia, basic.id);
    const send = (extra: object = {}) => kit.call(g.owner, 'POST', `/subscriptions/${id}/plan-switch`, { requestId: randomUUID(), planId: plus.id, timing: 'now', payment: g.payWith(mia), expectedAmount: 6000, ...extra });
    expect(await kit.refusal(send({ expectedAmount: 1 }))).toEqual([409, 'amount_changed']);
    expect((await send({ planId: basic.id })).statusCode).toBe(409);
    expect((await send({ payment: undefined })).statusCode).toBe(400);
    await kit.ok(g.owner, 'POST', `/subscriptions/${id}/holds`, { requestId: randomUUID(), startsOn: day(0), endsOn: day(5), reason: 'injury' });
    expect((await send()).statusCode).toBe(409);
    const [{ hold }] = await kit.ok(g.owner, 'GET', `/people/${mia.personId}/subscriptions`);
    await kit.ok(g.owner, 'POST', `/holds/${hold.id}/end`);
    await kit.rows("update subscriptions set status = 'past_due' where id = $1", id);
    expect((await send()).statusCode).toBe(409);
    await kit.rows("update subscriptions set status = 'active' where id = $1", id);
    expect(await kit.expectOk(send())).toMatchObject({ planName: 'Plus', priceAmount: 12000 });
    expect(await kit.mail(g.owner.orgId, mia.email)).toContain('You are now on Plus');
  });

  it('shows what a rejected refund leaves owed until it is paid back', async () => {
    const g = await kit.gym('UTC');
    const [plus, basic] = [await g.plan({ priceAmount: 12000 }), await g.plan({ name: 'Basic', priceAmount: 6000 })];
    const id = await g.sold(await g.member(), plus.id, '2024-04-01T10:00:00Z');
    const refund = vi.spyOn(h.fake, 'refund').mockResolvedValue({ status: 'failed', message: 'Card closed' });
    await change(g, id, { planId: basic.id }, '2024-04-16T10:00:00Z');
    const due = async () => (await kit.ok(g.owner, 'GET', `/people/${(await kit.sub(id)).person_id}/subscriptions`))[0].payBackDue;
    expect(await due()).toBe(3000);
    await expect(payBackAgain(kit.deps, g.owner.orgId, id, 'refund')).rejects.toThrow('Card closed');
    expect(await due()).toBe(3000);
    refund.mockRestore();
    await Promise.allSettled([kit.call(g.owner, 'POST', `/subscriptions/${id}/pay-back`, { method: 'by_hand' }), kit.call(g.owner, 'POST', `/subscriptions/${id}/pay-back`, { method: 'by_hand' })]);
    expect(await due()).toBe(0);
    expect((await refundsOf(g)).map((r) => r.status)).toEqual(['failed', 'failed', 'succeeded']);
    expect((await kit.call(g.owner, 'POST', `/subscriptions/${id}/pay-back`, { method: 'refund' })).statusCode).toBe(409);
  });
});

describe('switching at the renewal', () => {
  it('bills the new plan then, at the price agreed, after a hold if there is one', async () => {
    const g = await kit.gym('UTC');
    const [basic, plus, other] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Plus', priceAmount: 12000, classCredits: 9 }), await g.plan({ name: 'Other' })];
    const mia = await g.member();
    const id = await g.sold(mia, basic.id, '2015-04-01T10:00:00Z');
    await change(g, id, { planId: other.id, timing: 'renewal' }, '2015-04-05T10:00:00Z');
    expect(await change(g, id, { planId: plus.id, timing: 'renewal' }, '2015-04-05T10:00:00Z')).toMatchObject({ amount: 12000, startsAt: '2015-05-01T10:00:00.000Z' });
    expect(await switches(id)).toEqual(['canceled', 'scheduled']);
    await expect(change(g, id, { planId: other.id, payment: g.payWith(mia) }, '2015-04-06T10:00:00Z')).rejects.toThrow('Call that off first');
    const [shown] = await kit.ok(g.owner, 'GET', `/people/${mia.personId}/subscriptions`);
    expect(shown).toMatchObject({ planName: 'Unlimited', nextPlan: { name: 'Plus' }, renewalAmount: 12000 });

    await kit.ok(g.owner, 'PATCH', `/plans/${plus.id}`, { priceAmount: 14000 });
    await createHold(kit.deps, g.owner.orgId, id, { kind: 'staff', userId: g.owner.userId }, { requestId: randomUUID(), startsOn: '2015-04-11', endsOn: '2015-04-21', reason: 'work' }, at('2015-04-11T00:00:00Z'));
    await h.runJob('billing.holds', at('2015-04-21T00:00:00Z'));
    await Promise.all([h.runJob('billing.renewals', at('2015-05-11T10:00:00Z')), h.runJob('billing.renewals', at('2015-05-11T10:00:00Z'))]);
    expect(await kit.bills(id)).toEqual([[6000, 0, 'paid'], [12000, 0, 'paid']]);
    expect(await kit.sub(id)).toMatchObject({ plan_id: plus.id, credits_remaining: 9, current_period_end: at('2015-06-11T10:00:00Z') });
    expect(await switches(id)).toEqual(['canceled', 'applied']);
  });

  it('can be called off, and is when the membership is set to end', async () => {
    const g = await kit.gym();
    const [basic, plus] = [await g.plan({ priceAmount: 6000 }), await g.plan({ name: 'Plus', priceAmount: 12000 })];
    const mia = await g.member();
    const { id } = await g.sell(mia, basic.id);
    const send = () => kit.ok(g.owner, 'POST', `/subscriptions/${id}/plan-switch`, { requestId: randomUUID(), planId: plus.id, timing: 'renewal', expectedAmount: 12000 });
    expect((await send()).nextPlan.name).toBe('Plus');
    expect((await kit.ok(g.owner, 'DELETE', `/subscriptions/${id}/plan-switch`)).nextPlan).toBeNull();
    await send();
    expect(await kit.expectOk(kit.my(mia, 'POST', `/subscriptions/${id}/cancel`, {}))).toMatchObject({ nextPlan: null });
    expect(await switches(id)).toEqual(['canceled', 'canceled']);
  });
});
