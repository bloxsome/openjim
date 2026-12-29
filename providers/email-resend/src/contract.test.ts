import { describeEmailProviderContract } from '@openjim/provider-kit/testing';
import { createWorld, DOMAIN_A, ORG_A, resendEvent, signedWebhook } from './testing/setup.js';

/** The kit's shared contract, run against the adapter talking to the in-memory Resend stand-in. */
describeEmailProviderContract('resend (in-memory Resend)', async () => {
  const { fake, provider } = createWorld();
  return {
    provider,
    account: ORG_A,
    from: `front-desk@${DOMAIN_A}`,
    goodRecipient: 'mia@member.example',
    badRecipient: 'mia@nowhere',
    deliveries: (messageId) => fake.deliveries(messageId),
    deliveredWebhook: async (emailId, messageId) => signedWebhook(resendEvent('email.delivered', emailId, messageId)),
    bouncedWebhook: async (emailId, messageId) =>
      signedWebhook(resendEvent('email.bounced', emailId, messageId, { bounce: { type: 'Permanent', subType: 'General', message: 'No such mailbox' } })),
    inboundWebhook: async (email) => signedWebhook({ type: 'email.received', created_at: new Date().toISOString(), data: fake.receive(email) }),
    tamperedWebhook: async () => {
      const request = signedWebhook(resendEvent('email.delivered', 'original'));
      return { ...request, rawBody: Buffer.from(request.rawBody.toString('utf8').replace('original', 'replaced')) };
    },
  };
});
