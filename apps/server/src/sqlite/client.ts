import { AsyncLocalStorage } from 'node:async_hooks';
import type { SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import type { Database, Db, Tx } from '../db/client.js';
import * as schema from '../db/schema.js';
import catalog from './catalog.json' with { type: 'json' };
import { numbered, translate, used } from './dialect.js';
import type { Engine, SqlValue } from './engine.js';
import { clock, isoMicros } from './time.js';

/** Stands in for db/client.ts, with the same interface. Every file that uses the database goes through this one. */
export type { Database, Db, Tx } from '../db/client.js';

/** One unit of work: a transaction, or a statement on its own. */
interface Work {
  org: string | null;
  now: string;
  open: boolean;
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const types = catalog.types as Record<string, Record<string, string>>;
/** What a column holds, by its name alone: for statements that Drizzle did not build. */
const byName = new Map<string, string | null>();
for (const columns of Object.values(types)) {
  for (const [name, type] of Object.entries(columns)) byName.set(name, byName.has(name) && byName.get(name) !== type ? null : type);
}
const fromName = (name: string, value: unknown): unknown => {
  if (value === null) return null;
  const type = byName.get(name);
  if (type === 'bool') return value === 1 || value === true;
  if (type === 'timestamptz') return new Date(value as string);
  if (type?.startsWith('_') || type === 'jsonb') return typeof value === 'string' ? JSON.parse(value) : value;
  return value;
};
const toSqlite = (value: unknown): SqlValue => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return isoMicros(value);
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'string' && TIME.test(value)) return isoMicros(value);
  return value as SqlValue;
};
/** Durable Objects take no more. */
const MOST_PARAMETERS = 100;
const LONGEST_HELD_MS = 2000;

/** Only whoever holds the turn may use the database: SQLite has one connection, so a second user would be inside the first's transaction. */
class Turns {
  private tail: Promise<void> = Promise.resolve();
  waiting = 0;
  async take(): Promise<() => void> {
    let release!: () => void;
    const before = this.tail;
    this.tail = new Promise((resolve) => (release = resolve));
    this.waiting += 1;
    await before;
    this.waiting -= 1;
    return release;
  }
}

