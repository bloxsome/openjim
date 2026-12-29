import { randomUUID } from 'node:crypto';
import type { EmailInput } from '@openjim/provider-kit';
import { describe, expect, it } from 'vitest';
import { NOT_CONNECTED_MESSAGE } from './provider.js';
import { createWorld, DOMAIN_A, DOMAIN_INSTALLATION, INSTALLATION, KEY_A, KEY_INSTALLATION, ORG_A, WEBHOOK_SECRET_A } from './testing/setup.js';

const email = (overrides: Partial<EmailInput> = {}): EmailInput => ({
  messageId: randomUUID(),
  from: { address: `front-desk@${DOMAIN_A}`, name: 'Iron Works' },
  to: { address: 'mia@member.example', name: 'Mia Member' },
  subject: 'Class moved',
  text: 'Hello',
  html: '<p>Hello</p>',
  ...overrides,
});

describe('the send request', () => {
  it('carries the whole message, the idempotency key and the tag', async () => {
    const { fake, provider } = createWorld();
    const input = email({
      messageId: 'msg-1',
      replyTo: 'owner@ironworks.example',
      headers: { 'List-Unsubscribe': '<https://gym.example/u/1>' },
      attachments: [{ filename: 'waiver.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF') }],
    });
    await provider.send(ORG_A, input);
    expect(fake.requests).toHaveLength(1);
    const [request] = fake.requests;
    expect(request).toMatchObject({ method: 'POST', url: 'https://api.resend.com/emails' });
    expect(request!.headers).toMatchObject({
      authorization: `Bearer ${KEY_A}`,
      'content-type': 'application/json',
      'idempotency-key': 'msg-1',
      'user-agent': 'openjim',
    });
    expect(request!.body).toEqual({
      from: `"Iron Works" <front-desk@${DOMAIN_A}>`,
      to: ['"Mia Member" <mia@member.example>'],
      reply_to: 'owner@ironworks.example',
      subject: 'Class moved',
      text: 'Hello',
      html: '<p>Hello</p>',
      headers: { 'List-Unsubscribe': '<https://gym.example/u/1>' },
      attachments: [{ filename: 'waiver.pdf', content: 'JVBERg==', content_type: 'application/pdf' }],
      tags: [{ name: 'openjim_message_id', value: 'msg-1' }],
    });
  });

  it('keeps names, subject and headers on one line and quotes names', async () => {
    const { fake, provider } = createWorld();
    await provider.send(
      ORG_A,
      email({
        from: { address: `front-desk@${DOMAIN_A}`, name: 'Bob "Iron" \\ Works, <x@evil.example>' },
        to: { address: 'mia@member.example', name: 'Mia\r\nBcc: all@evil.example' },
        subject: 'Hi\r\nBcc: all@evil.example',
        headers: { 'X-Note': 'a\nBcc: all@evil.example' },
      }),
    );
    expect(fake.requests[0]!.body).toMatchObject({
      from: `"Bob \\"Iron\\" \\\\ Works, <x@evil.example>" <front-desk@${DOMAIN_A}>`,
      to: ['"Mia Bcc: all@evil.example" <mia@member.example>'],
      subject: 'Hi Bcc: all@evil.example',
      headers: { 'X-Note': 'a Bcc: all@evil.example' },
    });
  });

  it.each([
    ['a second recipient', { to: { address: 'mia@member.example,all@evil.example' } }, 'invalid_recipient'],
    ['a line break in the sender', { from: { address: 'a@b.example\r\nBcc: x@evil.example' } }, 'sender_not_ready'],
    ['a second reply address', { replyTo: 'a@b.example,x@evil.example' }, 'content_rejected'],
    ['a line break in a header name', { headers: { 'X-A\r\nBcc': 'x@evil.example' } }, 'content_rejected'],
  ])('refuses %s without calling Resend', async (_what, overrides, reason) => {
    const { fake, provider } = createWorld();
    expect(await provider.send(ORG_A, email(overrides))).toMatchObject({ status: 'rejected', reason, retryable: false });
    expect(fake.requests).toHaveLength(0);
  });

  it('uses the installation\'s own key when there is no organization', async () => {
    const { fake, provider } = createWorld();
    expect(await provider.send(INSTALLATION, email({ from: { address: `hello@${DOMAIN_INSTALLATION}` } }))).toMatchObject({ status: 'accepted' });
    expect(fake.emails[0]).toMatchObject({ apiKey: KEY_INSTALLATION, body: { from: `hello@${DOMAIN_INSTALLATION}` } });
  });
});

