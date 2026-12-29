import { createServer, type AddressInfo, type Socket } from 'node:net';
import { WebhookVerificationError, type MessagingWebhookRequest, type SmsInput } from '@openjim/provider-kit';
import twilioSdk from 'twilio';
import { beforeEach, describe, expect, it } from 'vitest';
import { TwilioSmsProvider, type TwilioCredentials, type TwilioSmsProviderOptions } from './provider.js';
import { FakeTwilio } from './testing/index.js';

const SID = `AC${'a'.repeat(32)}`;
const TOKEN = 'b'.repeat(32);
const SENDER = '+15550001111';
const SERVICE = `MG${'c'.repeat(32)}`;
const ORG = { orgId: 'org-a' };
const HOOK = 'https://gym.example.com/v1/webhooks/sms/org-a';
const INPUT: SmsInput = { messageId: 'msg-1', to: '+15551234567', body: 'Class at 5 & 6 ✓', webhookUrl: `${HOOK}?k=a%20b` };

let twilio: FakeTwilio;
let saved: TwilioCredentials | undefined;
let provider: TwilioSmsProvider;

const make = (options: Partial<TwilioSmsProviderOptions> = {}) =>
  new TwilioSmsProvider({ credentials: async () => saved, fetch: twilio.fetch, ...options });

beforeEach(() => {
  twilio = new FakeTwilio();
  twilio.addAccount(SID, TOKEN);
  saved = { accountSid: SID, authToken: TOKEN, sender: SENDER };
  provider = make();
});

