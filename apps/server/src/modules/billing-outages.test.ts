import { randomUUID } from 'node:crypto';
import { FAKE_METHODS, type PaymentEvent, type RefundResult } from '@openjim/provider-kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addMemberWithAccount, registerOwner, harnessForFile, type Actor } from '../test/harness.js';
import { losingTheAnswerOf } from '../test/outages.js';

/** What billing does when the provider, the network or the timing is not on its side. */

const h = harnessForFile();
beforeEach(() => void h.errors.splice(0));

type Json = Record<string, any>;
const MINUTE = 60_000;
const DAY = 86_400_000;
const later = (ms: number) => new Date(Date.now() + ms);
const rows = async (sql: string, params: unknown[] = []): Promise<Json[]> => (await h.db.pool.query(sql, params)).rows;
const call = (actor: Actor, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object) =>
  h.app.inject({ method, url: `/v1${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });

async function gymWithMember() {
  const owner = await registerOwner(h);
  expect((await call(owner, 'PUT', `/orgs/${owner.orgId}/payment-provider`, { provider: 'fake' })).statusCode).toBe(200);
  const mia = await addMemberWithAccount(h, owner.orgId);
  return { owner, mia, org: `/orgs/${owner.orgId}`, my: `/my/orgs/${owner.orgId}` };
}

async function saveMethod(member: Actor, providerMethodId: string): Promise<Json> {
  const my = `/my/orgs/${member.orgId}/payment-methods`;
  const setup = await call(member, 'POST', `${my}/setup`, {});
  h.fake.attachMethod({ providerCustomerId: setup.json().data.customerId }, providerMethodId);
  const saved = await call(member, 'POST', my, { providerMethodId });
  expect(saved.statusCode).toBe(201);
  return saved.json();
}

/** A membership bought with a working card. */
async function membership() {
  const gym = await gymWithMember();
  const plan = (await call(gym.owner, 'POST', `${gym.org}/plans`, { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month' })).json();
  const card = await saveMethod(gym.mia, FAKE_METHODS.ok);
  const sold = await call(gym.mia, 'POST', `${gym.my}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: card.id } });
  expect(sold.statusCode).toBe(201);
  const subscriptionId = sold.json().subscription.id as string;
  const [payment] = await rows('select p.* from payments p join invoices i on i.id = p.invoice_id where i.subscription_id = $1', [subscriptionId]);
  return { ...gym, plan, card, subscriptionId, payment: payment! };
}
const invoicesOf = (subscriptionId: string) => rows('select * from invoices where subscription_id = $1 order by period_start', [subscriptionId]);
const statusOf = async (subscriptionId: string) => (await rows('select status from subscriptions where id = $1', [subscriptionId]))[0]!.status;
const eventsOf = (orgId: string, type: string) => rows('select payload from outbox_events where org_id = $1 and type = $2', [orgId, type]);

/** End a membership and void what it owes although a payment is on its way, as could happen before that was refused. */
async function callOff(subscriptionId: string) {
  await rows("update invoices set status = 'void', next_attempt_at = null where subscription_id = $1 and status = 'open'", [subscriptionId]);
  await rows("update subscriptions set status = 'canceled', ended_at = now() where id = $1", [subscriptionId]);
}

const deliver = (events: PaymentEvent[]) => {
  const signed = h.fake.signWebhook(events);
  return h.app.inject({
    method: 'POST',
    url: '/v1/webhooks/payments/fake',
    headers: { 'content-type': 'application/json', ...(signed.headers as Record<string, string>) },
    payload: signed.rawBody,
  });
};

