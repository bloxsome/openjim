import { createHmac } from 'node:crypto';
import { WebhookVerificationError } from '@openjim/provider-kit';
import { describe, expect, it } from 'vitest';
import { createWorld, CREDENTIALS_A, signedWebhook, squareEvent, WEBHOOK_URL } from './testing/setup.js';

const world = createWorld();
const parse = (request: Parameters<typeof world.provider.parseWebhook>[0]) => world.provider.parseWebhook(request);
const eventsOf = (type: string, object: Record<string, unknown>) => parse(signedWebhook(squareEvent(type, object)));

const usd = (amount: number) => ({ amount, currency: 'USD' });
const paid = { id: 'PAY_1', status: 'COMPLETED', amount_money: usd(5000), total_money: usd(5000), reference_id: 'our-payment-id' };

describe('signature', () => {
  it('is the HMAC-SHA256 of address and body, and is checked without calling Square', async () => {
    const body = JSON.stringify(squareEvent('payment.updated', { ...paid, note: 'Größe ✓' }));
    const signature = createHmac('sha256', CREDENTIALS_A.webhookSignatureKey).update(`${WEBHOOK_URL}${body}`, 'utf8').digest('base64');
    const request = { orgId: 'org-a', url: WEBHOOK_URL, headers: { 'X-Square-HmacSha256-Signature': signature }, rawBody: Buffer.from(body) };
    expect(await parse(request)).toHaveLength(1);
    expect(world.fake.requests).toHaveLength(0);
  });

  it('is refused for another address, another key, a changed body, or a signature that is missing, repeated or cut short', async () => {
    const good = signedWebhook(squareEvent('payment.updated', paid));
    const signature = good.headers['x-square-hmacsha256-signature'] as string;
    const header = (value: string | string[] | undefined) => ({ ...good, headers: { 'x-square-hmacsha256-signature': value } });
    for (const bad of [
      { ...good, url: `${WEBHOOK_URL}/` },
      { ...good, url: undefined },
      signedWebhook(squareEvent('payment.updated', paid), { key: 'signature-key-b' }),
      { ...good, rawBody: Buffer.concat([good.rawBody, Buffer.from(' ')]) },
      { ...good, headers: {} },
      header(''),
      header([signature, signature]),
      header(signature.slice(0, -4)),
    ]) {
      await expect(parse(bad)).rejects.toBeInstanceOf(WebhookVerificationError);
    }
  });

  it('is checked with the key of the gym that was called; an address without a gym, or a gym without Square, is refused', async () => {
    const event = squareEvent('payment.updated', paid);
    expect(await parse(signedWebhook(event, { orgId: 'org-b', key: 'signature-key-b' }))).toHaveLength(1);
    for (const bad of [signedWebhook(event, { orgId: 'org-b' }), { ...signedWebhook(event), orgId: undefined }, signedWebhook(event, { orgId: 'org-none' })]) {
      await expect(parse(bad)).rejects.toBeInstanceOf(WebhookVerificationError);
    }
  });

  it('does not excuse a body that is no event', async () => {
    await expect(parse(signedWebhook('not json'))).rejects.toBeInstanceOf(WebhookVerificationError);
    expect(await parse(signedWebhook('null'))).toEqual([]);
    expect(await parse(signedWebhook('{}'))).toEqual([]);
  });
});

describe('payments', () => {
  it('reports a completed payment with the amount asked for and our reference', async () => {
    const expected = { type: 'payment.succeeded', providerPaymentId: 'PAY_1', amount: usd(5000), metadata: { paymentId: 'our-payment-id' } };
    expect(await eventsOf('payment.updated', paid)).toEqual([expected]);
    expect(await eventsOf('payment.created', paid)).toEqual([expected]);
  });

  it('reports a failed payment with the reason a charge would give', async () => {
    const errors = [{ category: 'PAYMENT_METHOD_ERROR', code: 'INSUFFICIENT_FUNDS' }];
    const failed = { type: 'payment.failed', providerPaymentId: 'PAY_1', metadata: { paymentId: 'our-payment-id' } };
    expect(await eventsOf('payment.updated', { ...paid, status: 'FAILED', card_details: { errors } })).toEqual([
      { ...failed, reason: 'insufficient_funds', retryable: true },
    ]);
    expect(await eventsOf('payment.updated', { ...paid, status: 'CANCELED' })).toEqual([{ ...failed, reason: 'unknown', retryable: false }]);
  });

  it('says nothing about a payment still on its way, so a late event cannot undo a final one', async () => {
    expect(await eventsOf('payment.created', { ...paid, status: 'APPROVED' })).toEqual([]);
    expect(await eventsOf('payment.updated', { ...paid, status: 'PENDING' })).toEqual([]);
  });
});

it.each([
  ['COMPLETED', 'succeeded'],
  ['REJECTED', 'failed'],
  ['FAILED', 'failed'],
  ['PENDING', undefined],
])('a refund that is %s is reported as %s', async (status, expected) => {
  const refund = { id: 'REF_1', status, payment_id: 'PAY_1', amount_money: usd(1200) };
  const event = { type: 'refund.updated', providerRefundId: 'REF_1', providerPaymentId: 'PAY_1', status: expected, amount: usd(1200) };
  expect(await eventsOf('refund.updated', refund)).toEqual(expected ? [event] : []);
  expect(await eventsOf('refund.created', { ...refund, payment_id: null })).toEqual([]);
});

it('reports a dispute when it opens and when it is decided', async () => {
  const dispute = { id: 'DIS_1', state: 'EVIDENCE_REQUIRED', amount_money: usd(5000), due_at: '2027-01-10T00:00:00Z', disputed_payment: { payment_id: 'PAY_1' } };
  const opened = { type: 'dispute.opened', providerDisputeId: 'DIS_1', providerPaymentId: 'PAY_1', amount: usd(5000) };
  expect(await eventsOf('dispute.created', dispute)).toEqual([{ ...opened, respondBy: '2027-01-10T00:00:00Z' }]);
  expect(await eventsOf('dispute.created', { ...dispute, due_at: null })).toEqual([opened]);
  expect(await eventsOf('dispute.created', { ...dispute, disputed_payment: undefined })).toEqual([]);
  expect(await eventsOf('dispute.state.updated', dispute)).toEqual([]);
  for (const [state, outcome] of [['WON', 'won'], ['LOST', 'lost'], ['ACCEPTED', 'lost']]) {
    expect(await eventsOf('dispute.state.updated', { ...dispute, state })).toEqual([{ type: 'dispute.closed', providerDisputeId: 'DIS_1', outcome }]);
  }
});

it('reports a stored card that was renewed or disabled, and ignores events it has no use for', async () => {
  const card = { id: 'ccof:1', card_brand: 'VISA', last_4: '1111', exp_month: 1, exp_year: 2036, enabled: true };
  const method = { providerMethodId: 'ccof:1', kind: 'card', brand: 'Visa', last4: '1111', expMonth: 1, expYear: 2036 };
  expect(await eventsOf('card.automatically_updated', card)).toEqual([{ type: 'method.updated', providerMethodId: 'ccof:1', method }]);
  expect(await eventsOf('card.updated', { ...card, enabled: false })).toEqual([]);
  expect(await eventsOf('card.disabled', { ...card, enabled: false })).toEqual([{ type: 'method.removed', providerMethodId: 'ccof:1' }]);
  expect(await eventsOf('customer.created', { id: 'CUST_1' })).toEqual([]);
});
