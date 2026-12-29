import { WebhookVerificationError, type MessagingWebhookRequest } from '@openjim/provider-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorld, resendEvent, signedWebhook, WEBHOOK_SECRET_INSTALLATION } from './testing/setup.js';
import { verifySignature } from './webhook.js';

const delivered = resendEvent('email.delivered', 'em_1', 'msg-1');
const now = () => Math.floor(Date.now() / 1000);

function withHeaders(request: MessagingWebhookRequest, headers: MessagingWebhookRequest['headers']): MessagingWebhookRequest {
  return { ...request, headers: { ...request.headers, ...headers } };
}

describe('signature verification', () => {
  afterEach(() => void vi.useRealTimers());

  it('accepts a signature made by the verifier library the Resend SDK uses', () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const request = {
      headers: {
        'svix-id': 'msg_known',
        'svix-timestamp': '1800000000',
        'svix-signature': 'v1,wKlUVpADbnS5v/COpUm6ijcldoqMnEdmeuS88eKA+Es=',
      },
      rawBody: Buffer.from('{"type":"email.delivered","data":{"email_id":"em_é"}}'),
    };
    expect(() => verifySignature(request, 'whsec_b3BlbmppbSBrbm93biBhbnN3ZXI=')).not.toThrow();
  });

  it('accepts any one matching signature among several, whatever the case of the header names', async () => {
    const { provider } = createWorld();
    const request = signedWebhook(delivered);
    const { 'svix-signature': signature, ...others } = request.headers;
    const headers = { ...others, 'Svix-Signature': `v1a,xyz v1,b2xk ${String(signature)}` };
    expect(await provider.parseWebhook({ ...request, headers })).toHaveLength(1);
  });

  it('verifies with the secret of the address that was called', async () => {
    const { provider } = createWorld();
    const request = signedWebhook(delivered, { secret: WEBHOOK_SECRET_INSTALLATION, orgId: null });
    expect(await provider.parseWebhook(request)).toHaveLength(1);
    await expect(provider.parseWebhook({ ...request, orgId: 'org-a' })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(provider.parseWebhook({ ...request, orgId: 'org-x' })).rejects.toBeInstanceOf(WebhookVerificationError);
  });

  it.each<[string, () => MessagingWebhookRequest]>([
    ['an altered body', () => ({ ...signedWebhook(delivered), rawBody: Buffer.from(JSON.stringify({ ...delivered, type: 'email.complained' })) })],
    ['an old timestamp', () => signedWebhook(delivered, { timestamp: now() - 301 })],
    ['a future timestamp', () => signedWebhook(delivered, { timestamp: now() + 310 })],
    ['a missing id', () => withHeaders(signedWebhook(delivered), { 'svix-id': undefined })],
    ['a missing timestamp', () => withHeaders(signedWebhook(delivered), { 'svix-timestamp': undefined })],
    ['a missing signature', () => withHeaders(signedWebhook(delivered), { 'svix-signature': undefined })],
    ['a signed body that is not JSON', () => signedWebhook('not json')],
  ])('refuses %s', async (_what, request) => {
    const { provider } = createWorld();
    await expect(provider.parseWebhook(request())).rejects.toBeInstanceOf(WebhookVerificationError);
  });

  it('refuses everything when the saved secret has no key in it', () => {
    expect(() => verifySignature(signedWebhook(delivered, { secret: 'whsec_' }), 'whsec_')).toThrow(WebhookVerificationError);
  });
});

describe('event translation', () => {
  const parse = (payload: unknown) => createWorld().provider.parseWebhook(signedWebhook(payload));
  const base = { providerMessageId: 'em_1', messageId: 'msg-1' };
  const bounce = (type: string) => ({ bounce: { type, subType: 'General', message: 'Mailbox said no' } });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['email.delivered', {}, { type: 'delivered' }],
    ['email.bounced', bounce('Permanent'), { type: 'bounced', permanent: true, detail: 'Mailbox said no' }],
    ['email.bounced', bounce('Transient'), { type: 'bounced', permanent: false, detail: 'Mailbox said no' }],
    ['email.bounced', bounce('Undetermined'), { type: 'bounced', permanent: false, detail: 'Mailbox said no' }],
    ['email.suppressed', { suppressed: { type: 'x', message: 'On the list' } }, { type: 'bounced', permanent: true, detail: 'On the list' }],
    ['email.complained', {}, { type: 'complained' }],
    ['email.failed', { failed: { reason: 'reached_daily_quota' } }, { type: 'failed', detail: 'reached_daily_quota' }],
  ])('translates %s %o', async (type, extra, expected) => {
    expect(await parse(resendEvent(type, 'em_1', 'msg-1', extra))).toEqual([{ ...base, ...expected }]);
  });

  it('reads the message id from a list of tags, and does without one', async () => {
    const tags = [{ name: 'other', value: 'x' }, { name: 'openjim_message_id', value: 'msg-1' }];
    expect(await parse(resendEvent('email.delivered', 'em_1', undefined, { tags }))).toEqual([{ ...base, type: 'delivered' }]);
    expect(await parse(resendEvent('email.delivered', 'em_1'))).toEqual([{ providerMessageId: 'em_1', type: 'delivered' }]);
  });

  it('finds the address an email was delivered to, also behind a blind copy, and what came with it', async () => {
    const received = { from: 'Mia <Mia@Example.com>', to: ['Desk <desk@gym.example>'], cc: ['x@y.example'], received_for: ['Reply+1@in.gym.example'], attachments: [{ id: 'a' }, { id: 'b' }] };
    expect(await parse(resendEvent('email.received', 'em_1', undefined, received))).toEqual([
      { type: 'inbound', providerMessageId: 'em_1', from: 'mia@example.com', to: ['reply+1@in.gym.example', 'desk@gym.example', 'x@y.example'], subject: 'Hello', attachments: 2 },
    ]);
  });

  it('ignores every other event', async () => {
    expect(await parse(resendEvent('email.opened', 'em_1', 'msg-1'))).toEqual([]);
    expect(await parse({ type: 'domain.updated', data: { id: 'd_1' } })).toEqual([]);
  });
});
