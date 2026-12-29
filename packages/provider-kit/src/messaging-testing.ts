import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EmailInput, EmailProvider, InboundSms, MessagingAccountRef, MessagingWebhookRequest, SmsInput, SmsProvider } from './messaging.js';
import { WebhookVerificationError } from './payments.js';

interface MessagingHarness<P> {
  provider: P;
  account: MessagingAccountRef;
  goodRecipient: string;
  /** An address the provider refuses outright, or undefined if it only reports that later. */
  badRecipient?: string;
  /** How many messages actually went out for this OpenJim message id. */
  deliveries(messageId: string): Promise<number> | number;
  /** A signed report that a sent message was delivered. */
  deliveredWebhook(providerMessageId: string, messageId: string): Promise<MessagingWebhookRequest>;
  /** Correctly signed, then altered. */
  tamperedWebhook(): Promise<MessagingWebhookRequest>;
}

export interface EmailProviderHarness extends MessagingHarness<EmailProvider> {
  /** An address on a domain the account may send from. */
  from: string;
  bouncedWebhook(providerMessageId: string, messageId: string): Promise<MessagingWebhookRequest>;
  /** A signed report of an email from somebody. Needed when capabilities.inbound is true. */
  inboundWebhook?(email: ReceivedEmail): Promise<MessagingWebhookRequest>;
}

export interface ReceivedEmail {
  from: string;
  to: string;
  subject: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
}

export interface SmsProviderHarness extends MessagingHarness<SmsProvider> {
  /** A signed report of a reply from `from`. Needed when capabilities.inbound is true. */
  inboundWebhook?(from: string, body: string): Promise<MessagingWebhookRequest>;
}

function sharedContract<P extends EmailProvider | SmsProvider, H extends MessagingHarness<P>>(
  makeHarness: () => Promise<H>,
  send: (h: H, to: string, messageId: string) => ReturnType<P['send']>,
): void {
  it('has an id usable in addresses and checks what it asks for', async () => {
    const { provider } = await makeHarness();
    expect(provider.id).toMatch(/^[a-z][a-z0-9-]*$/);
    for (const field of provider.credentialFields ?? []) expect(field.label).toBeTruthy();
    if (provider.credentialFields?.length) {
      await expect(provider.verifyCredentials?.(Object.fromEntries(provider.credentialFields.map((f) => [f.key, 'nonsense'])))).rejects.toBeInstanceOf(Error);
    }
  });

  it('accepts a message and returns an id for it', async () => {
    const h = await makeHarness();
    const messageId = randomUUID();
    const result = await send(h, h.goodRecipient, messageId);
    expect(result).toMatchObject({ status: 'accepted', providerMessageId: expect.stringMatching(/.+/) });
    expect(await h.deliveries(messageId)).toBe(1);
  });

  it('does not deliver twice for the same message id when it promises idempotent sends', async () => {
    const h = await makeHarness();
    if (!h.provider.capabilities.idempotentSends) return;
    const messageId = randomUUID();
    const first = await send(h, h.goodRecipient, messageId);
    expect(await send(h, h.goodRecipient, messageId)).toEqual(first);
    expect(await h.deliveries(messageId)).toBe(1);
  });

  it('reports a refused recipient as a rejected result, not an exception', async () => {
    const h = await makeHarness();
    if (!h.badRecipient) return;
    const result = await send(h, h.badRecipient, randomUUID());
    expect(result).toMatchObject({ status: 'rejected', retryable: false });
  });

  it('translates a delivery report and rejects a tampered one', async () => {
    const h = await makeHarness();
    if (!h.provider.capabilities.deliveryEvents) return;
    const messageId = randomUUID();
    const result = await send(h, h.goodRecipient, messageId);
    if (result.status !== 'accepted') throw new Error('expected the message to be accepted');
    const events = await h.provider.parseWebhook(await h.deliveredWebhook(result.providerMessageId, messageId));
    expect(events).toEqual([expect.objectContaining({ type: 'delivered', providerMessageId: result.providerMessageId })]);
    await expect(h.provider.parseWebhook(await h.tamperedWebhook())).rejects.toBeInstanceOf(WebhookVerificationError);
  });
}