describe('send', () => {
  it('posts the message with basic auth and a callback address naming the message', async () => {
    expect(await provider.send(ORG, INPUT)).toEqual({ status: 'accepted', providerMessageId: twilio.messages[0]!.sid });
    expect(twilio.requests).toHaveLength(1);
    const [request] = twilio.requests;
    expect(request).toMatchObject({ method: 'POST', url: `https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json` });
    expect(request!.headers).toMatchObject({
      authorization: `Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(request!.form).toEqual({ To: INPUT.to, From: SENDER, Body: INPUT.body, StatusCallback: `${HOOK}?k=a+b&messageId=msg-1` });
  });

  it('sends through a messaging service, and asks for the installation sender with null', async () => {
    const asked: Array<string | null> = [];
    const own = make({
      credentials: async (orgId) => {
        asked.push(orgId);
        return { accountSid: SID, authToken: TOKEN, sender: SERVICE };
      },
    });
    await own.send({ orgId: null }, INPUT);
    expect(asked).toEqual([null]);
    expect(twilio.requests[0]!.form).toMatchObject({ MessagingServiceSid: SERVICE });
    expect(twilio.requests[0]!.form).not.toHaveProperty('From');
  });

  it('refuses without calling Twilio what cannot be sent', async () => {
    expect(await provider.send(ORG, { ...INPUT, to: '555-1234' })).toMatchObject({ reason: 'invalid_recipient', retryable: false });
    saved = { ...saved!, sender: 'Iron Works' };
    expect(await provider.send(ORG, INPUT)).toMatchObject({ reason: 'sender_not_ready', retryable: false });
    saved = undefined;
    expect(await provider.send(ORG, INPUT)).toMatchObject({ reason: 'unauthorized', retryable: false, message: 'Twilio is not connected' });
    const broken = make({ credentials: () => Promise.reject(new Error('database down')) });
    expect(await broken.send(ORG, INPUT)).toMatchObject({ reason: 'unavailable', retryable: true });
    expect(twilio.requests).toHaveLength(0);
  });

  it.each([
    [400, 21211, 'invalid_recipient', false],
    [400, 21614, 'invalid_recipient', false],
    [400, 21610, 'recipient_suppressed', false],
    [400, 21408, 'sender_not_ready', false],
    [400, 21606, 'sender_not_ready', false],
    [400, 30034, 'sender_not_ready', false],
    [400, 21617, 'content_rejected', false],
    [400, 21611, 'rate_limited', true],
    [429, 20429, 'rate_limited', true],
    [429, 99999, 'rate_limited', true],
    [401, 20003, 'unauthorized', false],
    [403, 20005, 'unauthorized', false],
    [401, 99999, 'unauthorized', false],
    [404, 20404, 'unauthorized', false],
    [400, 99999, 'unknown', false],
  ])('maps HTTP %i with code %i to %s', async (status, code, reason, retryable) => {
    twilio.respondNext(status, { code, message: 'Something', status });
    const result = await provider.send(ORG, INPUT);
    expect(result).toMatchObject({ status: 'rejected', reason, retryable, message: expect.stringContaining(String(code)) });
  });

  it('throws when the answer does not settle whether the text went out', async () => {
    twilio.respondNext(503, { code: 20503, message: 'Service unavailable' });
    await expect(provider.send(ORG, INPUT)).rejects.toThrow(/HTTP 503/);
    twilio.respondNext(502, '<html>Bad gateway</html>');
    await expect(provider.send(ORG, INPUT)).rejects.toThrow(/HTTP 502/);
    twilio.respondNext(200, 'not json');
    await expect(provider.send(ORG, INPUT)).rejects.toThrow(/not known/);
    twilio.failNext(new TypeError('fetch failed', { cause: Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT', syscall: 'read' }) }));
    await expect(provider.send(ORG, INPUT)).rejects.toThrow(/not known/);
  });

  it('knows a text was not sent only if every address of the host refused the connection', async () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { syscall: 'connect' });
    const broken = Object.assign(new Error('read ECONNRESET'), { syscall: 'read' });
    twilio.failNext(new TypeError('fetch failed', { cause: new AggregateError([refused, refused]) }));
    expect(await provider.send(ORG, INPUT)).toMatchObject({ status: 'rejected', reason: 'unavailable', retryable: true });
    twilio.failNext(new TypeError('fetch failed', { cause: new AggregateError([refused, broken]) }));
    await expect(provider.send(ORG, INPUT)).rejects.toThrow(/not known/);
  });

  // Real fetch against local sockets: the distinction rests on what Node reports.
  describe('with real connections', () => {
    async function listen(onConnection: (socket: Socket) => void) {
      const server = createServer(onConnection);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    }

    it('reports a refused connection and an unknown host as certainly not sent', async () => {
      const { server, baseUrl } = await listen(() => {});
      await new Promise((resolve) => server.close(resolve));
      const expected = { status: 'rejected', reason: 'unavailable', retryable: true };
      expect(await make({ fetch, baseUrl }).send(ORG, INPUT)).toMatchObject(expected);
      expect(await make({ fetch, baseUrl: 'http://twilio.invalid' }).send(ORG, INPUT)).toMatchObject(expected);
    });

    it('throws on a dropped connection and on a timeout', async () => {
      const dropping = await listen((socket) => socket.once('data', () => socket.destroy()));
      await expect(make({ fetch, baseUrl: dropping.baseUrl }).send(ORG, INPUT)).rejects.toThrow(/not known/);
      dropping.server.close();
      const sockets: Socket[] = [];
      const silent = await listen((socket) => sockets.push(socket));
      await expect(make({ fetch, baseUrl: silent.baseUrl, timeoutMs: 100 }).send(ORG, INPUT)).rejects.toThrow(/not known/);
      for (const socket of sockets) socket.destroy();
      silent.server.close();
    });
  });
});

describe('verifyCredentials', () => {
  const verify = (change: Partial<TwilioCredentials> = {}) => provider.verifyCredentials({ ...saved!, ...change });

  it('reads the account once', async () => {
    await verify();
    await verify({ sender: ` ${SERVICE} ` });
    expect(twilio.requests.map((r) => `${r.method} ${r.url}`)).toEqual(Array(2).fill(`GET https://api.twilio.com/2010-04-01/Accounts/${SID}.json`));
  });

  it('checks formats before calling Twilio', async () => {
    await expect(verify({ accountSid: ' ' })).rejects.toThrow('Enter your Twilio account SID');
    await expect(verify({ authToken: '' })).rejects.toThrow('Enter your Twilio auth token');
    await expect(verify({ sender: '' })).rejects.toThrow('Enter the phone number');
    await expect(verify({ accountSid: `SK${'a'.repeat(32)}` })).rejects.toThrow(/API key/);
    await expect(verify({ authToken: 'short' })).rejects.toThrow(/copied in full/);
    await expect(verify({ sender: '5551234567' })).rejects.toThrow(/country code/);
    expect(twilio.requests).toHaveLength(0);
  });

  it('tells wrong credentials, an inactive account and an unreachable Twilio apart, without repeating the token', async () => {
    const wrong = 'd'.repeat(32);
    const err = await verify({ authToken: wrong }).catch((e: Error) => e);
    expect(String(err)).toMatch(/did not accept/);
    expect(String(err)).not.toContain(wrong);
    twilio.addAccount(SID, TOKEN, 'suspended');
    await expect(verify()).rejects.toThrow(/suspended/);
    twilio.respondNext(403, { code: 20005, message: 'Account is not active' });
    await expect(verify()).rejects.toThrow(/not active/);
    twilio.respondNext(403, { code: 20008, message: 'Resource not accessible with Test Account Credentials' });
    await expect(verify()).rejects.toThrow(/test credentials/);
    twilio.failNext(new TypeError('fetch failed'));
    await expect(verify()).rejects.toThrow(/Could not reach/);
    twilio.respondNext(500, 'oops');
    await expect(verify()).rejects.toThrow(/right now/);
  });
});

describe('webhook signatures', () => {
  /** Signed by Twilio's SDK, not by this package. */
  function sdkSigned(signedUrl: string, url = signedUrl, body: Record<string, string> = {}): MessagingWebhookRequest {
    const params = { AccountSid: SID, MessageSid: `SM${'1'.repeat(32)}`, From: '+15551234567', To: SENDER, Body: 'Größe & 5+5=10 ✓', SmsStatus: 'received', ...body };
    return {
      orgId: 'org-a',
      url,
      headers: { 'X-Twilio-Signature': twilioSdk.getExpectedTwilioSignature(TOKEN, signedUrl, params) },
      rawBody: Buffer.from(new URLSearchParams(params).toString()),
    };
  }

  it.each([
    ['as registered', `${HOOK}?messageId=1&b=it's`, `${HOOK}?messageId=1&b=it's`],
    ['signed with the port', 'https://gym.example.com:443/h?a=1', 'https://gym.example.com/h?a=1'],
    ['signed without the port', 'https://gym.example.com/h', 'https://gym.example.com:8443/h'],
    ['plain http with port', 'http://gym.example.com:80/h', 'http://gym.example.com/h'],
    ['signed with an escaped query', 'https://gym.example.com/h?a=it%27s', "https://gym.example.com/h?a=it's"],
  ])('accepts what the SDK signs: %s', async (_name, signedUrl, url) => {
    const request = sdkSigned(signedUrl, url);
    const params = Object.fromEntries(new URLSearchParams(request.rawBody.toString()));
    expect(twilioSdk.validateRequest(TOKEN, String(request.headers['X-Twilio-Signature']), url, params)).toBe(true);
    expect(await provider.parseWebhook(request)).toEqual([
      { type: 'inbound', providerMessageId: params.MessageSid, from: '+15551234567', to: SENDER, body: 'Größe & 5+5=10 ✓' },
    ]);
  });

  it('rejects a missing signature, another address, another token, another account and an unconnected organization', async () => {
    const good = sdkSigned(HOOK);
    const refused = async (request: MessagingWebhookRequest) =>
      expect(provider.parseWebhook(request)).rejects.toBeInstanceOf(WebhookVerificationError);
    await refused({ ...good, headers: {} });
    await refused({ ...good, url: `${HOOK}?messageId=other` });
    await refused(sdkSigned(HOOK, HOOK, { AccountSid: `AC${'e'.repeat(32)}` }));
    saved = { ...saved!, authToken: 'f'.repeat(32) };
    await refused(good);
    saved = undefined;
    await refused(good);
  });
});

describe('webhook events', () => {
  async function report(status: string, code?: number) {
    const result = await provider.send(ORG, INPUT);
    if (result.status !== 'accepted') throw new Error('expected the message to be accepted');
    const events = await provider.parseWebhook(twilio.statusCallback(result.providerMessageId, status, code, 'org-a'));
    for (const event of events) expect(event).toMatchObject({ providerMessageId: result.providerMessageId, messageId: 'msg-1' });
    return events;
  }

  it.each(['accepted', 'queued', 'sending', 'sent'])('ignores the intermediate status %s', async (status) => {
    expect(await report(status)).toEqual([]);
  });

  it('separates a dead number from a failed attempt', async () => {
    expect(await report('delivered')).toMatchObject([{ type: 'delivered' }]);
    expect(await report('undelivered', 30006)).toMatchObject([{ type: 'bounced', permanent: true, detail: expect.stringContaining('landline') }]);
    expect(await report('undelivered', 30005)).toMatchObject([{ type: 'bounced', permanent: false }]);
    expect(await report('undelivered', 30003)).toMatchObject([{ type: 'failed', detail: expect.stringContaining('switched off') }]);
    expect(await report('failed', 21610)).toMatchObject([{ type: 'failed', detail: expect.stringContaining('STOP') }]);
    expect(await report('failed', 39999)).toMatchObject([{ type: 'failed', detail: 'Twilio error 39999' }]);
    expect(await report('failed')).toMatchObject([{ type: 'failed', detail: 'Twilio gave no reason' }]);
    expect(await report('canceled')).toMatchObject([{ type: 'failed', detail: 'The text was canceled in Twilio' }]);
  });

  it('takes the meaning of a reply from Twilio when it gives one', async () => {
    const reply = async (body: string, optOutType?: string, from = INPUT.to) =>
      (await provider.parseWebhook(twilio.inbound(SID, HOOK, { from, to: SENDER, body, optOutType })))[0];
    expect(await reply('Arrêt', 'STOP')).toMatchObject({ keyword: 'stop', body: 'Arrêt' });
    expect(await reply('unstop')).toMatchObject({ keyword: 'start' });
    expect(await reply('')).toEqual({ type: 'inbound', providerMessageId: expect.stringMatching(/^SM/), from: INPUT.to, to: SENDER, body: '' });
    expect(await reply('STOP', undefined, `rcs:${INPUT.to}`)).toMatchObject({ from: INPUT.to, keyword: 'stop' });
  });

  it('counts the pictures that come with a text', async () => {
    const params = { MessageSid: 'MM1', From: INPUT.to, To: SENDER, Body: '', NumMedia: '2' };
    expect(await provider.parseWebhook(twilio.webhook(SID, HOOK, params))).toMatchObject([{ type: 'inbound', body: '', attachments: 2 }]);
  });

  it('ignores a signed request that is no message', async () => {
    expect(await provider.parseWebhook(twilio.webhook(SID, HOOK, { CallSid: 'CA1' }))).toEqual([]);
  });
});
