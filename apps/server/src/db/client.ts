import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export type Db = NodePgDatabase;
/** A transaction handle; has the same query API as Db. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface Database {
  pool: pg.Pool;
  /**
   * System access: runs as the table owner and is NOT restricted by row-level
   * security. Use only for identity (login, sessions), cross-tenant jobs and
   * creating an organization. Request handlers should use withOrg.
   */
  system: Db;
  /**
   * Run `fn` in a transaction confined to one organization. The transaction
   * drops to the openjim_app role, so row-level security hides every other
   * tenant's rows even if a query forgets its org filter.
   */
  withOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createDatabase(databaseUrl: string, log: { error(obj: object, msg: string): void } = console): Database {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  // PostgreSQL drops connections when it restarts, and an 'error' event nobody listens for ends the process.
  // The pool removes its own listener while a client is checked out, and a client can report one loss twice.
  pool.on('connect', (client) => {
    client.once('error', (err) => log.error({ err }, 'database connection lost'));
    client.on('error', () => undefined);
  });
  // Repeats what the client reported.
  pool.on('error', () => undefined);
  const system = drizzle(pool);
  // Drizzle's own version keeps the client for good when "begin" fails, as it does on a connection that has just
  // died, and ten of those would leave the pool empty.
  system.transaction = async (fn, config) => {
    const client = await pool.connect();
    try {
      return await drizzle(client).transaction(fn, config);
    } finally {
      client.release();
    }
  };
  return {
    pool,
    system,
    withOrg: (orgId, fn) =>
      system.transaction(async (tx) => {
        // Setting "role" is SET LOCAL ROLE. Both in one statement, because every request waits for this round trip.
        await tx.execute(sql`select set_config('app.org_id', ${orgId}, true), set_config('role', 'openjim_app', true)`);
        return fn(tx);
      }),
    close: () => pool.end(),
  };
}
