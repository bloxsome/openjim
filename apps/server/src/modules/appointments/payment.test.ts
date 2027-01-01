import { randomUUID } from 'node:crypto';
import { FAKE_METHODS } from '@openjim/provider-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startHarness, transactionsAt, type Harness } from '../../test/harness.js';
import { appointmentWorld } from '../../test/appointments.js';
import { checkinWorld } from '../../test/checkin.js';

let h: Harness;
let w: ReturnType<typeof appointmentWorld>;
beforeAll(async () => {
  h = await startHarness();
  w = appointmentWorld(h);
});
afterEach(() => void vi.restoreAllMocks());
afterAll(() => h.close());

const plan = { type: 'plan' };
const method = (paymentMethodId: string) => ({ type: 'method', paymentMethodId });
const later = (ms: number) => new Date(Date.now() + ms);
const invoices = async (personId: string) =>
  (
    await h.db.pool.query(
      `select i.description, i.status, i.amount, coalesce((select sum(p.refunded_amount)::int from payments p where p.invoice_id = i.id), 0) as refunded
       from invoices i where i.person_id = $1 and i.amount > 0 order by i.created_at, i.id`,
      [personId],
    )
  ).rows;
const bookingsOf = async (personId: string) => (await h.db.pool.query('select status, credit_held, awaiting_payment from appointment_bookings where person_id = $1 order by created_at', [personId])).rows;

describe('a pack', () => {
  it('of ten sessions books ten of that type and nothing else', async () => {
    const g = await w.gym({ priceAmount: null });
    const nutrition = await g.addType({ name: 'Nutrition', priceAmount: null });
    const member = await g.member();
    expect(await w.refusal(g.book(member, w.at(3, '09:00'), plan))).toEqual([403, 'no_membership']);
    const pack = await g.sell(member.personId, 10);
    expect(await w.refusal(g.book(member, w.at(3, '09:00'), plan, { typeId: nutrition.id }))).toEqual([403, 'no_membership']);
    const session = await w.addClass(g.owner, g.locationId, new Date(w.at(3, '18:00')));
    expect(await w.refusal(w.my(member, 'POST', '/reservations', { sessionId: session }))).toEqual([403, 'no_membership']);
    expect(await w.refusal(w.call(g.owner, 'POST', '/checkins', { personId: member.personId, locationId: g.locationId }))).toEqual([403, 'no_membership']);

    // Twelve at once for the ten credits.
    const times = Array.from({ length: 12 }, (_, i) => w.at(3 + Math.floor(i / 6), `${String(8 + (i % 6)).padStart(2, '0')}:00`));
    const answers = await Promise.all(times.map((t) => w.refusal(g.book(member, t, plan))));
    expect(answers.filter(([status]) => status === 201)).toHaveLength(10);
    expect(answers.filter(([, code]) => code === 'no_credits')).toHaveLength(2);
    expect(await w.credits(pack)).toBe(0);
  });

  it('is part of a plan next to classes, and a plan has to cover something', async () => {
    const g = await w.gym({ priceAmount: null });
    const member = await g.member();
    await g.sell(member.personId, null, [g.pt.id], { classTypeIds: null });
    const booking = await w.created(g.book(member, w.at(3, '09:00'), plan));
    expect(booking.payment).toMatchObject({ kind: 'membership', planName: 'Coached' });
    const [made] = await w.ok(g.owner, 'GET', '/plans');
    expect(made).toMatchObject({ classTypes: null, appointmentTypes: [{ id: g.pt.id, name: 'Personal training' }] });
    expect((await w.call(g.owner, 'PATCH', `/plans/${made.id}`, { classTypeIds: [], appointmentTypeIds: [] })).json().error.message).toBe(
      'Choose what this plan covers: classes, appointments or open gym',
    );
    expect((await w.call(g.owner, 'PATCH', `/plans/${made.id}`, { appointmentTypeIds: [randomUUID()] })).statusCode).toBe(400);
  });
});