export function openDatabase(engine: Engine): Database {
  const turns = new Turns();
  const current = new AsyncLocalStorage<Work>();
  const fresh = (org: string | null): Work => ({ org, now: clock(), open: true });

  function run(work: Work, text: string, values: unknown[]) {
    const seeding = /^\s*select seed_training\(/.test(text);
    if (seeding) {
      seedTraining(values[0] as string);
      return { columns: [], rows: [], changes: 0, decode: [] };
    }
    const { sql, extras, places, decode } = translate(text, work.org !== null);
    let params = [...values.map(toSqlite), ...extras.map((e) => (e === 'org' ? work.org : e === 'now' ? work.now : clock()))].slice(0, places);
    let statement = sql;
    if (params.length > MOST_PARAMETERS) {
      used.set('over 100 parameters', (used.get('over 100 parameters') ?? 0) + 1);
      statement = sql.replace(/'(?:[^']|'')*'|"[^"]*"|\?(\d+)/g, (all, n?: string) => (n ? `(?1 ->> '$[${Number(n) - 1}]')` : all));
      params = [JSON.stringify(params)];
    }
    try {
      return { ...engine.run(statement, params), decode };
    } catch (err) {
      throw numbered(err, statement);
    }
  }

  function seedTraining(gym: string) {
    for (const [table, rows] of Object.entries(catalog.seed as Record<string, Record<string, unknown>[]>)) {
      for (const row of rows) {
        const names = Object.keys(row);
        engine.run(`insert into "${table}" (org_id, ${names.join(', ')}) values (?, ${names.map(() => '?').join(', ')})`, [gym, ...names.map((n) => toSqlite(row[n]))]);
      }
    }
  }

  /** Invoices equal the sum of their lines when a transaction ends. */
  function check() {
    const wrong = engine.run(
      `select i.id from invoices_to_check c join invoices i on i.id = c.id left join invoice_lines l on l.invoice_id = i.id group by i.id
       having i.amount <> coalesce(sum(l.amount), 0) or i.tax_amount <> coalesce(sum(l.tax_amount), 0)`,
      [],
    ).rows;
    if (wrong.length) throw Object.assign(new Error(`invoice ${String(wrong[0]![0])} does not equal the sum of its lines`), { code: '23514' });
    engine.run('delete from invoices_to_check', []);
  }

  const inTransaction = <T>(work: Work, fn: () => Promise<T>): Promise<T> =>
    engine.transaction(async () => {
      const result = await current.run(work, fn);
      check();
      return result;
    });
  /** Wait for a turn and do all of `fn` in it. */
  async function alone<T>(work: Work, fn: () => Promise<T>): Promise<T> {
    const release = await turns.take();
    work.now = clock();
    try {
      return await inTransaction(work, fn);
    } finally {
      work.open = false;
      release();
    }
  }

  const asObjects = ({ columns, rows, decode }: ReturnType<typeof run>) =>
    rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, decode[i] === 'json' ? parse(row[i]) : decode[i] === 'bool' ? truth(row[i]) : fromName(c, row[i])])));
  const parse = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
  const truth = (v: unknown) => (v === null ? null : v === 1);

  /** Drizzle on one unit of work, or with none on whatever transaction the caller is in, or else a turn of its own. */
  function handle(fixed: Work | null): Db {
    const statement = async <T>(fn: (work: Work) => T): Promise<T> => {
      if (fixed) {
        if (!fixed.open) throw new Error('This transaction has ended');
        return fn(fixed);
      }
      const around = current.getStore();
      if (around?.open) {
        // PostgreSQL would use a second connection, outside the transaction.
        used.set('system query inside a transaction', (used.get('system query inside a transaction') ?? 0) + 1);
        return fn({ ...around, org: null });
      }
      const own = fresh(null);
      return alone(own, async () => fn(own));
    };
    const db = drizzle(
      (text, params) =>
        statement((work) => {
          const answer = run(work, text, params);
          const rows = answer.rows.map((row) => row.map((v, i) => (answer.decode[i] === 'json' ? parse(v) : answer.decode[i] === 'bool' ? truth(v) : v)));
          return { rows, rowCount: answer.changes };
        }),
      { schema },
    );
    /** SQLite has no "distinct on": keep the first row of each key as they come. */
    const firstOf = (query: object, keys: string[]): unknown =>
      new Proxy(query, {
        get(target, name) {
          const value = Reflect.get(target, name);
          if (name === 'then') {
            return (resolve: (rows: unknown) => unknown, reject: (err: unknown) => unknown) =>
              (value as typeof Promise.prototype.then).call(target, (rows: Record<string, unknown>[]) => {
                const seen = new Set<string>();
                return rows.flatMap((row) => {
                  const key = JSON.stringify(keys.map((k) => row[k]));
                  if (seen.has(key)) return [];
                  seen.add(key);
                  return [Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)))];
                });
              }).then(resolve, reject);
          }
          return typeof value === 'function' ? (...args: unknown[]) => firstOf(value.apply(target, args), keys) : value;
        },
      });
    const dialect = (db as unknown as { dialect: { sqlToQuery(q: SQL): { sql: string; params: unknown[] } } }).dialect;
    return Object.assign(db, {
      selectDistinctOn: (on: unknown[], fields: object) => {
        used.set('distinct on', (used.get('distinct on') ?? 0) + 1);
        const keys = Object.fromEntries(on.map((column, i) => [`_key${i}`, column]));
        return firstOf(db.select({ ...fields, ...keys } as never), Object.keys(keys));
      },
      execute: (query: SQL) =>
        statement((work) => {
          const { sql, params } = dialect.sqlToQuery(query);
          const answer = run(work, sql, params);
          return { rows: asObjects(answer), rowCount: answer.changes };
        }),
      transaction: async (fn: (tx: Tx) => Promise<unknown>) => {
        if (fixed) return engine.transaction(() => fn(handle(fixed) as unknown as Tx));
        const work = fresh(null);
        return alone(work, () => fn(handle(work) as unknown as Tx));
      },
    }) as unknown as Db;
  }

  const query = async (work: Work | null, text: string, values: unknown[] = []) => {
    // What tests ask PostgreSQL to see that somebody waits for a lock: here, that somebody waits for a turn.
    if (text.includes('pg_backend_pid()')) return { rows: [{ pid: 1 }], rowCount: 1 };
    if (/^lock table/.test(text)) return { rows: [], rowCount: 0 };
    if (text.includes('pg_blocking_pids') || text.includes("wait_event_type = 'Lock'")) return { rows: Array.from({ length: turns.waiting }, () => ({})), rowCount: turns.waiting };
    const go = (w: Work) => {
      const answer = run(w, text, values);
      return { rows: asObjects(answer), rowCount: answer.changes };
    };
    if (work) return go(work);
    const own = fresh(null);
    return alone(own, async () => go(own));
  };
  /** A connection as the tests use one, to hold a transaction open. */
  async function connect() {
    let work: Work | undefined;
    let end: ((err?: Error) => void) | undefined;
    let ended: Promise<unknown> = Promise.resolve();
    return {
      async query(text: string, values?: unknown[]) {
        if (text === 'begin') {
          const own = fresh(null);
          await new Promise<void>((started, failed) => {
            ended = alone(own, () => {
              started();
              return new Promise<void>((resolve, reject) => {
                // A test that waits for others while it holds the only turn would wait for ever.
                const limit = setTimeout(() => reject(new Error('Held the database for too long')), LONGEST_HELD_MS);
                end = (err) => {
                  clearTimeout(limit);
                  if (err) reject(err);
                  else resolve();
                };
              });
            });
            ended.catch(failed);
          });
          work = own;
        } else if (text === 'commit' || text === 'rollback') {
          end?.(text === 'rollback' ? new Error('rolled back') : undefined);
          const failed = await ended.then(() => null, (err: Error) => err);
          if (text === 'commit' && failed) throw failed;
          [work, end] = [undefined, undefined];
        } else return query(work ?? null, text, values);
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
  }

  return {
    pool: { query: (text: string, values?: unknown[]) => query(null, text, values), connect, waiting: () => turns.waiting } as unknown as Database['pool'],
    system: handle(null),
    withOrg: (orgId, fn) => {
      const work = fresh(orgId);
      return alone(work, () => fn(handle(work) as unknown as Tx));
    },
    close: async () => engine.close(),
  };
}
