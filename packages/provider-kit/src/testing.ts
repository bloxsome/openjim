import { describe, expect, it } from 'vitest';
import {
  UnsupportedCapabilityError,
  WebhookVerificationError,
  type PaymentProvider,
  type ProviderAccountRef,
  type ProviderCustomerRef,
  type RawWebhookRequest,
} from './payments.js';

/**
 * What an adapter's test file supplies so the shared contract can run against
 * it, normally backed by the provider's sandbox.
 */
export interface PaymentProviderHarness {
  provider: PaymentProvider;
  account: ProviderAccountRef;
  /** A currency the sandbox account can charge. */
  currency: string;
  /** Attach a method that will succeed, and one that will be declined, to the customer. */
  attachSucceedingMethod(customer: ProviderCustomerRef): Promise<string>;
  attachDecliningMethod(customer: ProviderCustomerRef): Promise<string>;
  /**
   * Needed when capabilities().inPerson includes `reader`: a registration code the sandbox accepts, and a card held to
   * the reader that shows this payment.
   */
  readers?: { registrationCode: string; presentCard(providerPaymentId: string, approved: boolean): Promise<void> };
  /** Tokens as the provider's form hands them to the client: one that can be stored, and one whose card is refused. Needed with completeMethodSetup. */
  setupTokens?: { good: string; refused: string };
  /** A webhook request with a valid signature, and the same with a broken one. */
  validWebhook(): Promise<RawWebhookRequest>;
  tamperedWebhook(): Promise<RawWebhookRequest>;
}

/**
 * Contract every payment adapter must pass. Call from the adapter's test file:
 *
 *   describePaymentProviderContract('stripe', async () => harness)
 */