describe('canceling', () => {
  it('returns the credit until the cutoff and keeps it after, once', async () => {
    const g = await w.gym({ priceAmount: null, cancelCutoffMinutes: 600, minNoticeMinutes: 0 });
    const member = await g.member();
    const pack = await g.sell(member.personId, 3);
    const early = await w.created(g.book(member, w.at(3, '09:00'), plan));
    expect(early).toMatchObject({ canCancel: true, canReschedule: true, cancelNow: 'Your credit is returned to you.' });
    const all = await Promise.all([1, 2, 3].map(() => w.my(member, 'DELETE', `/appointments/${early.id}`)));
    expect(all.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(await w.credits(pack)).toBe(3);

    const late = await w.created(g.book(member, w.at(3, '09:00'), plan));
    await w.shift(late.appointmentId, 120);
    const [shown] = await w.created(w.my(member, 'GET', '/appointments'));
    expect(shown).toMatchObject({ canCancel: true, canReschedule: false, cancelNow: 'Your credit is not returned.' });
    const place = { coachUserId: g.coach.userId, locationId: g.locationId, startsAt: w.at(4, '09:00') };
    expect(await w.refusal(w.my(member, 'POST', `/appointments/${late.id}/reschedule`, place))).toEqual([409, 'too_late']);
    expect(await w.created(w.my(member, 'DELETE', `/appointments/${late.id}`))).toMatchObject({ status: 'canceled', late: true });
    expect(await w.credits(pack)).toBe(2);

    // Staff decide whether the rule applies.
    for (const [applyPolicy, left] of [[false, 2], [true, 1]] as const) {
      const booking = await w.created(g.book(member, w.at(3, '09:00'), plan));
      await w.shift(booking.appointmentId, 120);
      await w.ok(g.owner, 'POST', `/appointment-bookings/${booking.id}/cancel`, { applyPolicy });
      expect(await w.credits(pack)).toBe(left);
    }
    const begun = await w.created(g.book(member, w.at(3, '09:00'), plan));
    await w.shift(begun.appointmentId, -5);
    expect(await w.refusal(w.my(member, 'DELETE', `/appointments/${begun.id}`))).toEqual([409, 'session_started']);
  });

  it('gives money back in time, and charges the fee for canceling late', async () => {
    const g = await w.gym({ lateCancelForfeits: false, lateCancelFeeAmount: 1500 });
    const member = await g.member();
    const card = await member.card();
    const early = await w.created(g.book(member, w.at(3, '09:00'), method(card)));
    expect(early).toMatchObject({ payment: { kind: 'paid' }, cancelNow: 'What you paid is returned to you.' });
    expect((await w.created(w.my(member, 'DELETE', `/appointments/${early.id}`))).payment.kind).toBe('refunded');
    expect(await invoices(member.personId)).toMatchObject([{ status: 'paid', amount: 5000, refunded: 5000 }]);

    const late = await w.created(g.book(member, w.at(3, '09:00'), method(card)));
    await w.shift(late.appointmentId, 60);
    await w.created(w.my(member, 'DELETE', `/appointments/${late.id}`));
    expect((await invoices(member.personId)).slice(1)).toMatchObject([
      { status: 'paid', amount: 5000, refunded: 5000 },
      { description: expect.stringMatching(/^Late cancellation: Personal training, /), status: 'paid', amount: 1500, refunded: 0 },
    ]);
  });

  it('by the gym returns everything to everyone, whatever the time', async () => {
    const g = await w.gym({ capacity: 2 });
    const [a, b, c] = [await g.member(), await g.member(), await g.member()];
    const pack = await g.sell(a.personId, 2);
    const booking = await w.created(g.book(a, w.at(3, '09:00'), plan));
    await w.created(g.book(b, w.at(3, '09:00'), method(await b.card())));
    await w.shift(booking.appointmentId, 60);
    const canceled = await w.ok(g.coach, 'POST', `/appointments/${booking.appointmentId}/cancel`);
    expect(canceled).toMatchObject({ status: 'canceled', clients: [{ status: 'canceled' }, { status: 'canceled', payment: { kind: 'refunded' } }] });
    expect(await w.credits(pack)).toBe(2);
    await w.ok(g.coach, 'POST', `/appointments/${booking.appointmentId}/cancel`);
    expect((await w.events(g.owner.orgId)).filter((t) => t === 'appointment.canceled')).toHaveLength(2);
    // One to be paid later leaves nothing owed.
    const unpaid = await w.created(g.staffBook(c.personId, w.at(3, '12:00'), { payment: { type: 'later' } }));
    expect(unpaid.clients[0].payment.kind).toBe('unpaid');
    await w.ok(g.owner, 'POST', `/appointments/${unpaid.id}/cancel`);
    expect(await invoices(c.personId)).toMatchObject([{ status: 'void' }]);
  });
});

describe('moving', () => {
  it('keeps the credit, however often and at once it is done', async () => {
    const g = await w.gym({ priceAmount: null });
    const second = await g.addCoach('Bea Coach');
    const member = await g.member();
    const pack = await g.sell(member.personId, 5);
    const booking = await w.created(g.book(member, w.at(3, '09:00'), plan));
    const to = (startsAt: string, coachUserId = g.coach.userId) => w.my(member, 'POST', `/appointments/${booking.id}/reschedule`, { startsAt, coachUserId, locationId: g.locationId });
    // Half an hour later overlaps its own time, which it is about to leave.
    const moved = await w.created(to(w.at(3, '09:30')));
    expect(moved).toMatchObject({ id: booking.id, appointmentId: booking.appointmentId, startsAt: w.at(3, '09:30') });
    const offered = await w.created(w.my(member, 'GET', `/appointment-types/${g.pt.id}/slots?from=${w.at(3, '09:00')}&to=${w.at(3, '10:01')}&moving=${booking.id}&coachUserId=${g.coach.userId}`));
    expect(offered.map((s: any) => s.startsAt.slice(11, 16))).toEqual(['09:00', '09:30', '10:00']);

    const answers = await Promise.all([to(w.at(4, '09:00')), to(w.at(4, '11:00'), second.userId), to(w.at(5, '09:00')), to(w.at(5, '11:00'), second.userId)]);
    for (const res of answers) expect([200, 409]).toContain(res.statusCode);
    expect(answers.some((r) => r.statusCode === 200)).toBe(true);
    expect(await w.credits(pack)).toBe(4);
    const { rows } = await h.db.pool.query("select id from appointments where org_id = $1 and status = 'scheduled'", [g.owner.orgId]);
    expect(rows).toHaveLength(1);
    // The time it left is free again.
    expect((await g.slots(w.at(3, '09:30'), w.at(3, '09:31'), `&coachUserId=${g.coach.userId}`))).toHaveLength(1);
  });

  it('racing a cancellation neither loses nor doubles the credit', async () => {
    const g = await w.gym({ priceAmount: null });
    const member = await g.member();
    const pack = await g.sell(member.personId, 5);
    for (let i = 0; i < 5; i++) {
      const booking = await w.created(g.book(member, w.at(3, '09:00'), plan));
      const place = { startsAt: w.at(4, '09:00'), coachUserId: g.coach.userId, locationId: g.locationId };
      const [, canceled] = await Promise.all([w.my(member, 'POST', `/appointments/${booking.id}/reschedule`, place), w.my(member, 'DELETE', `/appointments/${booking.id}`)]);
      if (canceled.statusCode !== 200) await w.created(w.my(member, 'DELETE', `/appointments/${booking.id}`));
      expect(await w.credits(pack)).toBe(5);
    }
  });

  it('beyond the end of a pack takes a credit that lasts, or is refused and changes nothing', async () => {
    const g = await w.gym({ priceAmount: null, bookingHorizonDays: 60 });
    const member = await g.member();
    const short = await g.sell(member.personId, 5, [g.pt.id], { expiresAfterDays: 10 });
    const booking = await w.created(g.book(member, w.at(3, '09:00'), plan));
    const move = () => w.my(member, 'POST', `/appointments/${booking.id}/reschedule`, { startsAt: w.at(20, '09:00'), coachUserId: g.coach.userId, locationId: g.locationId });
    expect((await move()).statusCode).toBe(403);
    expect(await w.credits(short)).toBe(4);
    expect(await w.created(w.my(member, 'GET', '/appointments'))).toMatchObject([{ startsAt: w.at(3, '09:00') }]);
    const long = await g.sell(member.personId, 5, [g.pt.id], { name: 'Lasting' });
    expect((await w.created(move())).payment.planName).toBe('Lasting');
    expect([await w.credits(short), await w.credits(long)]).toEqual([5, 4]);
  });

  it('takes one person out of a shared time, and staff move everyone together', async () => {
    const g = await w.gym({ priceAmount: 0, capacity: 3 });
    const [a, b] = [await g.member(), await g.member()];
    const first = await w.created(g.book(a, w.at(3, '09:00')));
    const second = await w.created(g.book(b, w.at(3, '09:00')));
    expect(second.appointmentId).toBe(first.appointmentId);
    const place = { startsAt: w.at(4, '09:00'), coachUserId: g.coach.userId, locationId: g.locationId };
    const moved = await w.created(w.my(b, 'POST', `/appointments/${second.id}/reschedule`, place));
    expect(moved.appointmentId).not.toBe(first.appointmentId);
    // And back into the time the other still has, leaving nothing behind.
    await w.created(w.my(b, 'POST', `/appointments/${second.id}/reschedule`, { ...place, startsAt: w.at(3, '09:00') }));
    expect(await w.ok(g.owner, 'GET', `/appointments?from=${w.at(4, '00:00')}&to=${w.at(5, '00:00')}`)).toEqual([]);
    const together = await w.ok(g.owner, 'POST', `/appointments/${first.appointmentId}/move`, { ...place, startsAt: w.at(5, '09:20') });
    expect(together).toMatchObject({ startsAt: w.at(5, '09:20'), clients: [{ status: 'booked' }, { status: 'booked' }] });
    await w.addClass(g.owner, g.locationId, new Date(w.at(6, '09:00')), { coachUserId: g.coach.userId });
    expect(await w.refusal(w.call(g.owner, 'POST', `/appointments/${first.appointmentId}/move`, { ...place, startsAt: w.at(6, '09:30'), override: true }))).toEqual([409, 'slot_taken']);
  });
});

describe('paying per session', () => {
  it('needs a way to pay, charges it, and lets the time go when it is declined', async () => {
    const g = await w.gym();
    const [member, other] = [await g.member(), await g.member()];
    expect(await w.refusal(g.book(member, w.at(3, '09:00')))).toEqual([400, 'payment_required']);
    expect((await g.book(member, w.at(3, '09:00'), method(await other.card()))).statusCode).toBe(400);
    const requestId = randomUUID();
    const declined = method(await member.card(FAKE_METHODS.decline));
    for (let i = 0; i < 2; i++) expect(await w.refusal(g.book(member, w.at(3, '09:00'), declined, { requestId }))).toEqual([402, 'payment_failed']);
    // Nothing was booked, so there is nothing to check first.
    expect(await w.refusal(g.book(member, w.at(3, '10:00'), declined, { requestId }))).toEqual([402, 'payment_failed']);
    expect(await invoices(member.personId)).toMatchObject([{ status: 'void' }]);
    expect(await w.events(g.owner.orgId)).toEqual([]);
    expect(await w.created(w.my(member, 'GET', '/appointments'))).toEqual([]);
    const booking = await w.created(g.book(other, w.at(3, '09:00'), method((await w.created(w.my(other, 'GET', '/payment-methods')))[0].id)));
    expect(booking.payment.kind).toBe('paid');
    expect(await w.mail(g.owner.orgId, member.email)).toEqual([]);
  });

  it('is taken or recorded by whoever handles billing, not by the coach, and is reported as appointments', async () => {
    const g = await w.gym();
    const member = await g.member();
    const card = await member.card();
    for (const payment of [method(card), { type: 'manual' }]) {
      expect((await g.staffBook(member.personId, w.at(3, '09:00'), { payment }, g.coach)).statusCode).toBe(403);
    }
    expect((await g.staffBook(member.personId, w.at(3, '09:00'), { payment: { type: 'later' } }, g.coach)).statusCode).toBe(201);
    expect((await g.staffBook(member.personId, w.at(3, '11:00'), { payment: method(card) })).statusCode).toBe(201);
    const { rows } = await h.db.pool.query('select l.kind from invoice_lines l join invoices i on i.id = l.invoice_id where i.person_id = $1', [member.personId]);
    expect(rows).toEqual([{ kind: 'appointment' }, { kind: 'appointment' }]);
  });

  it('that is still settling counts as booked, and goes back once it has settled if canceled meanwhile', async () => {
    const g = await w.gym();
    const member = await g.member();
    const booking = await w.created(g.book(member, w.at(3, '09:00'), method(await member.card(FAKE_METHODS.pending))));
    expect(booking).toMatchObject({ status: 'booked', payment: { kind: 'pending' }, canCancel: true });
    await w.created(w.my(member, 'DELETE', `/appointments/${booking.id}`));
    await h.runJob('appointments.settle');
    expect(await invoices(member.personId)).toMatchObject([{ status: 'open', refunded: 0 }]);
    const { rows } = await h.db.pool.query("select p.id, p.provider_payment_id as ref from payments p join invoices i on i.id = p.invoice_id where i.person_id = $1", [member.personId]);
    await h.db.pool.query("update payments set status = 'succeeded' where id = $1", [rows[0].id]);
    await h.db.pool.query("update invoices set status = 'paid' where person_id = $1", [member.personId]);
    vi.spyOn(h.fake, 'refund').mockImplementation(async (_, input) => ({ status: 'succeeded', providerRefundId: 're_1', amount: input.amount! }));
    await h.runJob('appointments.settle');
    await h.runJob('appointments.settle');
    expect(await invoices(member.personId)).toMatchObject([{ refunded: 5000 }]);
    expect(h.fake.refund).toHaveBeenCalledTimes(1);
  });

  it.each([
    [FAKE_METHODS.ok, 'booked', 'You are booked: Personal training'],
    [FAKE_METHODS.decline, 'canceled', 'Not booked: Personal training'],
  ])('holds the time while the provider is silent, and clears up later (%s)', async (card, status, subject) => {
    const g = await w.gym();
    const [member, other] = [await g.member(), await g.member()];
    const paymentMethodId = await member.card(card);
    vi.spyOn(h.fake, 'charge').mockRejectedValueOnce(new Error('timeout'));
    expect(await w.refusal(g.book(member, w.at(3, '09:00'), method(paymentMethodId)))).toEqual([502, 'payment_unconfirmed']);
    expect(await bookingsOf(member.personId)).toMatchObject([{ status: 'booked', awaiting_payment: true }]);
    expect(await w.refusal(g.book(other, w.at(3, '09:00'), method(await other.card())))).toEqual([409, 'slot_taken']);
    const [mine] = await w.created(w.my(member, 'GET', '/appointments'));
    expect(mine).toMatchObject({ canCancel: false, payment: { kind: 'pending' } });
    expect(await w.refusal(w.my(member, 'DELETE', `/appointments/${mine.id}`))).toEqual([409, 'payment_pending']);
    expect((await w.my(member, 'DELETE', `/payment-methods/${paymentMethodId}`)).statusCode).toBe(409);
    await h.runJob('appointments.settle');
    expect(await bookingsOf(member.personId)).toMatchObject([{ awaiting_payment: true }]);

    await h.db.pool.query("update payments set created_at = now() - interval '10 minutes'");
    await h.db.pool.query("update appointment_bookings set created_at = now() - interval '10 minutes'");
    await h.runJob('billing.retries');
    await h.runJob('appointments.settle');
    await h.runJob('appointments.settle');
    expect(await bookingsOf(member.personId)).toMatchObject([{ status, awaiting_payment: false }]);
    expect(await w.mail(g.owner.orgId, member.email)).toContainEqual(expect.stringContaining(subject));
  });

  it('asked again after a silence learns what became of the first request', async () => {
    const g = await w.gym();
    const member = await g.member();
    const requestId = randomUUID();
    const pay = method(await member.card());
    vi.spyOn(h.fake, 'charge').mockRejectedValueOnce(new Error('timeout'));
    expect((await g.book(member, w.at(3, '09:00'), pay, { requestId })).statusCode).toBe(502);
    expect(await w.created(g.book(member, w.at(3, '09:00'), pay, { requestId }))).toMatchObject({ status: 'booked', payment: { kind: 'paid' } });
    expect(await invoices(member.personId)).toHaveLength(1);
  });
});

describe('money that has to go back', () => {
  /** An appointment paid with a card, and everything its refunds have come to. */
  async function paid(type: object = {}) {
    const g = await w.gym(type);
    const member = await g.member();
    const booking = await w.created(g.book(member, w.at(3, '09:00'), method(await member.card())));
    const refunds = async () =>
      (await h.db.pool.query('select r.status, r.amount from refunds r where r.org_id = $1 order by r.created_at, r.id', [g.owner.orgId])).rows as Array<{ status: string; amount: number }>;
    const cancel = () => w.my(member, 'DELETE', `/appointments/${booking.id}`);
    return { g, member, booking, refunds, cancel };
  }
  const rejected = { status: 'failed', message: 'Try again later' } as const;

  it('goes back in the end when the answer was lost and turns out to be no', async () => {
    const { member, refunds, cancel } = await paid();
    vi.spyOn(h.fake, 'refund').mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(rejected);
    await w.created(cancel());
    await h.runJob('appointments.settle');
    expect(await refunds()).toEqual([{ status: 'pending', amount: 5000 }]);
    await h.runJob('billing.retries', later(10 * 60_000));
    expect(await refunds()).toEqual([{ status: 'failed', amount: 5000 }]);
    for (let i = 0; i < 2; i++) await h.runJob('appointments.settle');
    expect(await refunds()).toEqual([{ status: 'failed', amount: 5000 }, { status: 'succeeded', amount: 5000 }]);
    expect(await invoices(member.personId)).toMatchObject([{ refunded: 5000 }]);
  });

  it('goes back in the end when the provider first accepts the refund and then reports that it failed', async () => {
    const { member, refunds, cancel } = await paid();
    vi.spyOn(h.fake, 'refund').mockResolvedValueOnce({ status: 'pending', providerRefundId: 're_slow', amount: { amount: 5000, currency: 'USD' } });
    await w.created(cancel());
    const [payment] = (await h.db.pool.query('select p.provider_payment_id as id from payments p join invoices i on i.id = p.invoice_id where i.person_id = $1', [member.personId])).rows;
    const signed = h.fake.signWebhook([{ type: 'refund.updated', providerRefundId: 're_slow', providerPaymentId: payment.id, status: 'failed', amount: { amount: 5000, currency: 'USD' } }]);
    const headers = { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) };
    expect((await h.app.inject({ method: 'POST', url: '/v1/webhooks/payments/fake', headers, payload: signed.rawBody })).statusCode).toBe(200);
    await h.runJob('appointments.settle');
    expect(await refunds()).toEqual([{ status: 'failed', amount: 5000 }, { status: 'succeeded', amount: 5000 }]);
  });

  it('goes back once, and only what staff have not refunded before, when the job runs at the same moment', async () => {
    const { g, member, refunds, cancel } = await paid();
    const [payment] = (await h.db.pool.query('select p.id from payments p join invoices i on i.id = p.invoice_id where i.person_id = $1', [member.personId])).rows;
    await w.ok(g.owner, 'POST', `/payments/${payment.id}/refund`, { requestId: randomUUID(), amount: 2000 });
    h.errors.splice(0);
    const real = h.fake.refund.bind(h.fake);
    vi.spyOn(h.fake, 'refund').mockImplementation(async (...args) => {
      await h.runJob('appointments.settle');
      return real(...args);
    });
    await w.created(cancel());
    await h.runJob('appointments.settle');
    expect(await refunds()).toEqual([{ status: 'succeeded', amount: 2000 }, { status: 'succeeded', amount: 3000 }]);
    expect(h.errors).toEqual([]);
    expect((await h.db.pool.query('select refund_due from appointment_bookings where person_id = $1', [member.personId])).rows).toEqual([{ refund_due: false }]);
  });

  it('is left to staff after three refusals', async () => {
    const { refunds, cancel } = await paid();
    vi.spyOn(h.fake, 'refund').mockResolvedValue(rejected);
    await w.created(cancel());
    for (let i = 0; i < 4; i++) await h.runJob('appointments.settle');
    expect((await refunds()).map((r) => r.status)).toEqual(['failed', 'failed', 'failed']);
  });

  it('is not forgotten when someone turns out to have come while their payment is on its way back', async () => {
    const { g, member, booking } = await paid({ noShowForfeits: false, noShowFeeAmount: 2000 });
    await w.shift(booking.appointmentId, -30);
    const outcome = (body: object) => w.call(g.owner, 'POST', `/appointment-bookings/${booking.id}/outcome`, body);
    const real = h.fake.refund.bind(h.fake);
    vi.spyOn(h.fake, 'refund')
      .mockImplementationOnce(async (...args) => {
        // This asks for the fee to go back, which is refused at first.
        expect((await outcome({ outcome: 'completed' })).statusCode).toBe(200);
        return real(...args);
      })
      .mockResolvedValueOnce(rejected);
    expect((await outcome({ outcome: 'no_show' })).statusCode).toBe(200);
    await h.runJob('appointments.settle');
    expect(await invoices(member.personId)).toMatchObject([{ amount: 5000, refunded: 5000 }, { amount: 2000, refunded: 2000 }]);
  });
});

