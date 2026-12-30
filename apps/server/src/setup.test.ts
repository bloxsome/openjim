import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { createServer, type Server } from './setup.js';
import { createTestDatabase, type TestDatabase } from './test/databases.js';

let database: TestDatabase;
beforeAll(async () => void (database = await createTestDatabase()));
afterAll(() => database.drop());

const settings = (more: Record<string, string>) => loadConfig({ NODE_ENV: 'development', DATABASE_URL: database.url, ...more });

it('puts the server together, with its log wherever it is wanted', async () => {
  const lines: string[] = [];
  const server: Server = await createServer(settings({}), { write: (line) => lines.push(line) });
  try {
    expect((await server.app.inject('/health')).json()).toEqual({ status: 'ok' });
    expect(lines.join('')).toContain('/health');
    const worker = await server.startWorker();
    await expect.poll(async () => (await worker.settle()).busy, { timeout: 30_000 }).toBe(false);
    await worker.stop();
  } finally {
    await server.app.close();
    await server.db.close();
  }
}, 60_000);

it('does not start with a sender that it does not have', async () => {
  await expect(createServer(settings({ SYSTEM_EMAIL_PROVIDER: 'pigeon' }))).rejects.toThrow('SYSTEM_EMAIL_PROVIDER: "pigeon" is not a provider this server has');
});