describe('refusals and failures', () => {
  it('reports a missing connection and an unusable key without calling Resend', async () => {
    const { fake, provider, credentials } = createWorld();
    expect(await provider.send({ orgId: 'org-x' }, email())).toEqual({
      status: 'rejected', reason: 'unauthorized', retryable: false, message: NOT_CONNECTED_MESSAGE,
    });
    credentials.set('org-a', { apiKey: 're_secret\nkey', webhookSecret: WEBHOOK_SECRET_A });
    const result = await provider.send(ORG_A, email());
    expect(result).toMatchObject({ status: 'rejected', reason: 'unauthorized' });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(fake.requests).toHaveLength(0);
  });

  it('reports an unverified sending domain', async () => {
    const { provider } = createWorld();
    const result = await provider.send(ORG_A, email({ from: { address: 'front-desk@other.example' } }));
    expect(result).toMatchObject({ status: 'rejected', reason: 'sender_not_ready', retryable: false, message: expect.stringContaining('not verified') });
  });

  it.each([
    [401, 'validation_error', 'API key is invalid', 'unauthorized', false],
    [403, 'invalid_api_key', 'API key is invalid', 'unauthorized', false],
    [429, 'rate_limit_exceeded', 'Too many requests', 'rate_limited', true],
    [429, 'daily_quota_exceeded', 'You have reached your daily email sending quota', 'rate_limited', true],
    [429, 'monthly_quota_exceeded', 'You have reached your monthly email sending quota', 'rate_limited', true],
    [500, 'internal_server_error', 'An unexpected error occurred', 'unavailable', true],
    [422, 'invalid_from_address', 'Invalid from field', 'sender_not_ready', false],
    [422, 'validation_error', 'Invalid `from` field.', 'sender_not_ready', false],
    [422, 'validation_error', 'Invalid `to` field.', 'invalid_recipient', false],
    [422, 'validation_error', 'Invalid `reply_to` field.', 'content_rejected', false],
    [422, 'invalid_attachment', 'Attachment must have either a content or path', 'content_rejected', false],
    [409, 'invalid_idempotent_request', 'Key used with a different payload', 'unknown', false],
    [404, 'not_found', 'Not found', 'unknown', false],
  ])('maps %i %s (%s) to %s', async (status, name, message, reason, retryable) => {
    const { fake, provider } = createWorld();
    fake.respondNext(status, { statusCode: status, name, message });
    expect(await provider.send(ORG_A, email())).toMatchObject({ status: 'rejected', reason, retryable });
  });

  it('goes by the status when the answer is not JSON, and never repeats the key', async () => {
    const { fake, provider } = createWorld();
    fake.respondNext(502, '<html>Bad gateway</html>');
    expect(await provider.send(ORG_A, email())).toMatchObject({ reason: 'unavailable', retryable: true, message: 'Resend answered with HTTP status 502' });
    fake.respondNext(422, { name: 'validation_error', message: `Bad request from ${KEY_A}` });
    expect(await provider.send(ORG_A, email())).toMatchObject({ message: 'Bad request from [API key]' });
  });

  it('does not send a changed message under the same id', async () => {
    const { fake, provider } = createWorld();
    const input = email();
    await provider.send(ORG_A, input);
    expect(await provider.send(ORG_A, { ...input, subject: 'Changed' })).toMatchObject({ status: 'rejected', retryable: false });
    expect(fake.deliveries(input.messageId)).toBe(1);
  });

  it('throws when the outcome is unknown', async () => {
    const { fake, provider } = createWorld({ timeoutMs: 20 });
    fake.failNext(new TypeError('fetch failed'));
    await expect(provider.send(ORG_A, email())).rejects.toThrow('The connection to Resend failed');
    fake.hangNext();
    await expect(provider.send(ORG_A, email())).rejects.toThrow('did not answer within 20 ms');
    fake.respondNext(409, { name: 'concurrent_idempotent_requests', message: 'In progress' });
    await expect(provider.send(ORG_A, email())).rejects.toThrow('still processing');
    fake.respondNext(200, {});
    await expect(provider.send(ORG_A, email())).rejects.toThrow('did not return an id');
  });
});