describe('afterwards', () => {
  it('a no-show costs what the type says, unless staff let it pass, and can be put right', async () => {
    const g = await w.gym({ noShowFeeAmount: 2000 });
    const member = await g.member();
    const pack = await g.sell(member.personId, 5);
    const outcome = (id: string, body: object) => w.call(g.coach, 'POST', `/appointment-bookings/${id}/outcome`, body);
    const book = async (payment: object) => {
      const booking = await w.created(g.book(member, w.at(3, '09:00'), payment));
      expect((await outcome(booking.id, { outcome: 'no_show' })).json().error.message).toBe('This appointment has not started yet');
      await w.shift(booking.appointmentId, -30);
      return booking;
    };
    const charged = await book(plan);
    await outcome(charged.id, { outcome: 'no_show' });
    expect(await w.credits(pack)).toBe(4);
    // Nothing to charge it to, so it waits to be paid.
    expect(await invoices(member.personId)).toMatchObject([{ description: expect.stringMatching(/^Missed appointment/), status: 'open', amount: 2000 }]);
    const righted = (await outcome(charged.id, { outcome: 'completed' })).json();
    expect(righted.clients[0]).toMatchObject({ status: 'completed', checkedIn: true });
    expect(await invoices(member.personId)).toMatchObject([{ status: 'void' }]);
    expect(await w.credits(pack)).toBe(4);
    await h.db.pool.query('update appointments set status = $2 where id = $1', [charged.appointmentId, 'canceled']);

    const waived = await book(plan);
    await outcome(waived.id, { outcome: 'no_show', waive: true });
    expect(await w.credits(pack)).toBe(4);
    await outcome(waived.id, { outcome: 'completed' });
    expect(await w.credits(pack)).toBe(3);
    await h.db.pool.query('update appointments set status = $2 where id = $1', [waived.appointmentId, 'canceled']);

    const paid = await book(method(await member.card()));
    await outcome(paid.id, { outcome: 'no_show' });
    expect((await invoices(member.personId)).slice(1)).toMatchObject([{ status: 'paid', amount: 5000 }, { status: 'paid', amount: 2000, refunded: 0 }]);
    await outcome(paid.id, { outcome: 'completed' });
    expect((await invoices(member.personId)).slice(1)).toMatchObject([{ amount: 5000, refunded: 0 }, { amount: 2000, refunded: 2000 }]);
  });
});

