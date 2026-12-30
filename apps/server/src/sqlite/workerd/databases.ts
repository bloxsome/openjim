/** Stands in for test/databases.ts and createDatabase: the database is the one of the Durable Object the test runs in. */
import type { Database } from '../../db/client.js';
import { openDatabase } from '../client.js';
import { durableEngine, type DurableStorage } from '../durable.js';
import schema from '../schema.sql';
import triggers from '../triggers.sql';

let storage: DurableStorage;
let db: Database | undefined;
export function setStorage(of: DurableStorage) {
  storage = of;
}
export const createTestDatabase = async () => ({ url: 'file:///durable-object', drop: async () => {} });
export function createDatabase(): Database {
  if (!db) {
    const engine = durableEngine(storage);
    engine.script(schema);
    engine.script(triggers);
    db = openDatabase(engine);
  }
  return { ...db, close: async () => {} };
}
