import { FakeEmailProvider, FakePushProvider, FakeSmsProvider, MessagingRegistry, PaymentProviderRegistry } from '@openjim/provider-kit';
import { expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { loadConfig } from '../../config.js';
import { createDatabase } from '../../db/client.js';
import { DATABASE_URL } from '../../test/databases.js';

async function outbox(env: Record<string, string>) {
  const db = createDatabase(DATABASE_URL);
  const email = new FakeEmailProvider();
  const sms = new FakeSmsProvider();
  const account = { orgId: null };
  await email.send(account, {
    messageId: 'm1',
    from: { address: 'desk@gym.example' },
    to: { address: 'mia@example.com' },
    subject: 'Hi <script>alert(1)</script>',
    text: 'Hi',
    html: '<p class="x">Hi</p>',
  });
  await sms.send(account, { messageId: 'm2', to: '+15550101234', webhookUrl: '', body: 'See you <b>soon</b>' });
  const push = new FakePushProvider();
  await push.send([{ messageId: 'm3', token: 'FakePush[mia]', title: 'You are in', body: 'At <i>six</i>', data: { to: 'bookings' }, urgent: false }]);
  const config = loadConfig({ NODE_ENV: 'development', DATABASE_URL, LOG_LEVEL: 'silent', ...env });
  const app = await buildApp({ config, db, payments: new PaymentProviderRegistry(), messaging: new MessagingRegistry().register(email).register(sms).register(push) });
  const res = await app.inject({ url: '/v1/dev/outbox' });
  await app.close();
  await db.close();
  return res;
}

it('shows what development providers sent, as text', async () => {
  const { body, statusCode } = await outbox({});
  expect(statusCode).toBe(200);
  expect(body).toContain('mia@example.com');
  expect(body).toContain('Hi &lt;script&gt;');
  expect(body).toContain('See you &lt;b&gt;soon');
  expect(body).toContain('At &lt;i&gt;six');
  expect(body).not.toContain('<script>');
});

// It lists password reset links, so one public address is enough to leave it out.
it.each<Record<string, string>>([
  { NODE_ENV: 'production' },
  { NODE_ENV: 'test' },
  { PUBLIC_API_URL: 'https://api.gym.example' },
  { PUBLIC_WEB_URL: 'https://gym.example' },
  { WEB_ORIGINS: 'http://localhost:3000,https://gym.example' },
])('does not exist with %o', async (env) => {
  expect((await outbox(env)).statusCode).toBe(404);
});
