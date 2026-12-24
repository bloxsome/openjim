import pg from 'pg';
import { migrate } from '../db/migrate.js';

export const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5432/openjim_test';

const main = decodeURIComponent(new URL(DATABASE_URL).pathname.slice(1));
const template = `${main}__template`;
/** What the databases of test files are called, so that those of a stopped run can be found and dropped. */
const copies = `${main}__run_`;
const urlOf = (name: string) => Object.assign(new URL(DATABASE_URL), { pathname: `/${name}` }).toString();

async function asAdmin<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Vitest's global setup: one database with the migrations applied, which every test file gets a copy of. */
export default async function setup(): Promise<() => Promise<void>> {
  await asAdmin(async (client) => {
    const { rows } = await client.query<{ datname: string }>('select datname from pg_database where starts_with(datname, $1)', [copies]);
    for (const name of [template, ...rows.map((r) => r.datname)]) await client.query(`drop database if exists ${pg.escapeIdentifier(name)} with (force)`);
    await client.query(`create database ${pg.escapeIdentifier(template)}`);
  });
  await migrate(urlOf(template));
  return () => asAdmin(async (client) => void (await client.query(`drop database if exists ${pg.escapeIdentifier(template)} with (force)`)));
}

export interface TestDatabase {
  url: string;
  drop(): Promise<void>;
}

/**
 * A database of its own for one test file: jobs work through what is due at every gym,
 * so files that shared one would take up each other's work. `empty` has no tables yet.
 */
export async function createTestDatabase({ empty = false } = {}): Promise<TestDatabase> {
  const name = `${copies}${process.pid}_${Date.now().toString(36)}_${++counter}`;
  const quoted = pg.escapeIdentifier(name);
  await asAdmin((client) => client.query(`create database ${quoted}${empty ? '' : ` template ${pg.escapeIdentifier(template)}`}`));
  const drop = () =>
    asAdmin(async (client) => {
      // A closed pool's connections take a moment to end, and one that is cut off instead fails the test run.
      for (let tries = 0; tries < 100; tries++) {
        const { rows } = await client.query('select 1 from pg_stat_activity where datname = $1', [name]);
        if (!rows.length) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await client.query(`drop database ${quoted} with (force)`);
    });
  return { url: urlOf(name), drop };
}

let counter = 0;
