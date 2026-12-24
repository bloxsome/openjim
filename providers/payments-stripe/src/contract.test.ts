import { describePaymentProviderContract } from '@openjim/provider-kit/testing';
import { createWorld, KEY_A, ORG_A, signedWebhook, stripeEvent } from './testing/setup.js';

/**
 * The kit's shared contract, run against the adapter talking to the in-memory
 * Stripe stand-in. The harness hooks map onto it without bending:
 * "attach a method" is what a completed hosted setup leaves behind, and the
 * webhooks are signed with the SDK's own test-header helper.
 *
 * Passing here shows the adapter keeps the kit's contract given Stripe behaves
 * as modelled. The contract is meant to be run against a sandbox as well.
 */
describePaymentProviderContract('stripe (in-memory Stripe)', async () => {
  const { fake, provider } = createWorld();
  fake.addTerminalLocation(KEY_A);
  const event = stripeEvent('payment_intent.succeeded', {
    id: 'pi_contract',
    object: 'payment_intent',
    amount: 5000,
    amount_received: 5000,
    currency: 'usd',
    metadata: {},
    status: 'succeeded',
  });
  return {
    provider,
    account: ORG_A,
    currency: 'USD',
    attachSucceedingMethod: async (customer) => fake.attachMethod(KEY_A, customer.providerCustomerId),
    attachDecliningMethod: async (customer) =>
      fake.attachMethod(KEY_A, customer.providerCustomerId, {
        outcome: { kind: 'decline', decline: { code: 'card_declined', decline_code: 'generic_decline' } },
      }),
    readers: {
      registrationCode: 'simulated-wpe',
      presentCard: async (id, approved) => fake.atReader(KEY_A, id, approved ? 'approve' : 'decline'),
    },
    validWebhook: async () => signedWebhook(event),
    tamperedWebhook: async () => {
      const request = signedWebhook(event);
      return { ...request, rawBody: Buffer.from(request.rawBody.toString('utf8').replace('5000', '1')) };
    },
  };
});
