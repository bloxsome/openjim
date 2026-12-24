import { describe, expect, it } from 'vitest';
import { WebhookVerificationError, type PaymentEvent } from '@openjim/provider-kit';
import { createWorld, signedWebhook, stripeEvent, WEBHOOK_SECRET_A, WEBHOOK_SECRET_B } from './testing/setup.js';

const intent = (overrides: Record<string, unknown> = {}) => ({
  id: 'pi_123',
  object: 'payment_intent',
  amount: 4900,
  amount_received: 4900,
  currency: 'usd',
  metadata: { invoiceId: 'inv_42' },
  last_payment_error: null,
  status: 'succeeded',
  ...overrides,
});

const card = (overrides: Record<string, unknown> = {}) => ({
  id: 'pm_123',
  object: 'payment_method',
  type: 'card',
  customer: 'cus_1',
  card: { brand: 'mastercard', display_brand: 'mastercard', last4: '4444', exp_month: 9, exp_year: 2032 },
  ...overrides,
});

async function translate(type: string, object: Record<string, unknown>): Promise<PaymentEvent[]> {
  const { provider } = createWorld();
  return provider.parseWebhook(signedWebhook(stripeEvent(type, object)));
}

describe('parseWebhook: verification', () => {
  const event = stripeEvent('payment_intent.succeeded', intent());

  it('accepts a payload signed with the organization’s secret, making no API call', async () => {
    const { provider, fake, lookups } = createWorld();
    const events = await provider.parseWebhook(signedWebhook(event));
    expect(events).toHaveLength(1);
    expect(lookups).toEqual(['org-a']);
    expect(fake.requests).toHaveLength(0);
  });

  it('finds the header whatever its case', async () => {
    const { provider } = createWorld();
    await expect(provider.parseWebhook(signedWebhook(event, { headerName: 'Stripe-Signature' }))).resolves.toHaveLength(1);
  });

  it('uses the secret of the organization that was called, not another’s', async () => {
    const { provider } = createWorld();
    await expect(provider.parseWebhook(signedWebhook(event, { secret: WEBHOOK_SECRET_B, orgId: 'org-b' }))).resolves.toHaveLength(1);
    await expect(provider.parseWebhook(signedWebhook(event, { secret: WEBHOOK_SECRET_B, orgId: 'org-a' }))).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook(signedWebhook(event, { secret: WEBHOOK_SECRET_A, orgId: 'org-b' }))).rejects.toBeInstanceOf(WebhookVerificationError);
  });

  it('rejects a wrong secret', async () => {
    const { provider } = createWorld();
    await expect(provider.parseWebhook(signedWebhook(event, { secret: 'whsec_wrong' }))).rejects.toBeInstanceOf(WebhookVerificationError);
  });

  it('rejects a body changed after signing, even by whitespace', async () => {
    const { provider } = createWorld();
    const request = signedWebhook(event);
    const text = request.rawBody.toString('utf8');
    await expect(provider.parseWebhook({ ...request, rawBody: Buffer.from(text.replace('4900', '1')) })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook({ ...request, rawBody: Buffer.from(`${text} `) })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook({ ...request, rawBody: Buffer.from(JSON.stringify(JSON.parse(text), null, 2)) })).rejects.toBeInstanceOf(WebhookVerificationError);
  });

  it('verifies the exact bytes, including non-ASCII ones', async () => {
    const { provider } = createWorld();
    const body = JSON.stringify(stripeEvent('payment_intent.succeeded', intent({ metadata: { member: 'Zoë Müller 💪' } })));
    const events = await provider.parseWebhook(signedWebhook(body));
    expect(events[0]).toMatchObject({ metadata: { member: 'Zoë Müller 💪' } });
  });

  it('rejects a missing, empty, repeated or malformed signature header', async () => {
    const { provider } = createWorld();
    const request = signedWebhook(event);
    const header = request.headers['stripe-signature'] as string;
    await expect(provider.parseWebhook({ ...request, headers: {} })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook({ ...request, headers: { 'stripe-signature': '' } })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook({ ...request, headers: { 'stripe-signature': undefined } })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook({ ...request, headers: { 'stripe-signature': [header, header] } })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook({ ...request, headers: { 'stripe-signature': 'not-a-signature' } })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook({ ...request, headers: { 'x-other-signature': header } })).rejects.toBeInstanceOf(WebhookVerificationError);
  });

  it('rejects a correctly signed payload whose timestamp is older than the SDK’s tolerance', async () => {
    const { provider } = createWorld();
    const now = Math.floor(Date.now() / 1000);
    await expect(provider.parseWebhook(signedWebhook(event, { timestamp: now - 600 }))).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook(signedWebhook(event, { timestamp: now - 60 }))).resolves.toHaveLength(1);
  });

  it('rejects a request with no organization, without looking anything up', async () => {
    const { provider, lookups } = createWorld();
    await expect(provider.parseWebhook(signedWebhook(event, { orgId: null }))).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook(signedWebhook(event, { orgId: '' }))).rejects.toBeInstanceOf(WebhookVerificationError);
    expect(lookups).toEqual([]);
  });

  it('rejects when the organization has no credentials or no signing secret', async () => {
    const { provider, credentials } = createWorld();
    await expect(provider.parseWebhook(signedWebhook(event, { orgId: 'org-none' }))).rejects.toBeInstanceOf(WebhookVerificationError);
    credentials.set('org-half', { secretKey: 'sk_test_x', webhookSecret: '' });
    await expect(provider.parseWebhook(signedWebhook(event, { orgId: 'org-half', secret: '' }))).rejects.toBeInstanceOf(WebhookVerificationError);
  });

  it('rejects a signed body that is not JSON', async () => {
    const { provider } = createWorld();
    await expect(provider.parseWebhook(signedWebhook('not json'))).rejects.toBeInstanceOf(WebhookVerificationError);
  });

  it('never puts the secret or the signature in the error', async () => {
    const { provider } = createWorld();
    const request = signedWebhook(event, { secret: 'whsec_wrong' });
    const error = (await provider.parseWebhook(request).catch((e: Error) => e)) as Error;
    expect(error.message).not.toContain('whsec');
    expect(error.message).not.toContain(String(request.headers['stripe-signature']).slice(-20));
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(WEBHOOK_SECRET_A);
  });
});