export function describePaymentProviderContract(name: string, makeHarness: () => Promise<PaymentProviderHarness>): void {
  describe(`payment provider contract: ${name}`, () => {
    const key = () => `test-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    async function setup() {
      const h = await makeHarness();
      const customer = await h.provider.createCustomer(h.account, { personId: 'person-1', email: 'member@example.com' });
      return { h, customer };
    }

    it('reports capabilities consistent with its optional methods', async () => {
      const { h } = await setup();
      const caps = await h.provider.capabilities(h.account);
      expect(caps.methods.length).toBeGreaterThan(0);
      expect(caps.currencies).toContain(h.currency);
      for (const c of caps.currencies) expect(c).toMatch(/^[A-Z]{3}$/);
      if (caps.inPerson.length > 0) expect(h.provider.beginInPersonPayment).toBeTypeOf('function');
      if (caps.inPerson.includes('reader')) {
        for (const method of ['listReaders', 'registerReader', 'presentOnReader', 'readerPaymentState', 'cancelReaderPayment'] as const) {
          expect(h.provider[method], method).toBeTypeOf('function');
        }
        expect(h.readers).toBeDefined();
      }
      if (caps.disputes) expect(h.provider.submitDisputeEvidence).toBeTypeOf('function');
      if (caps.payoutReporting) expect(h.provider.listPayouts).toBeTypeOf('function');
    });

    it('lists and detaches stored methods', async () => {
      const { h, customer } = await setup();
      const methodId = await h.attachSucceedingMethod(customer);
      expect((await h.provider.listMethods(h.account, customer)).map((m) => m.providerMethodId)).toContain(methodId);
      await h.provider.detachMethod(h.account, methodId);
      expect((await h.provider.listMethods(h.account, customer)).map((m) => m.providerMethodId)).not.toContain(methodId);
    });

    it('turns a token from its form into one stored method, however often it is sent', async () => {
      const { h, customer } = await setup();
      if (!h.provider.completeMethodSetup) return;
      const saved = await h.provider.completeMethodSetup(h.account, customer, h.setupTokens!.good);
      expect(saved.status).toBe('saved');
      expect(await h.provider.completeMethodSetup(h.account, customer, h.setupTokens!.good)).toEqual(saved);
      expect(await h.provider.listMethods(h.account, customer)).toEqual(saved.status === 'saved' ? [saved.method] : []);
      expect((await h.provider.completeMethodSetup(h.account, customer, h.setupTokens!.refused)).status).toBe('failed');
      expect(await h.provider.listMethods(h.account, customer)).toHaveLength(1);
    });

    it('charges a stored method off-session', async () => {
      const { h, customer } = await setup();
      const providerMethodId = await h.attachSucceedingMethod(customer);
      const amount = { amount: 12500, currency: h.currency };
      const result = await h.provider.charge(h.account, { idempotencyKey: key(), customer, providerMethodId, amount, offSession: true });
      expect(['succeeded', 'pending']).toContain(result.status);
      if (result.status !== 'failed') {
        expect(result.amount).toEqual(amount);
        expect(result.providerPaymentId).toBeTruthy();
      }
    });

    it('says how a charge and a refund stand, by their ids, and does not make up an answer for an unknown one', async () => {
      const { h, customer } = await setup();
      const providerMethodId = await h.attachSucceedingMethod(customer);
      const input = { idempotencyKey: key(), customer, providerMethodId, amount: { amount: 5000, currency: h.currency }, offSession: true };
      const charge = await h.provider.charge(h.account, input);
      if (charge.status === 'failed') throw new Error('the charge was declined');
      expect(await h.provider.chargeState(h.account, charge.providerPaymentId)).toEqual(charge);
      await expect(h.provider.chargeState(h.account, 'no_such_payment')).rejects.toThrow();
      await expect(h.provider.refundState(h.account, 'no_such_refund')).rejects.toThrow();
      if (charge.status !== 'succeeded') return;
      const refund = await h.provider.refund(h.account, { idempotencyKey: key(), providerPaymentId: charge.providerPaymentId });
      if (refund.status === 'failed') throw new Error('the refund was refused');
      expect(await h.provider.refundState(h.account, refund.providerRefundId)).toEqual(refund);
      // Giving the money back does not undo that it was paid.
      expect(await h.provider.chargeState(h.account, charge.providerPaymentId)).toEqual(charge);
    });

    it('never charges twice for the same idempotency key', async () => {
      const { h, customer } = await setup();
      const providerMethodId = await h.attachSucceedingMethod(customer);
      const input = { idempotencyKey: key(), customer, providerMethodId, amount: { amount: 5000, currency: h.currency }, offSession: true };
      const first = await h.provider.charge(h.account, input);
      const second = await h.provider.charge(h.account, input);
      expect(second).toEqual(first);
    });

    it('reports a decline as a failed result, not an exception', async () => {
      const { h, customer } = await setup();
      const providerMethodId = await h.attachDecliningMethod(customer);
      const result = await h.provider.charge(h.account, {
        idempotencyKey: key(),
        customer,
        providerMethodId,
        amount: { amount: 5000, currency: h.currency },
        offSession: true,
      });
      expect(result.status).toBe('failed');
      if (result.status === 'failed') expect(typeof result.retryable).toBe('boolean');
    });

    it('refuses a currency it cannot be sure to charge right, and charges nothing', async () => {
      const { h, customer } = await setup();
      const providerMethodId = await h.attachSucceedingMethod(customer);
      const amount = { amount: 5000, currency: 'KWD' };
      expect((await h.provider.capabilities(h.account)).currencies).not.toContain(amount.currency);
      const result = await h.provider.charge(h.account, { idempotencyKey: key(), customer, providerMethodId, amount, offSession: true });
      expect(result).toMatchObject({ status: 'failed', reason: 'amount_refused', retryable: false });
      const checkout = { idempotencyKey: key(), amount, saveMethod: false, successUrl: 'https://gym.example/ok', cancelUrl: 'https://gym.example/no' };
      await expect(h.provider.createCheckout(h.account, checkout)).rejects.toBeInstanceOf(UnsupportedCapabilityError);
      if (h.readers) {
        const inPerson = { idempotencyKey: key(), kind: 'reader', amount, saveMethod: false } as const;
        await expect(h.provider.beginInPersonPayment!(h.account, inPerson)).rejects.toBeInstanceOf(UnsupportedCapabilityError);
      }
    });

    it('reports a customer it does not know as a method that cannot be charged', async () => {
      const { h, customer } = await setup();
      const providerMethodId = await h.attachSucceedingMethod(customer);
      const result = await h.provider.charge(h.account, {
        idempotencyKey: key(),
        customer: { providerCustomerId: 'cus_of_another_account' },
        providerMethodId,
        amount: { amount: 5000, currency: h.currency },
        offSession: true,
      });
      expect(result).toMatchObject({ status: 'failed', reason: 'invalid_method' });
    });

    it('refunds fully and refuses to over-refund', async () => {
      const { h, customer } = await setup();
      const providerMethodId = await h.attachSucceedingMethod(customer);
      const charge = await h.provider.charge(h.account, {
        idempotencyKey: key(),
        customer,
        providerMethodId,
        amount: { amount: 8000, currency: h.currency },
        offSession: true,
      });
      if (charge.status !== 'succeeded') return; // pending-only providers settle via webhook
      const caps = await h.provider.capabilities(h.account);
      if (caps.partialRefunds) {
        const partial = await h.provider.refund(h.account, {
          idempotencyKey: key(),
          providerPaymentId: charge.providerPaymentId,
          amount: { amount: 3000, currency: h.currency },
        });
        expect(partial.status).not.toBe('failed');
      }
      const rest = await h.provider.refund(h.account, { idempotencyKey: key(), providerPaymentId: charge.providerPaymentId });
      expect(rest.status).not.toBe('failed');
      if (rest.status !== 'failed') expect(rest.amount.amount).toBe(caps.partialRefunds ? 5000 : 8000);
      const over = await h.provider.refund(h.account, { idempotencyKey: key(), providerPaymentId: charge.providerPaymentId });
      expect(over.status).toBe('failed');
    });

    describe('card readers, where there are any', () => {
      /** A connected reader and a payment waiting on its screen; undefined for a provider without readers. */
      async function atReader(amount = 4200) {
        const h = await makeHarness();
        if (!(await h.provider.capabilities(h.account)).inPerson.includes('reader')) return undefined;
        const { provider, account } = h;
        const reader = await provider.registerReader!(account, { registrationCode: h.readers!.registrationCode, label: 'Front desk' });
        const input = { idempotencyKey: key(), kind: 'reader', amount: { amount, currency: h.currency }, saveMethod: false } as const;
        const { providerPaymentId } = await provider.beginInPersonPayment!(account, input);
        const ref = { providerPaymentId, providerReaderId: reader.providerReaderId };
        return { provider, account, reader, input, ref, currency: h.currency, card: (approved: boolean) => h.readers!.presentCard(providerPaymentId, approved) };
      }

      it('registers and lists a reader, and refuses a wrong code', async () => {
        const at = await atReader();
        if (!at) return;
        const { provider, account, reader } = at;
        expect(await provider.listReaders!(account)).toContainEqual(expect.objectContaining({ providerReaderId: reader.providerReaderId, label: 'Front desk' }));
        await expect(provider.registerReader!(account, { registrationCode: 'no-such-code', label: 'x' })).rejects.toThrow();
      });

      it('begins a payment once per idempotency key', async () => {
        const at = await atReader();
        if (!at) return;
        expect((await at.provider.beginInPersonPayment!(at.account, at.input)).providerPaymentId).toBe(at.ref.providerPaymentId);
      });

      it('waits for a card, takes it, and can refund it', async () => {
        const at = await atReader();
        if (!at) return;
        const { provider, account, ref } = at;
        await provider.presentOnReader!(account, ref);
        expect(await provider.readerPaymentState!(account, ref)).toEqual({ status: 'waiting' });
        await at.card(true);
        const taken = { status: 'succeeded', providerPaymentId: ref.providerPaymentId, amount: { amount: 4200, currency: at.currency } };
        expect(await provider.readerPaymentState!(account, ref)).toEqual(taken);
        // Too late to cancel: the answer is that it was paid.
        expect(await provider.cancelReaderPayment!(account, ref)).toEqual(taken);
        expect((await provider.refund(account, { idempotencyKey: key(), providerPaymentId: ref.providerPaymentId })).status).not.toBe('failed');
      });

      it('reports a declined card, for good', async () => {
        const at = await atReader();
        if (!at) return;
        await at.provider.presentOnReader!(at.account, at.ref);
        await at.card(false);
        expect(await at.provider.readerPaymentState!(at.account, at.ref)).toMatchObject({ status: 'failed' });
        expect(await at.provider.cancelReaderPayment!(at.account, at.ref)).toMatchObject({ status: 'failed' });
      });

      it('cancels a payment, before or after it is on the reader, and frees the reader', async () => {
        const at = await atReader();
        if (!at) return;
        const { provider, account, ref, reader } = at;
        await provider.presentOnReader!(account, ref);
        expect(await provider.cancelReaderPayment!(account, ref)).toMatchObject({ status: 'failed', reason: 'canceled' });
        expect(await provider.readerPaymentState!(account, ref)).toMatchObject({ status: 'failed' });
        const next = await provider.beginInPersonPayment!(account, { ...at.input, idempotencyKey: key() });
        const nextRef = { providerPaymentId: next.providerPaymentId, providerReaderId: reader.providerReaderId };
        await provider.presentOnReader!(account, nextRef);
        expect(await provider.cancelReaderPayment!(account, nextRef)).toMatchObject({ status: 'failed', reason: 'canceled' });
        const unseen = await provider.beginInPersonPayment!(account, { ...at.input, idempotencyKey: key() });
        expect(await provider.cancelReaderPayment!(account, { ...nextRef, providerPaymentId: unseen.providerPaymentId })).toMatchObject({ status: 'failed' });
      });
    });

    it('creates a checkout session', async () => {
      const { h } = await setup();
      const session = await h.provider.createCheckout(h.account, {
        idempotencyKey: key(),
        amount: { amount: 2000, currency: h.currency },
        saveMethod: false,
        successUrl: 'https://gym.example/ok',
        cancelUrl: 'https://gym.example/cancel',
      });
      expect(session.providerCheckoutId).toBeTruthy();
      expect(session.url ?? session.client).toBeTruthy();
    });

    it('refuses to save the method at checkout when it says it cannot', async () => {
      const { h, customer } = await setup();
      if ((await h.provider.capabilities(h.account)).savesMethodAtCheckout) return;
      const input = { idempotencyKey: key(), amount: { amount: 2000, currency: h.currency }, customer, saveMethod: true };
      await expect(
        h.provider.createCheckout(h.account, { ...input, successUrl: 'https://gym.example/ok', cancelUrl: 'https://gym.example/cancel' }),
      ).rejects.toBeInstanceOf(UnsupportedCapabilityError);
    });

    it('accepts a correctly signed webhook and rejects a tampered one', async () => {
      const { h } = await setup();
      const events = await h.provider.parseWebhook(await h.validWebhook());
      expect(Array.isArray(events)).toBe(true);
      await expect(h.provider.parseWebhook(await h.tamperedWebhook())).rejects.toBeInstanceOf(WebhookVerificationError);
    });
  });
}

export * from './messaging-testing.js';
export * from './push-testing.js';
export * from './commerce-testing.js';