describe('checking in', () => {
  it('works at the front desk by the rules of every check-in, and completes the appointment', async () => {
    const g = await w.gym();
    const [member, stranger] = [await g.member(), await g.member()];
    const { id } = await w.created(g.staffBook(member.personId, w.at(3, '09:00'), { payment: { type: 'later' } }));
    const checkIn = (personId: string, extra: object = {}) => w.call(g.owner, 'POST', '/checkins', { personId, appointmentId: id, ...extra });
    expect(await w.refusal(checkIn(stranger.personId))).toEqual([409, 'not_booked']);
    expect(await w.refusal(checkIn(member.personId))).toEqual([403, 'past_due']);
    const done = await checkIn(member.personId, { override: true, reason: 'Pays afterwards' });
    expect(done.json()).toMatchObject({ appointmentId: id, sessionId: null, problems: ['past_due'], overrideReason: 'Pays afterwards' });
    expect((await checkIn(member.personId)).statusCode).toBe(200);
    expect((await w.ok(g.owner, 'GET', `/appointments/${id}`)).clients[0]).toMatchObject({ status: 'completed', checkedIn: true });
    expect(await w.events(g.owner.orgId)).toEqual(['appointment.booked', 'appointment.completed']);
    expect(await w.refusal(w.call(g.owner, 'POST', `/appointments/${id}/cancel`))).toEqual([409, 'conflict']);
  });

  it('works at the kiosk and in the app from half an hour before, for the person’s own appointments only', async () => {
    const c = checkinWorld(h);
    const g = await w.gym({ priceAmount: 0 });
    await w.ok(g.owner, 'PATCH', '/checkin-settings', { appCheckin: 'anywhere' });
    const kiosk = await c.kiosk({ ...g.owner, locationId: g.locationId });
    const [member, stranger] = [await g.member(), await g.member()];
    const booking = await w.created(g.book(member, w.at(3, '09:00')));
    const app = (who: typeof member) => w.my(who, 'POST', '/checkins', { appointmentId: booking.appointmentId });
    expect(await w.refusal(app(member))).toEqual([409, 'checkin_not_open']);
    await w.shift(booking.appointmentId, 20);
    expect(await w.refusal(app(stranger))).toEqual([409, 'not_booked']);

    await h.db.pool.query("update people set phone = '555 010 7788' where id = $1", [member.personId]);
    const visit = (await kiosk.lookup('Mia Member', '7788')).json();
    expect(visit.options).toMatchObject([{ appointmentId: booking.appointmentId, sessionId: null, name: 'Personal training', booked: true, checkedIn: false }]);
    const res = await kiosk.call('POST', '/checkins', { visitId: visit.visitId, sessionId: null, appointmentId: booking.appointmentId });
    expect(res.json()).toMatchObject({ className: 'Personal training', alreadyCheckedIn: false });
    expect((await app(member)).statusCode).toBe(200);
    expect(await w.created(w.my(member, 'GET', '/appointments'))).toMatchObject([{ checkedIn: true, status: 'completed', canCancel: false }]);
  });
});

