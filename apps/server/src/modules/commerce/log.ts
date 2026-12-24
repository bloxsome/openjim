import { and, eq, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import type { Database, Tx } from '../../db/client.js';
import { commerceLog } from '../../db/schema.js';
import type { Problem } from './matching.js';

type Scope = (typeof commerceLog.$inferSelect)['scope'];
type About = { productId?: string | undefined; externalId?: string | undefined };

/** Write down what the sync did, in words. */
export async function note(tx: Tx, orgId: string, scope: Scope, message: string, about: About = {}): Promise<void> {
  await tx.insert(commerceLog).values({ orgId, scope, message, productId: about.productId ?? null, externalId: about.externalId ?? null });
}

/** Write down something that needs a person. While it lasts it stays one entry, whose words follow what is found. */
export async function raise(tx: Tx, orgId: string, scope: Scope, { key, message, subject, actions, candidates = [], ...about }: Problem): Promise<void> {
  const words = { message, subject: subject ?? null, actions, candidates };
  await tx
    .insert(commerceLog)
    .values({ orgId, scope, problemKey: key, ...words, productId: about.productId ?? null, externalId: about.externalId ?? null })
    .onConflictDoUpdate({ target: [commerceLog.orgId, commerceLog.problemKey], targetWhere: sql`problem_key is not null and resolved_at is null`, set: words });
}

/** Problems of this kind that a complete look did not find again are over. */
export async function settle(tx: Tx, scope: Scope, stillThere: Iterable<string>, now: Date): Promise<void> {
  const keys = [...stillThere];
  await tx
    .update(commerceLog)
    .set({ resolvedAt: now })
    .where(and(eq(commerceLog.scope, scope), isNotNull(commerceLog.problemKey), isNull(commerceLog.resolvedAt), keys.length ? notInArray(commerceLog.problemKey, keys) : undefined));
}

/** The problems one look at the other side finds. */
export class Findings {
  private readonly keys: Set<string>;

  constructor(
    private readonly db: Database,
    private readonly orgId: string,
    private readonly scope: Scope,
    /** Problems of the same scope that this look says nothing about. */
    others: string[] = [],
  ) {
    this.keys = new Set(others);
  }

  async raise(problem: Problem): Promise<void> {
    this.keys.add(problem.key);
    await this.db.withOrg(this.orgId, (tx) => raise(tx, this.orgId, this.scope, problem));
  }

  async done(now: Date): Promise<void> {
    await this.db.withOrg(this.orgId, (tx) => settle(tx, this.scope, this.keys, now));
  }
}
