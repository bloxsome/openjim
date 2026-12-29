import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakeEmailProvider, FakeSmsProvider } from './messaging-fake.js';
import { bareAddress, htmlToText, isAutomatic, isE164, MessagingRegistry, smsKeyword } from './messaging.js';
import { FakePushProvider } from './push-fake.js';
import { describeEmailProviderContract, describePushProviderContract, describeSmsProviderContract } from './testing.js';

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
    inboundWebhook: async ({ from, to, subject, text, html, headers }) =>
      provider.signWebhook([
        {
          type: 'inbound', providerMessageId: randomUUID(), from: bareAddress(from), to: [bareAddress(to)], subject, attachments: 0,
          content: { text: text ?? htmlToText(html ?? ''), automatic: isAutomatic(headers ?? {}) },
        },
      ]),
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

describePushProviderContract('fake', async () => {
  const provider = new FakePushProvider();
  let n = 0;
  const token = (word: string) => `FakePush[${word}-${++n}]`;
  return {
    provider,
    phone: () => token('mia'),
    gonePhone: () => token('gone'),
    stalePhone: () => token('stale'),
    arrived: (t) => provider.sent.filter((s) => s.input.token === t).map((s) => s.input.title),
    lostPhone: () => token('lost'),
  };
});

describe('messaging helpers', () => {
  it('counts only a bare keyword', () => {
    expect(smsKeyword('Unsubscribe')).toBe('stop');
    expect(smsKeyword('cancel my class')).toBeUndefined();
  });

  it('reads the words of an HTML email and nothing else', () => {
    expect(htmlToText('<head><title>x</title></head><p>Hi&nbsp;Mia,</p><div>5 &lt; 6 &amp;&#33;&#x21;<br>Bye</div><!-- <p>no</p> -->')).toBe('Hi Mia,\n\n5 < 6 &!!\nBye');
    expect(htmlToText('a<style>b{}</style >c<script>d</style></script>e')).toBe('ace');
    expect(htmlToText('text &#0;&#xD800;&bogus; <unclosed')).toBe('text &bogus;');
    const started = Date.now();
    htmlToText('<script><'.repeat(100_000));
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('tells programs from people, and finds the bare address', () => {
    expect(isAutomatic({ 'auto-submitted': 'auto-replied' })).toBe(true);
    expect(isAutomatic({ Precedence: 'bulk' })).toBe(true);
    expect(isAutomatic({ 'Auto-Submitted': 'no', Subject: 'Hello' })).toBe(false);
    expect(bareAddress('"A <b@c.d>" <Mia@Example.com>')).toBe('mia@example.com');
    expect(bareAddress(' Mia@Example.com ')).toBe('mia@example.com');
  });

  it('checks phone numbers', () => {
    expect(isE164('+447700900123')).toBe(true);
    for (const bad of ['5551234567', '+0123456789', '+1 555 123 4567', '']) expect(isE164(bad)).toBe(false);
  });

  it('keeps channels apart but ids unique', () => {
    const registry = new MessagingRegistry().register(new FakeEmailProvider()).register(new FakeSmsProvider()).register(new FakePushProvider());
    expect(registry.email('fake-email')?.id).toBe('fake-email');
    expect(registry.email('fake-sms')).toBeUndefined();
    expect(registry.push('fake-push')?.id).toBe('fake-push');
    expect(registry.push('fake-sms')).toBeUndefined();
    expect(registry.list('sms').map((p) => p.id)).toEqual(['fake-sms']);
    expect(() => registry.register(new FakeEmailProvider())).toThrow();
  });
});

it('a development server started again gives no receipt id a second time', async () => {
  const input = { messageId: randomUUID(), token: 'FakePush[phone]', title: 'Hello', body: 'There', data: {}, urgent: false };
  const [before, after] = [await new FakePushProvider().send([input]), await new FakePushProvider().send([input])];
  expect(before[0]).toMatchObject({ status: 'accepted' });
  expect(after[0]).not.toEqual(before[0]);
});