it('sends reminders the day before, once per time, and settles nothing twice', async () => {
  const g = await w.gym({ priceAmount: 0 });
  const member = await g.member();
  const booking = await w.created(g.book(member, w.at(3, '09:00')));
  const reminded = async () => (await w.mail(g.owner.orgId, member.email)).filter((s) => s.startsWith('Reminder')).length;
  await h.runJob('appointments.reminders');
  expect(await reminded()).toBe(0);
  const dayBefore = new Date(new Date(w.at(3, '09:00')).getTime() - 20 * 3_600_000);
  for (let i = 0; i < 2; i++) await h.runJob('appointments.reminders', dayBefore);
  expect(await reminded()).toBe(1);
  await w.created(w.my(member, 'DELETE', `/appointments/${booking.id}`));
  await h.runJob('appointments.reminders', later(0));
  expect(await reminded()).toBe(1);
});

it('looks again only at reminders still to come: for a new time, a template switched on since and a phone signed in since', async () => {
  const g = await w.gym({ priceAmount: 0 });
  const { orgId } = g.owner;
  const member = await g.member();
  await h.db.pool.query("update people set phone = '+12125550191' where id = $1", [member.personId]);
  const booking = await w.created(g.book(member, w.at(3, '09:00')));
  const before = (startsAt: string, hours: number) => new Date(Date.parse(startsAt) - hours * 3_600_000);
  const run = (now: Date) => transactionsAt(h, orgId, () => h.runJob('appointments.reminders', now));
  const queued = async () =>
    (await h.db.pool.query("select template_key from messages where org_id = $1 and template_key like 'appointment.reminder%' order by created_at, template_key", [orgId])).rows.map((r) => r.template_key.slice('appointment.'.length));

  const first = before(w.at(3, '09:00'), 20);
  // Two workers at once, and then every quarter of an hour.
  await Promise.all([run(first), run(first)]);
  expect(await queued()).toEqual(['reminder']);
  expect(await run(first)).toBe(0);

  await w.ok(g.owner, 'PATCH', '/message-templates/appointment.reminder_sms', { enabled: true });
  expect(await run(first)).toBe(1);
  expect(await queued()).toEqual(['reminder', 'reminder_sms']);
  expect((await h.app.inject({ method: 'PUT', url: '/v1/me/device', headers: member.headers, payload: { service: 'fake-push', token: `FakePush[phone-${orgId}]`, platform: 'ios' } })).statusCode).toBe(200);
  expect(await run(first)).toBe(1);
  expect(await queued()).toEqual(['reminder', 'reminder_sms', 'reminder_push']);
  expect(await run(first)).toBe(0);

  await w.created(w.my(member, 'POST', `/appointments/${booking.id}/reschedule`, { coachUserId: g.coach.userId, locationId: g.locationId, startsAt: w.at(4, '10:00') }));
  expect(await run(first)).toBe(0);
  expect(await run(before(w.at(4, '10:00'), 20))).toBe(1);
  expect((await queued()).slice(3).sort()).toEqual(['reminder', 'reminder_push', 'reminder_sms']);

  // With all of them off nobody is looked at, and switched on again they have been written already.
  const set = (enabled: boolean) => Promise.all(['reminder', 'reminder_sms', 'reminder_push'].map((k) => w.ok(g.owner, 'PATCH', `/message-templates/appointment.${k}`, { enabled })));
  const other = await g.member();
  await w.created(g.book(other, w.at(4, '12:00')));
  await set(false);
  expect(await run(before(w.at(4, '10:00'), 20))).toBe(0);
  await set(true);
  expect(await run(before(w.at(4, '10:00'), 20))).toBe(1);
  expect(await queued()).toHaveLength(8);
});
