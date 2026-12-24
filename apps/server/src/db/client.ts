import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;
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

export function createDatabase(databaseUrl: string): Database {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  const system = drizzle(pool, { schema });
  return {
    pool,
    system,
    withOrg: (orgId, fn) =>
      system.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
        await tx.execute(sql`set local role openjim_app`);
        return fn(tx);
      }),
    close: () => pool.end(),
  };
}
