import { loadConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { createServer } from './setup.js';
import type { Worker } from './worker.js';

const config = loadConfig();
await migrate(config.databaseUrl, (msg) => console.log(`[migrate] ${msg}`));
const { app, db, startWorker } = await createServer(config);

let worker: Worker | undefined;
if (config.role !== 'api') {
  worker = await startWorker();
  app.log.info('worker started');
}

if (config.role !== 'worker') {
  await app.listen({ host: config.host, port: config.port });
}

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await worker?.stop();
  await db.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
