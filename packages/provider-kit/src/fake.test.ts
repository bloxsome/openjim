import { describe, expect, it } from 'vitest';
import { FAKE_METHODS, FAKE_READERS, FakePaymentProvider } from './fake.js';
import { describePaymentProviderContract } from './testing.js';
import { ReaderUnavailableError } from './payments.js';
import { PaymentProviderRegistry } from './registry.js';

const account = { orgId: 'org-1', account: {} };

describePaymentProviderContract('fake', async () => {
  const provider = new FakePaymentProvider();
  return {
    provider,
    account,
    currency: 'USD',
    async attachSucceedingMethod(customer) {
      provider.attachMethod(customer, FAKE_METHODS.ok);
      return FAKE_METHODS.ok;
    },
    async attachDecliningMethod(customer) {
      provider.attachMethod(customer, FAKE_METHODS.decline);
      return FAKE_METHODS.decline;
    },
    readers: { registrationCode: FAKE_READERS.wait, presentCard: async (id, approved) => provider.presentCard(id, approved) },
    async validWebhook() {
      return provider.signWebhook([
        { type: 'payment.succeeded', providerPaymentId: 'pay_1', amount: { amount: 100, currency: 'USD' }, metadata: {} },
      ]);
    },
    async tamperedWebhook() {
      const request = provider.signWebhook([]);
      return { ...request, rawBody: Buffer.from('{"events":[{"type":"payment.succeeded"}]}') };
    },
  };
});

describe('FakePaymentProvider', () => {
  it('marks insufficient funds as retryable and an expired method as not', async () => {
    const provider = new FakePaymentProvider();
    const customer = await provider.createCustomer(account, { personId: 'p' });
    provider.attachMethod(customer, FAKE_METHODS.insufficientFunds);
    provider.attachMethod(customer, FAKE_METHODS.expired);
    const base = { customer, amount: { amount: 100, currency: 'USD' }, offSession: true };
    const a = await provider.charge(account, { ...base, idempotencyKey: 'a', providerMethodId: FAKE_METHODS.insufficientFunds });
    const b = await provider.charge(account, { ...base, idempotencyKey: 'b', providerMethodId: FAKE_METHODS.expired });
    expect(a).toMatchObject({ status: 'failed', reason: 'insufficient_funds', retryable: true });
    expect(b).toMatchObject({ status: 'failed', reason: 'expired_method', retryable: false });
  });

  it('has readers that approve, decline, are offline or are busy', async () => {
    const provider = new FakePaymentProvider();
    const at = async (registrationCode: string) => {
      const { providerReaderId } = await provider.registerReader(account, { registrationCode, label: 'Till' });
      const pay = async (idempotencyKey: string) => {
        const { providerPaymentId } = await provider.beginInPersonPayment(account, {
          idempotencyKey: `${registrationCode}-${idempotencyKey}`,
          kind: 'reader',
          amount: { amount: 100, currency: 'USD' },
          saveMethod: false,
        });
        await provider.presentOnReader(account, { providerPaymentId, providerReaderId });
        return provider.readerPaymentState(account, { providerPaymentId, providerReaderId });
      };
      return pay;
    };
    const approving = await at(FAKE_READERS.approve);
    expect(await approving('1')).toMatchObject({ status: 'succeeded' });
    expect(await approving('2')).toMatchObject({ status: 'succeeded' });
    expect(await (await at(FAKE_READERS.decline))('1')).toMatchObject({ status: 'failed', reason: 'card_declined' });
    await expect((await at(FAKE_READERS.offline))('1')).rejects.toBeInstanceOf(ReaderUnavailableError);
    const waiting = await at(FAKE_READERS.wait);
    expect(await waiting('1')).toEqual({ status: 'waiting' });
    await expect(waiting('2')).rejects.toThrow('busy');
  });

  it('rejects fractional amounts', async () => {
    const provider = new FakePaymentProvider();
    const customer = await provider.createCustomer(account, { personId: 'p' });
    provider.attachMethod(customer, FAKE_METHODS.ok);
    await expect(
      provider.charge(account, { idempotencyKey: 'x', customer, providerMethodId: FAKE_METHODS.ok, amount: { amount: 10.5, currency: 'USD' }, offSession: true }),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

describe('PaymentProviderRegistry', () => {
  it('registers, lists and refuses duplicates', () => {
    const registry = new PaymentProviderRegistry().register(new FakePaymentProvider());
    expect(registry.list().map((p) => p.id)).toEqual(['fake']);
    expect(registry.get('fake').id).toBe('fake');
    expect(() => registry.register(new FakePaymentProvider())).toThrow();
    expect(() => registry.get('nope')).toThrow();
  });
});
