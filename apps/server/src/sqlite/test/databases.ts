/** Stands in for test/databases.ts: every test file gets a new SQLite database in a file. */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../../db/client.js';
import { openDatabase } from '../client.js';
import { nodeEngine } from '../node.js';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

export async function createTestDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'openjim-sqlite-'));
  const path = join(dir, 'openjim.db');
  const engine = nodeEngine(path);
  engine.script(read('schema.sql'));
  engine.script(read('triggers.sql'));
  engine.close();
  return { url: `file://${path}`, drop: () => rm(dir, { recursive: true, force: true }) };
}

const open = new Map<string, { db: Database; users: number }>();
/** Stands in for createDatabase of db/client.ts. Two servers of one test share the database's one connection. */
export function createDatabase(url: string): Database {
  let entry = open.get(url);
  if (!entry) open.set(url, (entry = { db: openDatabase(nodeEngine(new URL(url).pathname)), users: 0 }));
  const { db } = entry;
  entry.users += 1;
  return {
    ...db,
    close: async () => {
      if (--entry.users) return;
      open.delete(url);
      await db.close();
    },
  };
}
