import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakeEmailProvider, FakeSmsProvider } from './messaging-fake.js';
import { isE164, MessagingRegistry, smsKeyword } from './messaging.js';
import { describeEmailProviderContract, describeSmsProviderContract } from './testing.js';

describeEmailProviderContract('fake', async () => {
  const provider = new FakeEmailProvider();
  return {
    provider,
    account: { orgId: null },
    from: 'gym@example.com',
    goodRecipient: 'mia@example.com',
    badRecipient: 'reject@example.com',
    deliveries: (id) => provider.sent.filter((s) => s.input.messageId === id).length,
    deliveredWebhook: async (providerMessageId, messageId) => provider.signWebhook([{ type: 'delivered', providerMessageId, messageId }]),
    bouncedWebhook: async (providerMessageId) => provider.signWebhook([{ type: 'bounced', permanent: true, providerMessageId }]),
    tamperedWebhook: async () => ({ ...provider.signWebhook([]), rawBody: Buffer.from('{"events":[{}]}') }),
  };
});

describeSmsProviderContract('fake', async () => {
  const provider = new FakeSmsProvider();
  return {
    provider,
    account: { orgId: null },
    goodRecipient: '+15550001234',
    badRecipient: '+15550000001',
    deliveries: (id) => provider.sent.filter((s) => s.input.messageId === id).length,
    deliveredWebhook: async (providerMessageId) => provider.signWebhook([{ type: 'delivered', providerMessageId }]),
    inboundWebhook: async (from, body) => {
      const keyword = smsKeyword(body);
      return provider.signWebhook([{ type: 'inbound', providerMessageId: randomUUID(), from, to: '+15559999999', body, ...(keyword ? { keyword } : {}) }]);
    },
    tamperedWebhook: async () => ({ ...provider.signWebhook([]), rawBody: Buffer.from('{"events":[{}]}') }),
  };
});

describe('messaging helpers', () => {
  it('counts only a bare keyword', () => {
    expect(smsKeyword('Unsubscribe')).toBe('stop');
    expect(smsKeyword('cancel my class')).toBeUndefined();
  });

  it('checks phone numbers', () => {
    expect(isE164('+447700900123')).toBe(true);
    for (const bad of ['5551234567', '+0123456789', '+1 555 123 4567', '']) expect(isE164(bad)).toBe(false);
  });

  it('keeps channels apart but ids unique', () => {
    const registry = new MessagingRegistry().register(new FakeEmailProvider()).register(new FakeSmsProvider());
    expect(registry.email('fake-email')?.id).toBe('fake-email');
    expect(registry.email('fake-sms')).toBeUndefined();
    expect(registry.list('sms')).toHaveLength(1);
    expect(() => registry.register(new FakeEmailProvider())).toThrow();
  });
});
