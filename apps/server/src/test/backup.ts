import type { Harness } from './harness.js';

/** Copy the whole database. What it returns puts everything back as it was, as `pg_restore` does. */
export async function backUp(h: Harness): Promise<() => Promise<void>> {
  const { pool } = h.db;
  const { rows } = await pool.query("select tablename as name from pg_tables where schemaname = 'public'");
  const tables = (rows as Array<{ name: string }>).map(({ name }) => name);
  await pool.query(['drop schema if exists backup cascade', 'create schema backup', ...tables.map((t) => `create table backup.${t} as table public.${t}`)].join(';'));
  return async () => {
    // Sent as one query, so all or nothing. Triggers and references are for rows that are written one by one.
    await pool.query(
      [
        'set local session_replication_role = replica',
        `truncate ${tables.map((t) => `public.${t}`).join(', ')}`,
        ...tables.map((t) => `insert into public.${t} overriding system value select * from backup.${t}`),
      ].join(';'),
    );
  };
}
