import { describe, expect, it } from 'vitest';
import { createWorld, KEY_A, ORG_A, signedWebhook, stripeEvent } from './testing/setup.js';

/** A stored method that is charged `amount`, and what went over the wire. */
async function charged(amount: { amount: number; currency: string }) {
  const { fake, provider } = createWorld();
  fake.addTerminalLocation(KEY_A);
  const customer = await provider.createCustomer(ORG_A, { personId: 'p' });
  const providerMethodId = fake.attachMethod(KEY_A, customer.providerCustomerId);
  const charge = await provider.charge(ORG_A, { idempotencyKey: 'c', customer, providerMethodId, amount, offSession: true });
  const form = fake.requests.at(-1)!.form;
  return { fake, provider, charge, form, id: (charge as { providerPaymentId: string }).providerPaymentId };
}

describe('Stripe’s units', () => {
  it.each([
    ['HUF', 1_500_000, '1500000'],
    ['JPY', 5000, '5000'],
    ['USD', 4900, '4900'],
    ['ISK', 5000, '500000'],
    ['UGX', 90_000, '9000000'],
  ])('charges %s in the unit Stripe counts in, and reads it back', async (currency, amount, sent) => {
    const { provider, charge, form, id } = await charged({ amount, currency });
    expect(form).toMatchObject({ amount: sent, currency: currency.toLowerCase() });
    expect(charge).toMatchObject({ status: 'succeeded', amount: { amount, currency } });
    expect(await provider.chargeState(ORG_A, id)).toMatchObject({ amount: { amount, currency } });
  });

  it('refunds, checks out and takes a card on a reader in that unit too', async () => {
    const isk = (amount: number) => ({ amount, currency: 'ISK' });
    const { fake, provider, id } = await charged(isk(5000));
    const refund = await provider.refund(ORG_A, { idempotencyKey: 'r', providerPaymentId: id, amount: isk(2000) });
    expect(fake.requests.at(-1)!.form.amount).toBe('200000');
    expect(refund).toMatchObject({ status: 'succeeded', amount: isk(2000) });
    expect(await provider.refundState(ORG_A, (refund as { providerRefundId: string }).providerRefundId)).toMatchObject({ amount: isk(2000) });

    await provider.createCheckout(ORG_A, { idempotencyKey: 'o', amount: isk(700), saveMethod: false, successUrl: 'https://gym.example/ok', cancelUrl: 'https://gym.example/no' });
    expect(fake.requests.at(-1)!.form).toMatchObject({ 'line_items[0][price_data][unit_amount]': '70000', 'line_items[0][price_data][currency]': 'isk' });

    const reader = await provider.registerReader(ORG_A, { registrationCode: 'simulated-wpe', label: 'Desk' });
    const { providerPaymentId } = await provider.beginInPersonPayment(ORG_A, { idempotencyKey: 'p', kind: 'reader', amount: isk(900), saveMethod: false });
    expect(fake.requests.at(-1)!.form.amount).toBe('90000');
    const ref = { providerPaymentId, providerReaderId: reader.providerReaderId };
    await provider.presentOnReader(ORG_A, ref);
    fake.atReader(KEY_A, providerPaymentId, 'approve');
    expect(await provider.readerPaymentState(ORG_A, ref)).toMatchObject({ status: 'succeeded', amount: isk(900) });
  });

  it('reads the amounts in events the same way', async () => {
    const { provider } = createWorld();
    const read = async (type: string, object: Record<string, unknown>) => (await provider.parseWebhook(signedWebhook(stripeEvent(type, { currency: 'isk', payment_intent: 'pi_1', ...object }))))[0];
    const amount = { amount: 5000, currency: 'ISK' };
    expect(await read('payment_intent.succeeded', { id: 'pi_1', amount: 500_000, amount_received: 500_000, metadata: {} })).toMatchObject({ amount });
    expect(await read('refund.updated', { id: 're_1', status: 'succeeded', amount: 500_000 })).toMatchObject({ amount });
    expect(await read('charge.dispute.created', { id: 'dp_1', amount: 500_000 })).toMatchObject({ amount });
  });

  it('goes on charging a currency that gyms could connect before there was a list', async () => {
    const { provider, charge, form, id } = await charged({ amount: 5000, currency: 'SAR' });
    expect((await provider.capabilities(ORG_A)).currencies).not.toContain('SAR');
    expect(form).toMatchObject({ amount: '5000', currency: 'sar' });
    expect(charge).toMatchObject({ status: 'succeeded', amount: { amount: 5000, currency: 'SAR' } });
    expect(await provider.refund(ORG_A, { idempotencyKey: 'r', providerPaymentId: id })).toMatchObject({ status: 'succeeded' });
  });

  it.each(['IDR', 'KWD'])('charges nothing in %s, whose unit at Stripe is not confirmed', async (currency) => {
    const { fake, provider } = createWorld();
    const customer = await provider.createCustomer(ORG_A, { personId: 'p' });
    const providerMethodId = fake.attachMethod(KEY_A, customer.providerCustomerId);
    const input = { idempotencyKey: 'c', customer, providerMethodId, amount: { amount: 5000, currency }, offSession: true };
    for (const metadata of [undefined, { paymentId: 'p1' }]) {
      expect(await provider.charge(ORG_A, { ...input, ...(metadata ? { metadata } : {}) })).toMatchObject({ status: 'failed', reason: 'amount_refused' });
    }
    expect(fake.requestsTo('POST', '/v1/payment_intents')).toHaveLength(0);
  });

  it('asks Stripe about a charge from before such a currency was refused, and records what it took', async () => {
    const { fake, provider } = createWorld();
    const customer = await provider.createCustomer(ORG_A, { personId: 'p' });
    const providerMethodId = fake.attachMethod(KEY_A, customer.providerCustomerId);
    const body = new URLSearchParams({ amount: '5000', currency: 'kwd', customer: customer.providerCustomerId, payment_method: providerMethodId, confirm: 'true', 'automatic_payment_methods[enabled]': 'true', 'automatic_payment_methods[allow_redirects]': 'never', 'metadata[paymentId]': 'p1' });
    const made = await fake.fetch('https://api.stripe.com/v1/payment_intents', { method: 'POST', headers: { authorization: `Bearer ${KEY_A}`, 'content-type': 'application/x-www-form-urlencoded' }, body: String(body) });
    expect(made.status).toBe(200);
    const { id } = (await made.json()) as { id: string };
    const amount = { amount: 5000, currency: 'KWD' };
    const again = { idempotencyKey: 'c', firstSentAt: new Date(), customer, providerMethodId, amount, offSession: true, metadata: { paymentId: 'p1' } };
    expect(await provider.charge(ORG_A, again)).toEqual({ status: 'succeeded', providerPaymentId: id, amount });
    // Without an answer from Stripe there is none to give.
    fake.respondNext(500, { error: { type: 'api_error', message: 'boom' } });
    fake.respondNext(500, { error: { type: 'api_error', message: 'boom' } });
    fake.respondNext(500, { error: { type: 'api_error', message: 'boom' } });
    await expect(provider.charge(ORG_A, again)).rejects.toThrow();
  });
});