/** Contract every email adapter must pass. Call from the adapter's test file. */
export function describeEmailProviderContract(name: string, makeHarness: () => Promise<EmailProviderHarness>): void {
  const input = (h: EmailProviderHarness, to: string, messageId: string): EmailInput => ({
    messageId,
    from: { address: h.from, name: 'Iron Works' },
    to: { address: to, name: 'Mia Member' },
    subject: 'Contract test',
    text: 'Hello',
    html: '<p>Hello</p>',
  });
  describe(`email provider contract: ${name}`, () => {
    sharedContract<EmailProvider, EmailProviderHarness>(makeHarness, (h, to, id) => h.provider.send(h.account, input(h, to, id)));

    it('marks a hard bounce as permanent', async () => {
      const h = await makeHarness();
      if (!h.provider.capabilities.deliveryEvents) return;
      const messageId = randomUUID();
      const result = await h.provider.send(h.account, input(h, h.goodRecipient, messageId));
      if (result.status !== 'accepted') throw new Error('expected the message to be accepted');
      const events = await h.provider.parseWebhook(await h.bouncedWebhook(result.providerMessageId, messageId));
      expect(events).toEqual([expect.objectContaining({ type: 'bounced', permanent: true, providerMessageId: result.providerMessageId })]);
    });

    describe('received email', () => {
      const receive = async (email: Partial<ReceivedEmail>) => {
        const h = await makeHarness();
        if (!h.provider.capabilities.inbound) return undefined;
        expect(h.inboundWebhook).toBeTypeOf('function');
        const request = await h.inboundWebhook!({ from: 'Mia Member <Mia@Example.com>', to: 'reply+abc@in.example.com', subject: 'Re: Hello', ...email });
        const [event] = await h.provider.parseWebhook(request);
        if (event?.type !== 'inbound') throw new Error('expected a received email');
        return { event, content: await h.provider.readInbound!(h.account, event.providerMessageId) };
      };

      it('reports who wrote to which address, and gives the text', async () => {
        const received = await receive({ text: 'See you <b>at 6</b>' });
        if (!received) return;
        expect(received.event).toMatchObject({ providerMessageId: expect.stringMatching(/./), from: 'mia@example.com', to: ['reply+abc@in.example.com'], subject: 'Re: Hello', attachments: 0 });
        expect(received.content).toEqual({ text: 'See you <b>at 6</b>', automatic: false });
      });

      it('makes text from an email that is only HTML, and recognizes one a program wrote', async () => {
        const received = await receive({ html: '<style>p{}</style><p>I am away</p><script>alert(1)</script>', headers: { 'Auto-Submitted': 'auto-replied' } });
        if (!received) return;
        expect(received.content).toEqual({ text: 'I am away', automatic: true });
      });
    });
  });
}

/** Contract every SMS adapter must pass. Call from the adapter's test file. */
export function describeSmsProviderContract(name: string, makeHarness: () => Promise<SmsProviderHarness>): void {
  const input = (to: string, messageId: string): SmsInput => ({ messageId, to, body: 'Contract test', webhookUrl: 'https://api.example.com/v1/webhooks/sms/x' });
  describe(`SMS provider contract: ${name}`, () => {
    sharedContract<SmsProvider, SmsProviderHarness>(makeHarness, (h, to, id) => h.provider.send(h.account, input(to, id)));

    it('recognizes STOP and passes other replies through', async () => {
      const h = await makeHarness();
      if (!h.provider.capabilities.inbound) return;
      expect(h.inboundWebhook).toBeTypeOf('function');
      const [stop] = await h.provider.parseWebhook(await h.inboundWebhook!(h.goodRecipient, ' stop '));
      expect(stop).toMatchObject({ type: 'inbound', providerMessageId: expect.stringMatching(/./), from: h.goodRecipient, keyword: 'stop' });
      const [reply] = await h.provider.parseWebhook(await h.inboundWebhook!(h.goodRecipient, 'please stop by at 5'));
      expect(reply).toMatchObject({ type: 'inbound', body: 'please stop by at 5' });
      expect((reply as { keyword?: string }).keyword).toBeUndefined();
      expect((reply as InboundSms).providerMessageId).not.toBe((stop as InboundSms).providerMessageId);
    });
  });
}