describe('a bank debit or a refund whose webhook never came', () => {
  const ask = (days: number) => h.runJob('billing.pending', later(days * DAY));
  /** A membership that began on a bank debit which is still on its way. */
  const onDebit = async () => {
    const gym = await gymWithMember();
    const plan = (await call(gym.owner, 'POST', `${gym.org}/plans`, { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month' })).json();
    const bank = await saveMethod(gym.mia, FAKE_METHODS.pending);
    const sold = await call(gym.mia, 'POST', `${gym.my}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: bank.id } });
    const { id: subscriptionId } = sold.json().subscription;
    const state = async () =>
      (await rows('select i.status as invoice, p.status as payment, p.provider_payment_id as id, s.status as membership from payments p join invoices i on i.id = p.invoice_id join subscriptions s on s.id = i.subscription_id where s.id = $1', [subscriptionId]))[0]!;
    return { ...gym, state, providerPaymentId: (await state()).id as string };
  };

  it('is settled by asking the provider, once it has been a day', async () => {
    const m = await onDebit();
    h.fake.settlePayment(m.providerPaymentId, 'succeeded');
    await ask(0.9);
    expect(await m.state()).toMatchObject({ invoice: 'open', payment: 'pending' });
    // Two workers at once, and the webhook after all.
    await Promise.all([ask(1.1), ask(1.1)]);
    await deliver([{ type: 'payment.succeeded', providerPaymentId: m.providerPaymentId, amount: { amount: 15000, currency: 'USD' }, metadata: {} }]);
    expect(await m.state()).toMatchObject({ invoice: 'paid', payment: 'succeeded', membership: 'active' });
    expect(await eventsOf(m.owner.orgId, 'invoice.paid')).toHaveLength(1);
    expect(h.errors).toEqual([]);
  });

  it('ends the membership that began on it when it bounced, and leaves one that is still on its way', async () => {
    const [bounced, waiting] = [await onDebit(), await onDebit()];
    h.fake.settlePayment(bounced.providerPaymentId, 'failed');
    await ask(2);
    expect(await bounced.state()).toMatchObject({ invoice: 'void', payment: 'failed', membership: 'canceled' });
    expect(await waiting.state()).toMatchObject({ invoice: 'open', payment: 'pending', membership: 'active' });
  });

  it('stays as it is while the provider does not answer, and does not keep the others waiting', async () => {
    const [first, second] = [await onDebit(), await onDebit()];
    for (const m of [first, second]) h.fake.settlePayment(m.providerPaymentId, 'succeeded');
    const real = h.fake.chargeState.bind(h.fake);
    h.fake.chargeState = async (account, id) => {
      if (id === first.providerPaymentId) throw new Error('connection reset');
      return real(account, id);
    };
    await ask(2).finally(() => void (h.fake.chargeState = real));
    expect([(await first.state()).payment, (await second.state()).payment]).toEqual(['pending', 'succeeded']);
    expect(h.errors).toMatchObject([{ obj: { job: 'billing.pending' } }]);
    await ask(2);
    expect((await first.state()).payment).toBe('succeeded');
  });

  it('gives back what a refund had reserved when the refund failed', async () => {
    const m = await membership();
    h.fake.refundsPend = true;
    const refund = async (amount: number) => {
      expect((await call(m.owner, 'POST', `${m.org}/payments/${m.payment.id}/refund`, { requestId: randomUUID(), amount })).statusCode).toBe(200);
      return (await rows('select provider_refund_id as id from refunds where payment_id = $1 and amount = $2', [m.payment.id, amount]))[0]!.id as string;
    };
    const [good, bad] = [await refund(1000), await refund(2000)];
    h.fake.refundsPend = false;
    h.fake.settleRefund(good, 'succeeded');
    h.fake.settleRefund(bad, 'failed');
    await ask(2);
    expect(await rows('select amount, status from refunds where payment_id = $1 order by amount', [m.payment.id])).toEqual([{ amount: 1000, status: 'succeeded' }, { amount: 2000, status: 'failed' }]);
    expect(await rows('select refunded_amount from payments where id = $1', [m.payment.id])).toEqual([{ refunded_amount: 1000 }]);
  });
});

describe('a refund whose answer was lost', () => {
  const lostRefund = async (reached: boolean) => {
    const m = await membership();
    const url = `${m.org}/payments/${m.payment.id}/refund`;
    const requestId = randomUUID();
    const res = await losingTheAnswerOf(h.fake, 'refund', () => call(m.owner, 'POST', url, { requestId, amount: 5000, reason: 'Moved away' }), reached);
    expect(res.statusCode).toBe(502);
    const refund = async () => (await rows('select status, amount, provider_refund_id, id from refunds where payment_id = $1', [m.payment.id]))[0]!;
    const refunded = async () => (await rows('select refunded_amount from payments where id = $1', [m.payment.id]))[0]!.refunded_amount;
    return { ...m, url, requestId, refund, refunded };
  };

  it('keeps its amount reserved, then is finished by the job without paying back twice', async () => {
    const { owner, url, refund, refunded } = await lostRefund(true);
    expect(await refund()).toMatchObject({ status: 'pending', provider_refund_id: null });
    expect((await call(owner, 'POST', url, { requestId: randomUUID(), amount: 10001 })).statusCode).toBe(400);
    expect(await eventsOf(owner.orgId, 'payment.refunded')).toEqual([]);

    await h.runJob('billing.retries', later(MINUTE)); // Too soon to call it interrupted.
    expect(await refund()).toMatchObject({ status: 'pending' });
    await h.runJob('billing.retries', later(10 * MINUTE));
    await h.runJob('billing.retries', later(20 * MINUTE));
    expect(await refund()).toMatchObject({ status: 'succeeded', amount: 5000 });
    expect(await refunded()).toBe(5000);
    expect(await eventsOf(owner.orgId, 'payment.refunded')).toHaveLength(1);
    // The provider agrees that 5,000 of 15,000 went back.
    expect((await call(owner, 'POST', url, { requestId: randomUUID(), amount: 10000 })).statusCode).toBe(200);
  });

  it('is settled by a webhook that arrives first', async () => {
    const { owner, payment, refund, refunded } = await lostRefund(false);
    const event = { type: 'refund.updated', providerRefundId: `re_${payment.id}`, providerPaymentId: payment.provider_payment_id, status: 'succeeded', amount: { amount: 5000, currency: 'USD' } } as const;
    await deliver([event, event]);
    expect(await refund()).toMatchObject({ status: 'succeeded', provider_refund_id: event.providerRefundId });
    expect(await refunded()).toBe(5000);
    expect(await rows('select 1 from refunds where payment_id = $1', [payment.id])).toHaveLength(1);
    expect(await eventsOf(owner.orgId, 'payment.refunded')).toHaveLength(1);
  });

  it('gives the amount back when the provider refuses it', async () => {
    const { owner, payment, url, refund, refunded } = await lostRefund(false);
    await rows("update payments set provider_payment_id = 'pay_gone_' || id where id = $1", [payment.id]);
    await h.runJob('billing.retries', later(10 * MINUTE));
    expect(await refund()).toMatchObject({ status: 'failed' });
    expect(await refunded()).toBe(0);
    const again = await call(owner, 'POST', url, { requestId: randomUUID(), amount: 5000 });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.message).toBe('The payment provider rejected the refund: Unknown payment');
    expect(await refunded()).toBe(0);
    expect(await eventsOf(owner.orgId, 'payment.refunded')).toEqual([]);
  });

  it('is tried again next time when the provider is still away', async () => {
    const { refund } = await lostRefund(false);
    await losingTheAnswerOf(h.fake, 'refund', () => h.runJob('billing.retries', later(10 * MINUTE)), false);
    expect(await refund()).toMatchObject({ status: 'pending' });
    expect(h.errors).toContainEqual({ obj: expect.objectContaining({ refundId: (await refund()).id }), msg: 'could not reconcile with the payment provider' });
    await h.runJob('billing.retries', later(20 * MINUTE));
    expect(await refund()).toMatchObject({ status: 'succeeded' });
  });
});

describe('a refund the provider reports on before it has answered', () => {
  /** Ask for a refund, and have the provider do something before its answer to that arrives. */
  async function refundDuring(amount: number, meanwhile: (m: Awaited<ReturnType<typeof membership>>) => Promise<void>, answer: RefundResult) {
    const m = await membership();
    const asked = vi.spyOn(h.fake, 'refund').mockImplementationOnce(async () => {
      await meanwhile(m);
      return answer;
    });
    const res = await call(m.owner, 'POST', `${m.org}/payments/${m.payment.id}/refund`, { requestId: randomUUID(), amount });
    asked.mockRestore();
    const refunds = () => rows('select status, amount from refunds where payment_id = $1 order by created_at', [m.payment.id]);
    const refunded = async () => (await rows('select refunded_amount from payments where id = $1', [m.payment.id]))[0]!.refunded_amount;
    return { ...m, res, refunds, refunded };
  }
  const event = (payment: Json, providerRefundId: string, status: 'succeeded' | 'failed', amount: number) =>
    ({ type: 'refund.updated', providerRefundId, providerPaymentId: payment.provider_payment_id, status, amount: { amount, currency: 'USD' } }) as const;

  it('as failed does not stay pending: the report is asked for again and then believed', async () => {
    const id = `re_${randomUUID()}`;
    let early = 0;
    const m = await refundDuring(
      5000,
      async ({ payment }) => void (early = (await deliver([event(payment, id, 'failed', 5000)])).statusCode),
      { status: 'pending', providerRefundId: id, amount: { amount: 5000, currency: 'USD' } },
    );
    expect(m.res.statusCode).toBe(200);
    expect(early).toBe(503);
    for (let i = 0; i < 2; i++) expect((await deliver([event(m.payment, id, 'failed', 5000)])).statusCode).toBe(200);
    expect(await m.refunds()).toEqual([{ status: 'failed', amount: 5000 }]);
    expect(await m.refunded()).toBe(0);
  });

  it('does not hide one made in its dashboard meanwhile, for another amount', async () => {
    const id = `re_${randomUUID()}`;
    const m = await refundDuring(
      15000,
      async ({ payment }) => expect((await deliver([event(payment, id, 'succeeded', 6000)])).statusCode).toBe(503),
      { status: 'failed', message: 'More than is left' },
    );
    expect(m.res.statusCode).toBe(409);
    expect((await deliver([event(m.payment, id, 'succeeded', 6000)])).statusCode).toBe(200);
    expect(await m.refunds()).toEqual([{ status: 'failed', amount: 15000 }, { status: 'succeeded', amount: 6000 }]);
    expect(await m.refunded()).toBe(6000);
  });
});

describe('refunding twice with one request', () => {
  it('is refused for a second payment, also at the same time', async () => {
    const m = await membership();
    const again = await call(m.mia, 'POST', `${m.my}/subscriptions`, { requestId: randomUUID(), planId: m.plan.id, payment: { type: 'method', paymentMethodId: m.card.id } });
    const [other] = await rows('select id from payments where invoice_id = $1', [again.json().invoice.id]);
    const requestId = randomUUID();
    const sent = await Promise.all([m.payment.id, other!.id].map((id) => call(m.owner, 'POST', `${m.org}/payments/${id}/refund`, { requestId })));
    expect(sent.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it('pays back once, one after the other or at the same time', async () => {
    const m = await membership();
    const url = `${m.org}/payments/${m.payment.id}/refund`;
    const requestId = randomUUID();
    const send = (changes: object = {}) => call(m.owner, 'POST', url, { requestId, amount: 5000, ...changes });
    const answers = [...(await Promise.all([send(), send(), send()])), await send()];
    expect(answers.map((a) => [a.statusCode, a.json().refundedAmount])).toEqual(Array(4).fill([200, 5000]));
    expect(await eventsOf(m.owner.orgId, 'payment.refunded')).toHaveLength(1);
    for (const change of [{ amount: 6000 }, { reason: 'Moved away' }]) expect((await send(change)).json().error.code).toBe('already_sent');
    expect((await send({ requestId: randomUUID() })).json()).toMatchObject({ refundedAmount: 10000 });
    expect((await call(m.owner, 'POST', url, { amount: 100 })).statusCode).toBe(400);
  });

  it('finishes the first one when its answer was lost, and repeats a rejection', async () => {
    const m = await membership();
    const url = `${m.org}/payments/${m.payment.id}/refund`;
    const body = { requestId: randomUUID(), amount: 5000 };
    expect((await losingTheAnswerOf(h.fake, 'refund', () => call(m.owner, 'POST', url, body))).statusCode).toBe(502);
    expect((await call(m.owner, 'POST', url, body)).json()).toMatchObject({ refundedAmount: 5000 });
    // The provider agrees that 10,000 is left.
    expect((await call(m.owner, 'POST', url, { requestId: randomUUID() })).json()).toMatchObject({ refundedAmount: 15000 });

    const other = await membership();
    await rows("update payments set provider_payment_id = 'pay_gone_' || id where id = $1", [other.payment.id]);
    const again = { requestId: randomUUID() };
    for (let i = 0; i < 2; i++) expect((await call(other.owner, 'POST', `${other.org}/payments/${other.payment.id}/refund`, again)).statusCode).toBe(409);
    expect(await rows('select status from refunds where payment_id = $1', [other.payment.id])).toEqual([{ status: 'failed' }]);
  });
});

describe('ending a membership while a payment is on its way', () => {
  const settling = async () => {
    const gym = await gymWithMember();
    const plan = (await call(gym.owner, 'POST', `${gym.org}/plans`, { name: 'Unlimited', kind: 'recurring', priceAmount: 15000, intervalUnit: 'month' })).json();
    const debit = await saveMethod(gym.mia, FAKE_METHODS.pending);
    const sold = await call(gym.mia, 'POST', `${gym.my}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: debit.id } });
    const { subscription, invoice } = sold.json();
    const [payment] = await rows('select * from payments where invoice_id = $1', [invoice.id]);
    const settles: PaymentEvent = { type: 'payment.succeeded', providerPaymentId: payment!.provider_payment_id, amount: { amount: 15000, currency: 'USD' }, metadata: {} };
    const cancel = (atPeriodEnd: boolean) => call(gym.owner, 'POST', `${gym.org}/subscriptions/${subscription.id}/cancel`, { atPeriodEnd });
    return { ...gym, subscriptionId: subscription.id as string, invoiceId: invoice.id as string, payment: payment!, settles, cancel };
  };

  it('has to wait until it is known how that went', async () => {
    const { cancel, settles, invoiceId, subscriptionId } = await settling();
    const refused = await cancel(false);
    expect([refused.statusCode, refused.json().error.message]).toEqual([409, 'A payment for this is still being processed. Try again once it has gone through or failed']);
    expect((await cancel(true)).statusCode).toBe(200);
    await deliver([settles]);
    expect(await rows('select status from invoices where id = $1', [invoiceId])).toEqual([{ status: 'paid' }]);
    expect((await cancel(false)).statusCode).toBe(200);
    expect(await statusOf(subscriptionId)).toBe('canceled');
  });

  it('shows staff the money that arrived for nothing until it is given back', async () => {
    const { owner, org, settles, subscriptionId, invoiceId, payment, mia } = await settling();
    await callOff(subscriptionId);
    await deliver([settles, settles]);
    expect((await eventsOf(owner.orgId, 'payment.unexpected')).map((e) => e.payload)).toEqual([
      { paymentId: payment.id, invoiceId, personId: mia.personId, amount: 15000, currency: 'USD' },
    ]);
    const listed = async () => (await call(owner, 'GET', `${org}/invoices?unexpectedMoney=true`)).json() as Json[];
    expect(await listed()).toMatchObject([{ id: invoiceId, status: 'void', unexpectedAmount: 15000 }]);
    // Money for an invoice that was written off is just as unexpected.
    await rows("update invoices set status = 'uncollectible' where id = $1", [invoiceId]);
    expect(await listed()).toMatchObject([{ id: invoiceId, status: 'uncollectible', unexpectedAmount: 15000 }]);
    await rows("update invoices set status = 'void' where id = $1", [invoiceId]);
    // Nothing in this test's provider has settled the debit, so the refund is recorded as if it had been made there.
    const refunded = (amount: number, id: string): PaymentEvent => ({
      type: 'refund.updated', providerRefundId: `re_${id}_${payment.id}`, providerPaymentId: payment.provider_payment_id, status: 'succeeded', amount: { amount, currency: 'USD' },
    });
    await deliver([refunded(5000, 'a')]);
    expect(await listed()).toMatchObject([{ unexpectedAmount: 10000 }]);
    await deliver([refunded(10000, 'b')]);
    expect(await listed()).toEqual([]);
    expect((await call(owner, 'GET', `${org}/invoices/${invoiceId}`)).json()).toMatchObject({ unexpectedAmount: 0 });
  });
});

describe('a charge whose answer was lost', () => {
  /** A renewal on a card that works, or does not, where only the provider knows how it went. */
  const lostRenewal = async ({ card = FAKE_METHODS.ok as string, reached = true } = {}) => {
    const m = await membership();
    const url = `${m.my}/subscriptions/${m.subscriptionId}/payment-method`;
    if (card !== FAKE_METHODS.ok) await call(m.mia, 'PUT', url, { paymentMethodId: (await saveMethod(m.mia, card)).id });
    await losingTheAnswerOf(h.fake, 'charge', () => h.runJob('billing.renewals', later(32 * DAY)), reached);
    const [, renewal] = await invoicesOf(m.subscriptionId);
    const attempts = () => rows('select status, provider_method_id, off_session, failure_reason, refunded_amount, id from payments where invoice_id = $1 order by created_at', [renewal!.id]);
    expect(await attempts()).toMatchObject([{ status: 'pending' }]);
    const invoice = async () => (await rows('select status from invoices where id = $1', [renewal!.id]))[0]!.status;
    return { ...m, url, renewalId: renewal!.id as string, attempts, invoice };
  };
  /** What the provider is asked to charge from here on. */
  const watchCharges = () => {
    const seen: Array<{ idempotencyKey: string; providerMethodId: string; offSession: boolean }> = [];
    const real = h.fake.charge.bind(h.fake);
    h.fake.charge = async (account, input) => {
      seen.push({ idempotencyKey: input.idempotencyKey, providerMethodId: input.providerMethodId, offSession: input.offSession });
      return real(account, input);
    };
    return { seen, stop: () => void (h.fake.charge = real) };
  };

  it('is asked about with the card it was made with, whatever card the membership has by then', async () => {
    const { mia, owner, org, url, renewalId, attempts, invoice } = await lostRenewal();
    const other = await saveMethod(mia, FAKE_METHODS.pending);
    expect((await call(mia, 'PUT', url, { paymentMethodId: other.id })).statusCode).toBe(200);
    const charges = watchCharges();
    try {
      expect((await call(owner, 'POST', `${org}/invoices/${renewalId}/retry`)).json()).toMatchObject({ status: 'paid' });
    } finally {
      charges.stop();
    }
    expect(charges.seen).toEqual([{ idempotencyKey: `inv_${renewalId}_a1`, providerMethodId: FAKE_METHODS.ok, offSession: true }]);
    expect(await attempts()).toMatchObject([{ status: 'succeeded', provider_method_id: FAKE_METHODS.ok }]);
    expect(await invoice()).toBe('paid');
  });

  it('is followed by a charge of the new card once the old one is known to have been declined', async () => {
    const { mia, owner, org, url, renewalId, attempts } = await lostRenewal({ card: FAKE_METHODS.decline });
    const good = (await call(mia, 'GET', `/my/orgs/${mia.orgId}/payment-methods`)).json().find((m: Json) => m.last4 === '4242');
    expect((await call(mia, 'PUT', url, { paymentMethodId: good.id })).statusCode).toBe(200);
    expect((await call(owner, 'POST', `${org}/invoices/${renewalId}/retry`)).json()).toMatchObject({ status: 'paid' });
    expect(await attempts()).toMatchObject([
      { status: 'failed', provider_method_id: FAKE_METHODS.decline, failure_reason: 'card_declined' },
      { status: 'succeeded', provider_method_id: FAKE_METHODS.ok },
    ]);
  });

  it('is found out after the membership was canceled and the card removed, and can be paid back', async () => {
    const { mia, owner, org, my, card, subscriptionId, renewalId, attempts, invoice } = await lostRenewal();
    await callOff(subscriptionId);
    expect((await call(mia, 'DELETE', `${my}/payment-methods/${card.id}`)).statusCode).toBe(204);
    await h.runJob('billing.retries', later(10 * MINUTE));
    const [charge] = await attempts();
    expect(charge).toMatchObject({ status: 'succeeded' });
    expect(await invoice()).toBe('void');
    expect(h.errors).toContainEqual({ obj: expect.objectContaining({ paymentId: charge!.id }), msg: 'could not reconcile with the payment provider' });
    expect(String((h.errors[0]!.obj as { err: Error }).err)).toMatch('called off');
    expect((await call(owner, 'POST', `${org}/payments/${charge!.id}/refund`, { requestId: randomUUID() })).json()).toMatchObject({ refundedAmount: 15000 });
    expect((await call(owner, 'GET', `${org}/invoices/${renewalId}`)).json()).toMatchObject({ status: 'void', payments: [{ refundedAmount: 15000 }] });
    // Known now, so there is nothing left to report.
    h.errors.splice(0);
    await h.runJob('billing.retries', later(20 * MINUTE));
    expect(h.errors).toEqual([]);
  });

  it('never reached the provider, and the card is gone: it failed, and takes nothing', async () => {
    const { mia, my, card, subscriptionId, attempts, invoice } = await lostRenewal({ reached: false });
    await callOff(subscriptionId);
    await call(mia, 'DELETE', `${my}/payment-methods/${card.id}`);
    await h.runJob('billing.retries', later(10 * MINUTE));
    expect(await attempts()).toMatchObject([{ status: 'failed', failure_reason: 'invalid_method' }]);
    expect(await invoice()).toBe('void');
  });

  it('is reported every time while nobody can tell what was sent', async () => {
    const { attempts } = await lostRenewal();
    const [charge] = await attempts();
    await rows('update payments set provider_method_id = null, provider_customer_id = null where id = $1', [charge!.id]);
    for (const minutes of [10, 20]) await h.runJob('billing.retries', later(minutes * MINUTE));
    const reports = h.errors.filter((e) => (e.obj as { paymentId?: string }).paymentId === charge!.id);
    expect(reports).toHaveLength(2);
    expect(String((reports[0]!.obj as { err: Error }).err)).toMatch('look it up at the payment provider');
    await rows("update payments set status = 'failed' where id = $1", [charge!.id]);
  });
});

describe('buying a plan twice with one request', () => {
  const shop = async (method: string) => {
    const gym = await gymWithMember();
    const plan = (await call(gym.owner, 'POST', `${gym.org}/plans`, { name: 'Ten classes', kind: 'pack', priceAmount: 12000, classCredits: 10 })).json();
    const card = await saveMethod(gym.mia, method);
    const body = { requestId: randomUUID(), planId: plan.id, payment: { type: 'method', paymentMethodId: card.id } };
    const buy = (changes: object = {}) => call(gym.mia, 'POST', `${gym.my}/subscriptions`, { ...body, ...changes });
    const sold = () => rows('select s.status, count(p.*)::int as payments from subscriptions s join invoices i on i.subscription_id = s.id left join payments p on p.invoice_id = i.id where s.org_id = $1 group by s.id', [gym.owner.orgId]);
    return { ...gym, plan, body, buy, sold };
  };

  it('sells one, one after the other or at the same time', async () => {
    const { buy, sold } = await shop(FAKE_METHODS.ok);
    const answers = await Promise.all([buy(), buy(), buy()]);
    answers.push(await buy());
    expect(answers.map((a) => a.statusCode)).toEqual([201, 201, 201, 201]);
    expect(new Set(answers.map((a) => a.json().subscription.id)).size).toBe(1);
    expect(await sold()).toEqual([{ status: 'active', payments: 1 }]);
    expect((await buy({ requestId: randomUUID() })).statusCode).toBe(201);
    expect(await sold()).toHaveLength(2);
  });

  it('learns how the first one went when its answer was lost', async () => {
    const { buy, sold } = await shop(FAKE_METHODS.ok);
    expect((await losingTheAnswerOf(h.fake, 'charge', () => buy())).statusCode).toBe(502);
    expect(await sold()).toEqual([{ status: 'past_due', payments: 1 }]);
    expect((await buy()).json()).toMatchObject({ subscription: { status: 'active' }, invoice: { status: 'paid' } });
    expect(await sold()).toEqual([{ status: 'active', payments: 1 }]);
  });

  it('sells one when Buy is pressed again after a lost answer, also once the job has found out', async () => {
    const { buy, sold, owner } = await shop(FAKE_METHODS.ok);
    const once = async () => {
      expect(await sold()).toEqual([{ status: 'active', payments: 1 }]);
      expect(await rows("select sum(amount)::int as taken from payments where org_id = $1 and status = 'succeeded'", [owner.orgId])).toEqual([{ taken: 12000 }]);
    };
    expect((await losingTheAnswerOf(h.fake, 'charge', () => buy())).statusCode).toBe(502);
    expect((await buy()).statusCode).toBe(201);
    await h.runJob('billing.retries', later(60 * MINUTE));
    await once();
    expect((await buy()).statusCode).toBe(201);
    await once();
  });

  it('repeats a refusal, and sells with a new request', async () => {
    const { buy, sold } = await shop(FAKE_METHODS.insufficientFunds);
    for (const answer of [await buy(), await buy()]) {
      expect(answer.statusCode).toBe(402);
      expect(answer.json().error.message).toBe('The payment was declined: insufficient funds');
    }
    expect(await sold()).toEqual([{ status: 'canceled', payments: 1 }]);
  });

  it('works for a sale by staff, and refuses the id for another person or plan', async () => {
    const { owner, org, mia, plan, body, sold } = await shop(FAKE_METHODS.ok);
    const sell = (personId: string, changes: object = {}) =>
      call(owner, 'POST', `${org}/people/${personId}/subscriptions`, { ...body, payment: { type: 'manual' }, ...changes });
    expect([(await sell(mia.personId)).statusCode, (await sell(mia.personId)).statusCode]).toEqual([201, 201]);
    expect(await sold()).toEqual([{ status: 'active', payments: 1 }]);
    const other = await addMemberWithAccount(h, owner.orgId);
    expect((await sell(other.personId)).statusCode).toBe(409);
    const another = (await call(owner, 'POST', `${org}/plans`, { name: 'Other', kind: plan.kind, priceAmount: 100, classCredits: 1 })).json();
    expect((await sell(mia.personId, { planId: another.id })).statusCode).toBe(409);
    expect((await call(mia, 'GET', `/my/orgs/${owner.orgId}/subscriptions`)).json()).toHaveLength(1);
  });
});

describe('jobs', () => {
  it('one gym’s failure does not keep the others from being billed', async () => {
    const [broken, fine] = [await membership(), await membership()];
    const due = later(32 * DAY);
    const withOrg = h.db.withOrg;
    h.db.withOrg = (orgId, fn) => (orgId === broken.owner.orgId ? Promise.reject(new Error('deadlock detected')) : withOrg(orgId, fn));
    try {
      await h.runJob('billing.renewals', due);
    } finally {
      h.db.withOrg = withOrg;
    }
    expect(await invoicesOf(fine.subscriptionId)).toMatchObject([{ status: 'paid' }, { status: 'paid' }]);
    expect(await invoicesOf(broken.subscriptionId)).toHaveLength(1);
    expect(h.errors).toContainEqual({ obj: expect.objectContaining({ job: 'billing.renewals', id: broken.subscriptionId }), msg: 'billing job item failed' });
    await h.runJob('billing.renewals', due);
    expect(await invoicesOf(broken.subscriptionId)).toMatchObject([{ status: 'paid' }, { status: 'paid' }]);
  });

  it('renews a free membership without charging anyone', async () => {
    const { owner, mia, org, my } = await gymWithMember();
    const plan = (await call(owner, 'POST', `${org}/plans`, { name: 'Volunteer', kind: 'recurring', priceAmount: 0, intervalUnit: 'month' })).json();
    const { subscription } = (await call(owner, 'POST', `${org}/people/${mia.personId}/subscriptions`, { requestId: randomUUID(), planId: plan.id, payment: { type: 'manual' } })).json();
    await h.runJob('billing.renewals', later(32 * DAY));
    expect(await invoicesOf(subscription.id)).toMatchObject([{ status: 'paid', amount: 0 }, { status: 'paid', amount: 0 }]);
    expect(await rows('select 1 from payments where org_id = $1', [owner.orgId])).toEqual([]);
    expect(await eventsOf(owner.orgId, 'subscription.renewed')).toHaveLength(1);
    expect((await call(mia, 'GET', `${my}/subscriptions`)).json()).toMatchObject([{ status: 'active' }]);
  });
});

describe('members and their payment methods', () => {
  it('a member moves an overdue membership to a card that works, but not someone else’s membership', async () => {
    const m = await membership();
    const bad = await saveMethod(m.mia, FAKE_METHODS.decline);
    const url = `${m.my}/subscriptions/${m.subscriptionId}/payment-method`;
    expect((await call(m.mia, 'PUT', url, { paymentMethodId: bad.id })).json()).toMatchObject({ status: 'active', paymentMethodId: bad.id });
    await h.runJob('billing.renewals', later(32 * DAY));
    expect(await statusOf(m.subscriptionId)).toBe('past_due');

    const stranger = await addMemberWithAccount(h, m.owner.orgId);
    const theirs = await saveMethod(stranger, FAKE_METHODS.ok);
    expect((await call(stranger, 'PUT', url, { paymentMethodId: theirs.id })).statusCode).toBe(404);

    // Another bad card: the change is kept, the membership stays overdue.
    const expired = await saveMethod(m.mia, FAKE_METHODS.expired);
    expect((await call(m.mia, 'PUT', url, { paymentMethodId: expired.id })).json()).toMatchObject({ status: 'past_due', paymentMethodId: expired.id });
    expect((await call(m.mia, 'PUT', url, { paymentMethodId: m.card.id })).json()).toMatchObject({ status: 'active' });

    await call(m.owner, 'POST', `${m.org}/subscriptions/${m.subscriptionId}/cancel`, { atPeriodEnd: false });
    expect((await call(m.mia, 'PUT', url, { paymentMethodId: m.card.id })).statusCode).toBe(409);
  });

  it('a member can try five cards a day on an overdue membership, also when they are sent at once; staff any number', async () => {
    const m = await membership();
    const url = `${m.my}/subscriptions/${m.subscriptionId}/payment-method`;
    const [bad, expired] = [await saveMethod(m.mia, FAKE_METHODS.decline), await saveMethod(m.mia, FAKE_METHODS.expired)];
    const change = (card: Json) => call(m.mia, 'PUT', url, { paymentMethodId: card.id });
    // Nothing is charged while nothing is owed, so nothing is counted.
    for (let i = 0; i < 6; i++) expect((await change(bad)).statusCode).toBe(200);
    await h.runJob('billing.renewals', later(32 * DAY));
    const [, renewal] = await invoicesOf(m.subscriptionId);
    const tried = async () => (await rows('select count(*)::int as n from payments where invoice_id = $1', [renewal!.id]))[0]!.n;

    for (let i = 0; i < 3; i++) expect((await change(bad)).json()).toMatchObject({ status: 'past_due' });
    await Promise.all(Array.from({ length: 6 }, () => change(bad)));
    // The renewal itself and five cards.
    expect(await tried()).toBe(6);
    const refused = await change(expired);
    expect([refused.statusCode, refused.json().error.message]).toEqual([429, 'That was a lot of payment methods for one day. Try again tomorrow or ask the gym']);
    expect(await rows('select payment_method_id as id from subscriptions where id = $1', [m.subscriptionId])).toEqual([{ id: bad.id }]);

    expect((await call(m.owner, 'PUT', `${m.org}/subscriptions/${m.subscriptionId}/payment-method`, { paymentMethodId: expired.id })).statusCode).toBe(200);
    expect(await tried()).toBe(7);
    await rows("update payments set created_at = created_at - interval '1 day' where invoice_id = $1", [renewal!.id]);
    expect((await change(m.card)).json()).toMatchObject({ status: 'active' });
  });

  it('are told what this gym accepts', async () => {
    const { owner, mia, org, my } = await gymWithMember();
    expect((await call(mia, 'GET', `${my}/payment-options`)).json()).toEqual({ provider: 'fake', hostedSetup: false, webFormUrl: null, methods: ['card', 'bank_debit'] });
    expect((await call(mia, 'POST', `${my}/payment-methods/sync`)).json()).toEqual([]);
    await call(owner, 'PUT', `${org}/payment-provider`, { provider: null });
    expect((await call(mia, 'GET', `${my}/payment-options`)).json()).toEqual({ provider: null, hostedSetup: false, webFormUrl: null, methods: [] });
    expect((await call(owner, 'GET', `${org}/payment-provider`)).json()).toEqual({ provider: null, connected: false, webhookUrl: null });
    expect((await call(mia, 'POST', `${my}/payment-methods/sync`)).statusCode).toBe(409);
  });

  it('removing the default method makes the next one the default', async () => {
    const { mia, my } = await gymWithMember();
    const first = await saveMethod(mia, FAKE_METHODS.ok);
    const second = await saveMethod(mia, FAKE_METHODS.pending);
    expect([first.isDefault, second.isDefault]).toEqual([true, false]);
    expect((await call(mia, 'POST', `${my}/payment-methods`, { providerMethodId: FAKE_METHODS.ok })).statusCode).toBe(409);
    expect((await call(mia, 'DELETE', `${my}/payment-methods/${first.id}`)).statusCode).toBe(204);
    expect((await call(mia, 'GET', `${my}/payment-methods`)).json()).toMatchObject([{ id: second.id, isDefault: true }]);
  });

  it('stay as they are while the provider does not answer, and can be removed after that', async () => {
    const { owner, mia, org, my } = await gymWithMember();
    const begun = await losingTheAnswerOf(h.fake, 'beginMethodSetup', () => call(mia, 'POST', `${my}/payment-methods/setup`, {}));
    expect([begun.statusCode, begun.json().error.message]).toEqual([502, expect.stringContaining('nothing was saved')]);
    const card = await saveMethod(mia, FAKE_METHODS.ok);
    const kept = async () => (await call(mia, 'GET', `${my}/payment-methods`)).json().length;
    const remove = () => call(mia, 'DELETE', `${my}/payment-methods/${card.id}`);
    for (const reached of [false, true]) {
      const refused = await losingTheAnswerOf(h.fake, 'detachMethod', remove, reached);
      expect([refused.statusCode, refused.json().error.message]).toEqual([502, expect.stringContaining('nothing was removed')]);
      expect(await kept()).toBe(1);
    }
    expect((await Promise.all([remove(), remove()])).map((r) => r.statusCode)).toContain(204);
    expect(await kept()).toBe(0);

    // A gym that has gone to another provider is not held up by the one it left.
    const old = await saveMethod(mia, FAKE_METHODS.pending);
    await call(owner, 'PUT', `${org}/payment-provider`, { provider: null });
    expect((await losingTheAnswerOf(h.fake, 'detachMethod', () => call(mia, 'DELETE', `${my}/payment-methods/${old.id}`), false)).statusCode).toBe(204);
  });
});

describe('a provider that takes long to answer one gym', () => {
  it('does not hold up the renewals of others, and is asked one thing after the other', async () => {
    const [slow, other] = [await membership(), await membership()];
    // A second membership at the slow gym.
    const sam = await addMemberWithAccount(h, slow.owner.orgId);
    const card = await saveMethod(sam, FAKE_METHODS.ok);
    const bought = await call(sam, 'POST', `${slow.my}/subscriptions`, { requestId: randomUUID(), planId: slow.plan.id, payment: { type: 'method', paymentMethodId: card.id } });
    const second = bought.json().subscription.id as string;
    const open = async (id: string) => (await invoicesOf(id)).slice(1).map((i) => i.status);

    const charge = h.fake.charge.bind(h.fake);
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    let asked = 0;
    const spy = vi.spyOn(h.fake, 'charge').mockImplementation(async (account, input) => {
      if (account.orgId === slow.owner.orgId) {
        asked++;
        await answered;
      }
      return charge(account, input);
    });
    try {
      const run = h.runJob('billing.renewals', later(32 * DAY));
      await expect.poll(() => open(other.subscriptionId)).toEqual(['paid']);
      await expect.poll(() => asked).toBe(1);
      answer();
      await run;
    } finally {
      spy.mockRestore();
    }
    expect([await open(slow.subscriptionId), await open(second)]).toEqual([['paid'], ['paid']]);
    expect(asked).toBe(2);
    expect(h.errors).toEqual([]);
  });
});
