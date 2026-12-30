import type { Engine, SqlValue } from './engine.js';

/** The part of a Durable Object's storage this needs. */
export interface DurableStorage {
  sql: { exec(sql: string, ...params: SqlValue[]): { columnNames: string[]; raw(): Iterable<unknown[]>; rowsRead: number; rowsWritten: number } };
  transaction<T>(work: () => Promise<T>): Promise<T>;
}

/** Rows as Cloudflare counts and charges for them. */
export const usage = { statements: 0, read: 0, written: 0 };

/** SQLite in a Durable Object: what Cloudflare would use. It refuses "begin" and "savepoint" and has its own transactions. */
export function durableEngine(storage: DurableStorage): Engine {
  return {
    run(sql, params) {
      const cursor = storage.sql.exec(sql, ...params);
      const rows = [...cursor.raw()];
      usage.statements += 1;
      usage.read += cursor.rowsRead;
      usage.written += cursor.rowsWritten;
      const columns = cursor.columnNames;
      const changes = columns.length ? rows.length : Number([...storage.sql.exec('select changes()').raw()][0]![0]);
      return { columns, rows, changes };
    },
    // It takes at most 100 kB at a time.
    script(sql) {
      for (const statement of sql.split(/;\n(?=\s*(?:create|--))/)) if (statement.replace(/--.*/g, '').trim()) storage.sql.exec(statement);
    },
    transaction: (work) => storage.transaction(work),
    close: () => {},
  };
}
