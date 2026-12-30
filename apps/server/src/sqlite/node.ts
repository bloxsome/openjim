import { DatabaseSync } from 'node:sqlite';
import type { Engine } from './engine.js';

/** SQLite in a file, or in memory: what Docker would use. */
export function nodeEngine(path: string): Engine {
  const db = new DatabaseSync(path);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on');
  let depth = 0;
  return {
    run(sql, params) {
      const statement = db.prepare(sql);
      statement.setReturnArrays(true);
      const columns = statement.columns().map((c) => c.name);
      if (columns.length) {
        const rows = statement.all(...params) as unknown as unknown[][];
        return { columns, rows, changes: rows.length };
      }
      return { columns, rows: [], changes: Number(statement.run(...params).changes) };
    },
    script: (sql) => db.exec(sql),
    async transaction(work) {
      const name = `level${depth}`;
      db.exec(depth ? `savepoint ${name}` : 'begin immediate');
      depth += 1;
      try {
        const result = await work();
        db.exec(depth > 1 ? `release ${name}` : 'commit');
        return result;
      } catch (err) {
        db.exec(depth > 1 ? `rollback to ${name}; release ${name}` : 'rollback');
        throw err;
      } finally {
        depth -= 1;
      }
    },
    close: () => db.close(),
  };
}
