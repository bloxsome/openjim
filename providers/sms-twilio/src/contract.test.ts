import { describeSmsProviderContract } from '@openjim/provider-kit/testing';
import { TwilioSmsProvider } from './provider.js';
import { FakeTwilio } from './testing/index.js';

const SID = `AC${'a'.repeat(32)}`;
const TOKEN = 'b'.repeat(32);
const SENDER = '+15550001111';
const INBOUND_URL = 'https://api.example.com/v1/webhooks/sms/x';

describeSmsProviderContract('twilio (in-memory Twilio)', async () => {
  const twilio = new FakeTwilio();
  twilio.addAccount(SID, TOKEN);
  twilio.refusals.set('+15005550001', 21211);
  return {
    provider: new TwilioSmsProvider({
      credentials: async () => ({ accountSid: SID, authToken: TOKEN, sender: SENDER }),
      fetch: twilio.fetch,
    }),
    account: { orgId: 'org-a' },
    goodRecipient: '+15551234567',
    badRecipient: '+15005550001',
    deliveries: (messageId) => twilio.messages.filter((m) => m.statusCallback?.includes(messageId)).length,
    deliveredWebhook: async (sid) => twilio.statusCallback(sid, 'delivered', undefined, 'org-a'),
    tamperedWebhook: async () => {
      const request = twilio.inbound(SID, INBOUND_URL, { from: '+15551234567', to: SENDER, body: 'STOP' }, 'org-a');
      return { ...request, rawBody: Buffer.from(request.rawBody.toString().replace('STOP', 'START')) };
    },
    inboundWebhook: async (from, body) => twilio.inbound(SID, INBOUND_URL, { from, to: SENDER, body }, 'org-a'),
  };
});
