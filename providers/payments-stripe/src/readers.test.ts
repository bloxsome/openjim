import { ReaderUnavailableError, UnsupportedCapabilityError, type InPersonInput } from '@openjim/provider-kit';
import { describe, expect, it } from 'vitest';
import { createWorld, KEY_A, ORG_A, ORG_B } from './testing/setup.js';

const payment = (changes: Partial<InPersonInput> = {}): InPersonInput => ({
  idempotencyKey: 'sale-1',
  kind: 'reader',
  amount: { amount: 2750, currency: 'USD' },
  saveMethod: false,
  metadata: { paymentId: 'p-1' },
  ...changes,
});

async function atReader() {
  const world = createWorld();
  world.fake.addTerminalLocation(KEY_A);
  const { providerReaderId } = await world.provider.registerReader(ORG_A, { registrationCode: 'simulated-wpe', label: 'Front desk' });
  const { providerPaymentId } = await world.provider.beginInPersonPayment(ORG_A, payment());
  const ref = { providerPaymentId, providerReaderId };
  return { ...world, ref, intent: () => world.fake.intent(KEY_A, providerPaymentId)!, state: () => world.provider.readerPaymentState(ORG_A, ref) };
}

describe('connecting a reader', () => {
  it('puts it at the first Terminal location of the account, and explains when there is none', async () => {
    const { fake, provider } = createWorld();
    const input = { registrationCode: 'simulated-wpe', label: 'Front desk' };
    await expect(provider.registerReader(ORG_A, input)).rejects.toThrow('Create one in the Stripe Dashboard');
    fake.addTerminalLocation(KEY_A);
    const reader = await provider.registerReader(ORG_A, input);
    expect(reader).toEqual({ providerReaderId: expect.stringMatching(/^tmr_/), label: 'Front desk', online: true });
    expect(fake.requestsTo('POST', '/v1/terminal/readers')[0]!.form).toEqual({ registration_code: 'simulated-wpe', label: 'Front desk', location: expect.stringMatching(/^tml_/) });
    expect(await provider.listReaders(ORG_B)).toEqual([]);
    await expect(provider.registerReader(ORG_A, { ...input, registrationCode: 'wrong' })).rejects.toThrow('No such reader registration code');
  });

  it('says which permission a restricted key lacks', async () => {
    const { fake, provider } = createWorld();
    fake.respondNext(403, { error: { type: 'invalid_request_error', message: 'The provided key does not have the required permissions.' } });
    await expect(provider.registerReader(ORG_A, { registrationCode: 'simulated-wpe', label: 'x' })).rejects.toThrow('Write permission on Terminal');
  });
});

describe('a payment on a reader', () => {
  it('takes only cards held to the reader, and Canadian debit cards in Canada', async () => {
    const { fake, provider } = createWorld();
    await provider.beginInPersonPayment(ORG_A, payment());
    await provider.beginInPersonPayment(ORG_A, payment({ idempotencyKey: 'sale-2', amount: { amount: 100, currency: 'CAD' } }));
    const [usd, cad] = fake.requestsTo('POST', '/v1/payment_intents');
    expect(usd!.form).toEqual({ amount: '2750', currency: 'usd', 'allowed_payment_method_types[0]': 'card_present', 'metadata[paymentId]': 'p-1' });
    expect(usd!.idempotencyKey).toBe('sale-1');
    expect(cad!.form).toMatchObject({ 'allowed_payment_method_types[0]': 'card_present', 'allowed_payment_method_types[1]': 'interac_present' });
    await expect(provider.beginInPersonPayment(ORG_A, payment({ kind: 'tap_to_pay' }))).rejects.toBeInstanceOf(UnsupportedCapabilityError);
    await expect(provider.beginInPersonPayment(ORG_A, payment({ saveMethod: true }))).rejects.toBeInstanceOf(UnsupportedCapabilityError);
  });

  it('is refused by a reader that is offline or busy; any other failure leaves it open', async () => {
    const { fake, provider, ref } = await atReader();
    fake.reader(KEY_A, ref.providerReaderId).status = 'offline';
    await expect(provider.presentOnReader(ORG_A, ref)).rejects.toThrow(new ReaderUnavailableError('The card reader is offline. Check that it is on and connected to the network'));
    fake.reader(KEY_A, ref.providerReaderId).status = 'online';
    await provider.presentOnReader(ORG_A, ref);
    await expect(provider.presentOnReader(ORG_A, ref)).rejects.toBeInstanceOf(ReaderUnavailableError);
    fake.respondNext(400, { error: { type: 'invalid_request_error', code: 'terminal_reader_timeout', message: 'Timed out' } });
    await expect(provider.presentOnReader(ORG_A, ref)).rejects.not.toBeInstanceOf(ReaderUnavailableError);
  });

  it('that the bank declines is canceled, so that no other card can pay it later', async () => {
    const { fake, provider, ref, state, intent } = await atReader();
    await provider.presentOnReader(ORG_A, ref);
    fake.atReader(KEY_A, ref.providerPaymentId, 'decline');
    expect(await state()).toMatchObject({ status: 'failed', reason: 'insufficient_funds' });
    expect(intent().status).toBe('canceled');
    expect(await state()).toMatchObject({ status: 'failed', reason: 'insufficient_funds' });
  });

  it('that the buyer cancels on the reader is given up', async () => {
    const { fake, provider, ref, state, intent } = await atReader();
    await provider.presentOnReader(ORG_A, ref);
    fake.atReader(KEY_A, ref.providerPaymentId, 'cancel');
    expect(await state()).toMatchObject({ status: 'failed', reason: 'canceled', message: 'This payment was canceled by the customer.' });
    expect(intent().status).toBe('canceled');
  });

  it('is canceled without disturbing the next one on the same reader, or when the reader is gone', async () => {
    const { fake, provider, ref } = await atReader();
    const next = { ...ref, providerPaymentId: (await provider.beginInPersonPayment(ORG_A, payment({ idempotencyKey: 'sale-2' }))).providerPaymentId };
    await provider.presentOnReader(ORG_A, next);
    expect(await provider.cancelReaderPayment(ORG_A, ref)).toMatchObject({ status: 'failed', reason: 'canceled' });
    expect(fake.requestsTo('POST', /cancel_action$/)).toEqual([]);
    expect(await provider.readerPaymentState(ORG_A, next)).toEqual({ status: 'waiting' });
    fake.removeReader(KEY_A, ref.providerReaderId);
    expect(await provider.cancelReaderPayment(ORG_A, next)).toMatchObject({ status: 'failed', reason: 'canceled' });
  });

  it('stays unknown while Stripe cannot be reached', async () => {
    const { fake, provider, ref, state } = await atReader();
    await provider.presentOnReader(ORG_A, ref);
    fake.failNext(new Error('socket hang up'));
    await expect(state()).rejects.toThrow();
    fake.failNext(new Error('socket hang up'));
    await expect(provider.cancelReaderPayment(ORG_A, ref)).rejects.toThrow();
    expect(await state()).toEqual({ status: 'waiting' });
  });
});