describe('parseWebhook: translation', () => {
  it('payment_intent.succeeded → payment.succeeded, with the amount received and metadata', async () => {
    expect(await translate('payment_intent.succeeded', intent({ currency: 'eur' }))).toEqual([
      { type: 'payment.succeeded', providerPaymentId: 'pi_123', amount: { amount: 4900, currency: 'EUR' }, metadata: { invoiceId: 'inv_42' } },
    ]);
  });

  it('payment_intent.payment_failed → payment.failed, with the same reason mapping as charge', async () => {
    const failed = (last_payment_error: unknown) => translate('payment_intent.payment_failed', intent({ status: 'requires_payment_method', amount_received: 0, last_payment_error }));
    expect(await failed({ type: 'card_error', code: 'card_declined', decline_code: 'insufficient_funds' })).toEqual([
      { type: 'payment.failed', providerPaymentId: 'pi_123', reason: 'insufficient_funds', retryable: true, metadata: { invoiceId: 'inv_42' } },
    ]);
    expect(await failed({ type: 'card_error', code: 'expired_card' })).toMatchObject([{ reason: 'expired_method', retryable: false }]);
    expect(await failed({ type: 'card_error', code: 'authentication_required' })).toMatchObject([{ reason: 'authentication_required', retryable: false }]);
    expect(await failed({ type: 'card_error', code: 'card_declined', decline_code: 'stolen_card' })).toMatchObject([{ reason: 'card_declined', retryable: false }]);
    expect(await failed({ type: 'card_error', code: 'card_declined', decline_code: 'generic_decline' })).toMatchObject([{ reason: 'card_declined', retryable: true }]);
    expect(await failed({ type: 'invalid_request_error', code: 'debit_not_authorized' })).toMatchObject([{ reason: 'invalid_method', retryable: false }]);
    expect(await failed(null)).toMatchObject([{ reason: 'unknown', retryable: false }]);
  });

  it.each(['refund.created', 'refund.updated', 'refund.failed'])('%s → refund.updated once the refund has an outcome', async (type) => {
    const refund = { id: 're_1', object: 'refund', amount: 1500, currency: 'usd', payment_intent: 'pi_123', status: 'succeeded' };
    expect(await translate(type, refund)).toEqual([
      { type: 'refund.updated', providerRefundId: 're_1', providerPaymentId: 'pi_123', status: 'succeeded', amount: { amount: 1500, currency: 'USD' } },
    ]);
    expect(await translate(type, { ...refund, status: 'failed', failure_reason: 'expired_or_canceled_card' })).toMatchObject([{ type: 'refund.updated', status: 'failed' }]);
    expect(await translate(type, { ...refund, status: 'canceled' })).toMatchObject([{ type: 'refund.updated', status: 'failed' }]);
  });

  it('refund events without an outcome, or for a charge with no PaymentIntent, are ignored', async () => {
    const refund = { id: 're_1', object: 'refund', amount: 1500, currency: 'usd', payment_intent: 'pi_123', status: 'pending' };
    expect(await translate('refund.updated', refund)).toEqual([]);
    expect(await translate('refund.updated', { ...refund, status: 'requires_action' })).toEqual([]);
    expect(await translate('refund.updated', { ...refund, status: 'succeeded', payment_intent: null })).toEqual([]);
  });

  it('accepts an expanded PaymentIntent on a refund', async () => {
    const refund = { id: 're_1', object: 'refund', amount: 1500, currency: 'usd', payment_intent: intent(), status: 'succeeded' };
    expect(await translate('refund.updated', refund)).toMatchObject([{ providerPaymentId: 'pi_123' }]);
  });

  const dispute = (overrides: Record<string, unknown> = {}) => ({
    id: 'dp_1',
    object: 'dispute',
    amount: 4900,
    currency: 'gbp',
    charge: 'ch_1',
    payment_intent: 'pi_123',
    status: 'needs_response',
    evidence_details: { due_by: 1767225600, has_evidence: false, past_due: false, submission_count: 0 },
    ...overrides,
  });

  it('charge.dispute.created → dispute.opened with the response deadline', async () => {
    expect(await translate('charge.dispute.created', dispute())).toEqual([
      { type: 'dispute.opened', providerDisputeId: 'dp_1', providerPaymentId: 'pi_123', amount: { amount: 4900, currency: 'GBP' }, respondBy: '2026-01-01T00:00:00.000Z' },
    ]);
  });

  it('leaves out the deadline when Stripe gives none', async () => {
    const [none] = await translate('charge.dispute.created', dispute({ evidence_details: { due_by: null } }));
    expect(none).not.toHaveProperty('respondBy');
    const [zero] = await translate('charge.dispute.created', dispute({ evidence_details: { due_by: 0 } }));
    expect(zero).not.toHaveProperty('respondBy');
  });

  it('ignores a dispute on a charge with no PaymentIntent', async () => {
    expect(await translate('charge.dispute.created', dispute({ payment_intent: null }))).toEqual([]);
  });

  it('charge.dispute.closed → dispute.closed for won and lost only', async () => {
    expect(await translate('charge.dispute.closed', dispute({ status: 'won' }))).toEqual([{ type: 'dispute.closed', providerDisputeId: 'dp_1', outcome: 'won' }]);
    expect(await translate('charge.dispute.closed', dispute({ status: 'lost' }))).toEqual([{ type: 'dispute.closed', providerDisputeId: 'dp_1', outcome: 'lost' }]);
    expect(await translate('charge.dispute.closed', dispute({ status: 'warning_closed' }))).toEqual([]);
    expect(await translate('charge.dispute.closed', dispute({ status: 'prevented' }))).toEqual([]);
  });

  it.each(['payment_method.updated', 'payment_method.automatically_updated'])('%s → method.updated', async (type) => {
    expect(await translate(type, card())).toEqual([
      {
        type: 'method.updated',
        providerMethodId: 'pm_123',
        method: { providerMethodId: 'pm_123', kind: 'card', brand: 'Mastercard', last4: '4444', expMonth: 9, expYear: 2032 },
      },
    ]);
  });

  it('maps an updated bank debit, and ignores an update to a type OpenJim does not handle', async () => {
    expect(await translate('payment_method.updated', { id: 'pm_9', object: 'payment_method', type: 'sepa_debit', customer: 'cus_1', sepa_debit: { last4: '3000' } })).toEqual([
      { type: 'method.updated', providerMethodId: 'pm_9', method: { providerMethodId: 'pm_9', kind: 'bank_debit', brand: 'SEPA Direct Debit', last4: '3000' } },
    ]);
    expect(await translate('payment_method.updated', { id: 'pm_8', object: 'payment_method', type: 'link', customer: 'cus_1', link: {} })).toEqual([]);
  });

  it('payment_method.detached → method.removed', async () => {
    expect(await translate('payment_method.detached', card({ customer: null }))).toEqual([{ type: 'method.removed', providerMethodId: 'pm_123' }]);
  });

  it.each([
    ['payment_intent.created', intent({ status: 'requires_payment_method' })],
    ['payment_intent.processing', intent({ status: 'processing' })],
    ['payment_intent.requires_action', intent({ status: 'requires_action' })],
    ['payment_intent.canceled', intent({ status: 'canceled' })],
    ['payment_method.attached', card()],
    ['charge.succeeded', { id: 'ch_1', object: 'charge' }],
    ['charge.refunded', { id: 'ch_1', object: 'charge' }],
    ['charge.refund.updated', { id: 're_1', object: 'refund', amount: 1, currency: 'usd', payment_intent: 'pi_123', status: 'succeeded' }],
    ['charge.dispute.updated', { id: 'dp_1', object: 'dispute', status: 'under_review' }],
    ['checkout.session.completed', { id: 'cs_1', object: 'checkout.session' }],
    ['customer.created', { id: 'cus_1', object: 'customer' }],
    ['invoice.paid', { id: 'in_1', object: 'invoice' }],
    ['customer.subscription.updated', { id: 'sub_1', object: 'subscription' }],
    ['some.future.event', { id: 'x_1', object: 'x' }],
  ])('ignores %s', async (type, object) => {
    expect(await translate(type, object)).toEqual([]);
  });
});
