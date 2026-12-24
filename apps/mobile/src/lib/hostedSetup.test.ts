import type { ApiClient } from '@openjim/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaymentMethod } from './api';

const stored = new Map<string, string>();
vi.mock('./storage', () => ({
  storage: {
    get: async (key: string) => stored.get(key) ?? null,
    set: async (key: string, value: string) => void stored.set(key, value),
    remove: async (key: string) => void stored.delete(key),
  },
}));

const WHO = { userId: 'u1', orgId: 'g1' };
const SETUP = { ...WHO, origin: { screen: 'plan', planId: 'p1' } as const, knownIds: ['old'] };
const method = (id: string) => ({ id }) as PaymentMethod;

/** The module as the app finds it after being started; what it had in memory is gone, storage is not. */
const startApp = async () => {
  vi.resetModules();
  return import('./hostedSetup');
};
/** An API whose sync answers with these methods, or cannot be reached. */
const apiWith = (methods: PaymentMethod[] | Error) => {
  const POST = vi.fn(async () => {
    if (methods instanceof Error) throw methods;
    return { data: methods, response: new Response(null, { status: 200 }) };
  });
  return { POST, client: { POST } as unknown as ApiClient };
};

let app: Awaited<ReturnType<typeof startApp>>;
beforeEach(async () => {
  stored.clear();
  vi.useRealTimers();
  app = await startApp();
});

describe('coming back from a provider’s form', () => {
  it('picks up the new method once, however many ways the member comes back at the same time', async () => {
    await app.beginHostedSetup(SETUP);
    const api = apiWith([method('old'), method('new')]);
    const outcomes = await Promise.all((['foreground', 'done', 'refresh'] as const).map((hint) => app.finishHostedSetup(api.client, WHO, hint)));
    expect(outcomes).toEqual([expect.objectContaining({ kind: 'saved', method: method('new'), origin: SETUP.origin }), null, null]);
    expect(api.POST).toHaveBeenCalledTimes(1);
    expect(stored.size).toBe(0);
  });

  it('tells apart a form that was completed, canceled or is still open when nothing new was saved', async () => {
    const api = apiWith([method('old')]);
    for (const [hint, kind, waiting] of [['done', 'none', false], ['canceled', 'canceled', false], ['refresh', 'not_yet', true], ['foreground', undefined, true]] as const) {
      await app.beginHostedSetup(SETUP);
      expect((await app.finishHostedSetup(api.client, WHO, hint))?.kind).toBe(kind);
      expect(stored.size).toBe(waiting ? 1 : 0);
    }
  });

  it('can be tried again after the server could not be reached', async () => {
    await app.beginHostedSetup(SETUP);
    expect(await app.finishHostedSetup(apiWith(new TypeError('offline')).client, WHO, 'done')).toMatchObject({ kind: 'error' });
    expect(await app.finishHostedSetup(apiWith([method('new')]).client, WHO, 'refresh')).toMatchObject({ kind: 'saved' });
  });

  it('goes on after the app was closed meanwhile', async () => {
    await app.beginHostedSetup(SETUP);
    app = await startApp();
    await app.loadHostedSetup();
    expect([app.takeRestoredSetup(), app.takeRestoredSetup()]).toEqual([true, false]);
    expect(await app.finishHostedSetup(apiWith([method('old'), method('new')]).client, WHO, 'foreground')).toMatchObject({ kind: 'saved' });
  });

  it('never hands one account’s setup to another, and waits for the gym it belongs to', async () => {
    const api = apiWith([method('new')]);
    await app.beginHostedSetup(SETUP);
    expect(await app.finishHostedSetup(api.client, { ...WHO, orgId: 'g2' }, 'done')).toBeNull();
    expect(stored.size).toBe(1);
    expect(await app.finishHostedSetup(api.client, { ...WHO, userId: 'u2' }, 'done')).toBeNull();
    expect(stored.size).toBe(0);
    expect(api.POST).not.toHaveBeenCalled();
  });

  it('forgets a setup after a day, and ignores storage it cannot read', async () => {
    await app.beginHostedSetup(SETUP);
    const [key, value] = [...stored][0]!;
    vi.useFakeTimers({ now: Date.now() + 24 * 3_600_000, toFake: ['Date'] });
    app = await startApp();
    await app.loadHostedSetup();
    expect([app.takeRestoredSetup(), stored.size]).toEqual([false, 0]);
    vi.useRealTimers();
    for (const broken of ['{', '{}', JSON.stringify({ ...JSON.parse(value), knownIds: [1] })]) {
      stored.set(key, broken);
      app = await startApp();
      await app.loadHostedSetup();
      expect(app.takeRestoredSetup()).toBe(false);
    }
  });
});

it('opens only web pages over TLS', () => {
  expect(app.isSafeHostedUrl('https://pay.example/form?x=1')).toBe(true);
  for (const url of [undefined, 'http://pay.example', 'javascript:alert(1)', 'openjim://x', 'https://user@pay.example', 'https://pay.example\\@evil.example', 'https:///x', 'https://a b'])
    expect(app.isSafeHostedUrl(url)).toBe(false);
});

it('opens the gym’s own web app without TLS too, and still nothing but web pages', () => {
  expect(app.isWebPage('http://192.168.1.10:3000/member?gym=g1')).toBe(true);
  for (const url of [null, 'javascript:alert(1)', 'openjim://x', 'http://user@gym.example', '//gym.example']) expect(app.isWebPage(url)).toBe(false);
});
