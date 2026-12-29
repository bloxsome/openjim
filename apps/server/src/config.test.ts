import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const DATABASE_URL = 'postgres://localhost/openjim';

describe('configuration', () => {
  it('names every setting that is missing or wrong', () => {
    const load = () => loadConfig({ PORT: 'eighty', ROLE: 'boss', PUBLIC_API_URL: 'gym.example' });
    for (const name of ['DATABASE_URL', 'PORT', 'ROLE', 'PUBLIC_API_URL']) expect(load).toThrow(name);
  });

  it('treats empty values as not set, as docker compose passes them', () => {
    const config = loadConfig({ DATABASE_URL, PORT: '', PUBLIC_WEB_URL: '', SECRETS_KEY: '', SYSTEM_SENDER_ALLOWS_MARKETING: '' });
    expect(config).toMatchObject({ port: 4000, publicWebUrl: 'http://localhost:3000', secretsKey: undefined });
  });

  it('believes no proxy about a caller’s address until told how many or which', () => {
    const trust = (TRUST_PROXY?: string) => loadConfig({ DATABASE_URL, ...(TRUST_PROXY === undefined ? {} : { TRUST_PROXY }) }).trustProxy;
    expect([trust(), trust(''), trust('2'), trust('10.0.0.1,172.16.0.0/12')]).toEqual([false, false, 2, '10.0.0.1,172.16.0.0/12']);
  });

  it('derives public addresses, without a slash at the end', () => {
    const NODE_ENV = 'production';
    expect(loadConfig({ DATABASE_URL, NODE_ENV, PORT: '4100', WEB_ORIGINS: ' https://gym.example , https://admin.gym.example' })).toMatchObject({
      webOrigins: ['https://gym.example', 'https://admin.gym.example'],
      publicWebUrl: 'https://gym.example',
      publicApiUrl: 'http://localhost:4100',
    });
    expect(loadConfig({ DATABASE_URL, NODE_ENV, PUBLIC_API_URL: 'https://api.gym.example/', PUBLIC_WEB_URL: 'https://gym.example//' })).toMatchObject({
      publicApiUrl: 'https://api.gym.example',
      publicWebUrl: 'https://gym.example',
    });
  });

  it('lets nobody set up a second gym in production until told to', () => {
    const open = (env: object) => loadConfig({ DATABASE_URL, ...env }).openRegistration;
    expect([open({}), open({ REGISTRATION: 'first-gym' })]).toEqual([true, false]);
    expect([open({ NODE_ENV: 'production' }), open({ NODE_ENV: 'production', REGISTRATION: 'open' })]).toEqual([false, true]);
    expect(() => open({ REGISTRATION: 'yes' })).toThrow('REGISTRATION');
  });

  it('limits what each gym sends through the server where anyone can set one up', () => {
    const limit = (env: object) => loadConfig({ DATABASE_URL, NODE_ENV: 'production', ...env }).systemSender.dailyLimit;
    expect([limit({}), limit({ REGISTRATION: 'open' }), limit({ NODE_ENV: 'development' })]).toEqual([null, 200, null]);
    expect([limit({ SYSTEM_SENDER_DAILY_LIMIT: '50' }), limit({ REGISTRATION: 'open', SYSTEM_SENDER_DAILY_LIMIT: '0' })]).toEqual([50, 0]);
    expect(() => limit({ SYSTEM_SENDER_DAILY_LIMIT: '-1' })).toThrow('SYSTEM_SENDER_DAILY_LIMIT');
  });

  it('sends through nobody and allows no marketing in production until told to', () => {
    const NODE_ENV = 'production';
    expect(loadConfig({ DATABASE_URL }).systemSender).toMatchObject({ emailProvider: 'fake-email', smsProvider: 'fake-sms', allowsMarketing: true });
    expect(loadConfig({ DATABASE_URL, NODE_ENV }).systemSender).toMatchObject({
      emailProvider: undefined,
      emailFrom: undefined,
      smsProvider: undefined,
      allowsMarketing: false,
    });
    expect(loadConfig({ DATABASE_URL, NODE_ENV, SYSTEM_SENDER_ALLOWS_MARKETING: 'true' }).systemSender.allowsMarketing).toBe(true);
    expect(loadConfig({ DATABASE_URL, SYSTEM_SENDER_ALLOWS_MARKETING: 'false' }).systemSender.allowsMarketing).toBe(false);
  });

  it.each<[string, Record<string, string>, string[]]>([
    ['email', { SYSTEM_EMAIL_PROVIDER: 'resend' }, ['SYSTEM_EMAIL_FROM', 'RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET']],
    ['SMS', { SYSTEM_SMS_PROVIDER: 'twilio' }, ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_SENDER']],
  ])('names what the chosen %s sender still needs, in development too', (_, chosen, needed) => {
    const complete: Record<string, string> = { DATABASE_URL, ...chosen, ...Object.fromEntries(needed.map((name) => [name, 'x'])) };
    for (const NODE_ENV of ['', 'development', 'production']) {
      expect(() => loadConfig({ ...complete, NODE_ENV })).not.toThrow();
      for (const name of needed) expect(() => loadConfig({ ...complete, NODE_ENV, [name]: '' })).toThrow(`at ${name}`);
    }
  });

  it('takes answers to email in only where a sender can receive them', () => {
    const reply = (SYSTEM_EMAIL_REPLY_DOMAIN: string, env: object = {}) => loadConfig({ DATABASE_URL, SYSTEM_EMAIL_REPLY_DOMAIN, ...env });
    expect(() => reply('replies.gym.example')).not.toThrow();
    expect(() => reply('replies.gym.example', { NODE_ENV: 'production' })).toThrow('at SYSTEM_EMAIL_PROVIDER');
    expect(() => reply('hello@gym.example')).toThrow('at SYSTEM_EMAIL_REPLY_DOMAIN');
  });

  it('wants to be told whether a server with a public address is a real one', () => {
    const addresses: Array<Record<string, string>> = [
      { WEB_ORIGINS: 'http://localhost:3000, https://gym.example' },
      { PUBLIC_WEB_URL: 'https://gym.example' },
      { PUBLIC_API_URL: 'http://192.168.1.20:4000' },
    ];
    for (const address of addresses) {
      expect(() => loadConfig({ DATABASE_URL, ...address })).toThrow('at NODE_ENV');
      for (const NODE_ENV of ['development', 'production']) expect(loadConfig({ DATABASE_URL, NODE_ENV, ...address }).env).toBe(NODE_ENV);
    }
    const local = { WEB_ORIGINS: 'http://localhost:3000,http://127.0.0.1:8081', PUBLIC_API_URL: 'http://[::1]:4000' };
    expect(loadConfig({ DATABASE_URL, ...local }).env).toBe('development');
  });
});
