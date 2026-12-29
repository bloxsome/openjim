import type { PushInput } from '@openjim/provider-kit';
import { beforeEach, describe, expect, it } from 'vitest';
import { ExpoPushProvider } from './provider.js';
import { FakeExpo } from './testing/index.js';

const phone = (name: string) => `ExponentPushToken[${name}]`;
const input = (token: string, extra: Partial<PushInput> = {}): PushInput => ({ messageId: 'm1', token, title: 'Class canceled', body: 'CrossFit', data: { to: 'bookings' }, urgent: false, ...extra });

let expo: FakeExpo;
let provider: ExpoPushProvider;
beforeEach(() => {
  expo = new FakeExpo();
  provider = new ExpoPushProvider({ fetch: expo.fetch });
});

const failing = (details: object, cause: Error = new Error('failed')) => () => {
  throw new TypeError('fetch failed', { cause: Object.assign(cause, details) });
};

describe('sending', () => {
  it('says how urgent it is, until when, and which one it is', async () => {
    await provider.send([input(phone('a'), { urgent: true, expiresAt: new Date('2030-01-01T10:00:00.900Z') }), input(phone('b'), { messageId: 'm2' })]);
    expect(expo.arrived).toEqual([
      { to: phone('a'), title: 'Class canceled', body: 'CrossFit', data: { to: 'bookings' }, sound: 'default', channelId: 'default', priority: 'high', expiration: 1893492000, collapseId: 'm1', tag: 'm1' },
      { to: phone('b'), title: 'Class canceled', body: 'CrossFit', data: { to: 'bookings' }, sound: 'default', channelId: 'default', priority: 'default', collapseId: 'm2', tag: 'm2' },
    ]);
  });

  it('keeps to a hundred in one request, and a lost one says nothing about the others', async () => {
    const phones = Array.from({ length: 205 }, (_, i) => phone(`p${i}`));
    expo.lost.add(phones[150]!);
    const results = await provider.send(phones.map((p) => input(p)));
    expect(expo.requests.map((r) => r.count)).toEqual([100, 100, 5]);
    expect(results.map((r) => r.status)).toEqual(phones.map((_, i) => (i >= 100 && i < 200 ? 'unknown' : 'accepted')));
  });

  it('sends the phones of each publisher’s app in a request of their own', async () => {
    const phones = ['a', 'b', 'c', 'd'].map(phone);
    expo.projects.set(phones[1]!, '@other/app').set(phones[3]!, '@other/app');
    const results = await provider.send(phones.map((p) => input(p)));
    expect(results.every((r) => r.status === 'accepted')).toBe(true);
    expect(expo.requests.map((r) => r.count)).toEqual([4, 2, 2]);
    // The ticket belongs to the right phone although they went out in another order.
    expo.receiptErrors.set(phones[1]!, 'DeviceNotRegistered');
    const ids = results.map((r) => (r.status === 'accepted' ? r.receiptId : ''));
    const receipts = await provider.receipts(ids);
    expect(ids.map((id) => receipts.get(id)?.status)).toEqual(['delivered', 'rejected', 'delivered', 'delivered']);
  });

  it('does not let one that Expo cannot read spoil the rest', async () => {
    const phones = Array.from({ length: 9 }, (_, i) => phone(`p${i}`));
    expo.invalid.add(phones[4]!);
    const results = await provider.send(phones.map((p) => input(p)));
    expect(results.map((r) => r.status)).toEqual(phones.map((_, i) => (i === 4 ? 'rejected' : 'accepted')));
    expect(expo.arrived).toHaveLength(8);
  });

  it.each([
    ['DeviceNotRegistered', 'device_gone', false],
    ['InvalidCredentials', 'sender_not_ready', false],
    ['MismatchSenderId', 'sender_not_ready', false],
    ['MessageTooBig', 'content_rejected', false],
    ['MessageRateExceeded', 'rate_limited', true],
    ['ExpoError', 'unavailable', true],
    ['ProviderError', 'unavailable', true],
    ['DeveloperError', 'unknown', false],
  ])('understands %s', async (error, reason, retryable) => {
    expo.ticketErrors.set(phone('a'), error);
    const [result] = await provider.send([input(phone('a'))]);
    expect(result).toMatchObject({ status: 'rejected', reason, retryable });
    expect(JSON.stringify(result)).not.toContain('ExponentPushToken');
  });

  it.each<[string, () => Response, object]>([
    ['too many requests', () => new Response('{"errors":[{"code":"TOO_MANY_REQUESTS"}]}', { status: 429 }), { reason: 'rate_limited', retryable: true }],
    ['a gateway’s error page', () => new Response('<html>', { status: 502 }), { reason: 'unavailable', retryable: true }],
    ['a wrong access token', () => new Response('{"errors":[{"code":"UNAUTHORIZED"}]}', { status: 401 }), { reason: 'unauthorized', retryable: false }],
    ['a redirect', () => new Response(null, { status: 302 }), { reason: 'unknown', retryable: false }],
    ['errors in a success', () => new Response('{"errors":[{"code":"SOMETHING"}]}'), { reason: 'unknown', retryable: false }],
    ['no connection', failing({ syscall: 'connect', code: 'ECONNREFUSED' }), { reason: 'unavailable', retryable: true }],
    ['an unknown host at every address', failing({}, new AggregateError([Object.assign(new Error(), { syscall: 'connect' })])), { reason: 'unavailable', retryable: true }],
    ['a success nobody can read', () => new Response('<html>'), { status: 'unknown' }],
    ['fewer tickets than notifications', () => new Response('{"data":[]}'), { status: 'unknown' }],
    ['a connection lost while waiting', failing({ syscall: 'read', code: 'ECONNRESET' }), { status: 'unknown' }],
    ['a failure without a cause', () => { throw new Error('aborted'); }, { status: 'unknown' }],
  ])('says after %s whether to try again', async (_what, answer, expected) => {
    expo.next.push(answer);
    expect(await provider.send([input(phone('a'))])).toEqual([expect.objectContaining(expected)]);
  });

  it('sends the access token when there is one', async () => {
    expo.accessToken = 'secret';
    expect(await provider.send([input(phone('a'))])).toEqual([expect.objectContaining({ reason: 'unauthorized' })]);
    const allowed = new ExpoPushProvider({ fetch: expo.fetch, accessToken: 'secret' });
    expect(await allowed.send([input(phone('a'))])).toEqual([expect.objectContaining({ status: 'accepted' })]);
  });
});

describe('receipts', () => {
  it('asks for at most 300 at once and leaves out what is not known yet', async () => {
    const results = await provider.send(Array.from({ length: 310 }, (_, i) => input(phone(`p${i}`))));
    const ids = results.flatMap((r) => (r.status === 'accepted' ? [r.receiptId] : []));
    expo.requests.length = 0;
    const receipts = await provider.receipts([...ids, 'not-yet']);
    expect(expo.requests.map((r) => r.count)).toEqual([300, 11]);
    expect(receipts.size).toBe(310);
  });

  it('throws when Expo cannot say', async () => {
    expo.next.push(() => new Response('<html>', { status: 503 }));
    await expect(provider.receipts(['a'])).rejects.toThrow('503');
    expo.next.push(() => new Response('{"errors":[{"code":"SOMETHING"}]}'));
    await expect(provider.receipts(['a'])).rejects.toThrow('receipts');
  });
});

it('knows its tokens by their form', () => {
  expect(provider.isToken('ExpoPushToken[abc-DEF_1]')).toBe(true);
  for (const other of ['ExponentPushToken[]', 'ExponentPushToken[a b]', 'xExponentPushToken[a]', 'FakePush[a]']) expect(provider.isToken(other)).toBe(false);
});
