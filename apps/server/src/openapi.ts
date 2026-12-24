/**
 * Write the OpenAPI document to packages/api-client/openapi.json.
 * Building the routes needs no database connection, so this runs anywhere.
 */
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PaymentProviderRegistry } from '@openjim/provider-kit';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db/client.js';

const config = loadConfig({ ...process.env, NODE_ENV: 'test', DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://unused@localhost/unused' });
const db = createDatabase(config.databaseUrl);
const app = await buildApp({ config, db, payments: new PaymentProviderRegistry() });
await app.ready();

const out = join(dirname(fileURLToPath(import.meta.url)), '../../../packages/api-client/openapi.json');
await writeFile(out, `${JSON.stringify(app.swagger(), null, 2)}\n`);
await app.close();
await db.close();
console.log(`wrote ${out}`);