describe('reading a received email', () => {
  const received = { from: 'mia@member.example', to: `reply+1@${DOMAIN_A}`, subject: 'Hi', html: '<p>Hello</p>' };

  it('asks for it with the account’s own key, without the pictures in it', async () => {
    const { fake, provider } = createWorld();
    const id = String(fake.receive(received).email_id);
    expect(await provider.readInbound(ORG_A, id)).toEqual({ text: 'Hello', automatic: false });
    expect(fake.requests).toMatchObject([{ method: 'GET', url: `https://api.resend.com/emails/receiving/${id}?html_format=cid`, headers: { authorization: `Bearer ${KEY_A}` } }]);
    expect(await provider.readInbound(ORG_A, String(fake.receive({ ...received, html: undefined }).email_id))).toEqual({ text: '', automatic: false });
  });

  it('says why there is no text when asking again would not help, and throws when it might', async () => {
    const { fake, provider, credentials } = createWorld();
    const id = String(fake.receive(received).email_id);
    expect(await provider.readInbound(INSTALLATION, id)).toMatchObject({ text: null, problem: expect.stringContaining('Full access') });
    expect(await provider.readInbound(ORG_A, 'gone')).toMatchObject({ text: null, problem: 'Resend no longer has this email' });
    fake.respondNext(503, 'busy');
    await expect(provider.readInbound(ORG_A, id)).rejects.toThrow('503');
    credentials.delete('org-a');
    expect(await provider.readInbound(ORG_A, id)).toMatchObject({ text: null, problem: NOT_CONNECTED_MESSAGE });
  });
});

describe('verifyCredentials', () => {
  const good = { apiKey: KEY_A, webhookSecret: WEBHOOK_SECRET_A };

  it('accepts a full-access key and a sending-only key', async () => {
    const { fake, provider } = createWorld();
    await provider.verifyCredentials(good);
    await provider.verifyCredentials({ ...good, apiKey: ` ${KEY_INSTALLATION}\n` });
    expect(fake.requests.map(({ method, url }) => `${method} ${url}`)).toEqual(Array(2).fill('GET https://api.resend.com/domains'));
  });

  it.each([
    [{ apiKey: '' }, 'Enter your Resend API key'],
    [{ apiKey: 'whsec_abc' }, 'webhook signing secret, not an API key'],
    [{ apiKey: 'sk_123' }, 'must start with re_'],
    [{ webhookSecret: '' }, 'Enter the webhook signing secret'],
    [{ webhookSecret: 'whsec_' }, 'must start with whsec_'],
  ])('checks the format before calling Resend: %o', async (overrides, message) => {
    const { fake, provider } = createWorld();
    await expect(provider.verifyCredentials({ ...good, ...overrides })).rejects.toThrow(message);
    expect(fake.requests).toHaveLength(0);
  });

  it('tells a wrong key from a network problem and never repeats the key', async () => {
    const { fake, provider } = createWorld();
    const wrong = await provider.verifyCredentials({ ...good, apiKey: 're_wrong_key' }).catch((err: Error) => err.message);
    expect(wrong).toContain('did not accept');
    expect(wrong).not.toContain('re_wrong_key');
    fake.failNext(new TypeError('fetch failed'));
    await expect(provider.verifyCredentials(good)).rejects.toThrow('Could not reach Resend');
    fake.respondNext(503, 'unavailable');
    await expect(provider.verifyCredentials(good)).rejects.toThrow('right now');
  });
});
