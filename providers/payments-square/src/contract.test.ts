import { describeCommerceProviderContract, describePaymentProviderContract } from '@openjim/provider-kit/testing';
import { TOKENS } from './testing/fakeSquare.js';
import { createWorld, ORG_A, signedWebhook, squareEvent, TOKEN_A } from './testing/setup.js';

/**
 * The kit's shared contract, run against the adapter talking to the in-memory
 * Square. Passing shows that the adapter keeps the contract given Square
 * behaves as modelled; it is meant to be run against a sandbox as well.
 */
describePaymentProviderContract('square (in-memory Square)', async () => {
  const { fake, provider } = createWorld();
  const event = squareEvent('payment.updated', { id: 'PAY_1', status: 'COMPLETED', amount_money: { amount: 5000, currency: 'USD' } });
  const store = async (customer: { providerCustomerId: string }) => {
    const saved = await provider.completeMethodSetup(ORG_A, customer, TOKENS.good);
    if (saved.status !== 'saved') throw new Error('the card was not saved');
    return saved.method.providerMethodId;
  };
  return {
    provider,
    account: ORG_A,
    currency: 'USD',
    setupTokens: TOKENS,
    attachSucceedingMethod: store,
    attachDecliningMethod: async (customer) => {
      const id = await store(customer);
      fake.setOutcome(TOKEN_A, id, { kind: 'decline', code: 'GENERIC_DECLINE' });
      return id;
    },
    validWebhook: async () => signedWebhook(event),
    tamperedWebhook: async () => {
      const request = signedWebhook(event);
      return { ...request, rawBody: Buffer.from(request.rawBody.toString('utf8').replace('5000', '1')) };
    },
  };
});

describeCommerceProviderContract('square (in-memory Square)', async () => {
  const { fake, commerce } = createWorld();
  const counted = squareEvent('inventory.count.updated', { inventory_counts: [] });
  return {
    provider: commerce,
    orgId: 'org-a',
    locationId: 'LMAIN',
    currency: 'USD',
    sellThere: async (variantId, quantity) => fake.sell(TOKEN_A, variantId, quantity),
    recountThere: async (variantId, quantity) => fake.recount(TOKEN_A, variantId, quantity),
    deleteThere: async (itemId) => fake.deleteItem(TOKEN_A, itemId),
    stockWebhook: async () => signedWebhook(counted),
    catalogueWebhook: async () => signedWebhook(squareEvent('catalog.version.updated', { catalog_version: { updated_at: '2026-12-01T00:00:00Z' } })),
    tamperedWebhook: async () => ({ ...signedWebhook(counted), rawBody: Buffer.from('{"type":"catalog.version.updated"}') }),
  };
});
