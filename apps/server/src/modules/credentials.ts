import type { CredentialField } from '@openjim/provider-kit';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client.js';
import { paymentProviderCredentials } from '../db/schema.js';
import { badRequest } from '../lib/errors.js';
import { createSecretBox, type SecretBox } from '../lib/secrets.js';

/**
 * Per-organization provider keys (payments, email, SMS), filed under the provider's id. Reads and writes use system access
 * with an explicit organization filter: the tenant database role has no access
 * to this table, so no request handler can reach it by accident.
 */
interface ConnectableProvider {
  readonly id: string;
  readonly displayName: string;
  readonly credentialFields?: readonly CredentialField[];
  verifyCredentials?(credentials: Record<string, string>, gym?: { currency: string }): Promise<Record<string, string> | void>;
}

export interface CredentialStore {
  /** False when SECRETS_KEY is not set: providers that need keys cannot be connected. */
  readonly available: boolean;
  get(orgId: string, provider: string): Promise<Record<string, string> | undefined>;
  has(orgId: string, provider: string): Promise<boolean>;
  set(orgId: string, provider: string, credentials: Record<string, string>): Promise<void>;
  /**
   * Make sure an organization can use a provider: check and store the keys it
   * entered, or accept ones stored earlier. Throws a 400 fit to show the person.
   */
  connect(orgId: string, provider: ConnectableProvider, given: Record<string, string> | undefined, gym?: { currency: string }): Promise<void>;
}

const Credentials = z.record(z.string(), z.string());

const where = (orgId: string, provider: string) =>
  and(eq(paymentProviderCredentials.orgId, orgId), eq(paymentProviderCredentials.provider, provider));

export function createCredentialStore(db: Database, secretsKey: string | undefined): CredentialStore {
  const box: SecretBox | undefined = secretsKey ? createSecretBox(secretsKey) : undefined;
  const store: CredentialStore = {
    available: box !== undefined,
    async get(orgId, provider) {
      if (!box) return;
      const [row] = await db.system.select().from(paymentProviderCredentials).where(where(orgId, provider));
      return row && Credentials.parse(JSON.parse(box.open(row.sealed)));
    },
    async has(orgId, provider) {
      const [row] = await db.system.select({ orgId: paymentProviderCredentials.orgId }).from(paymentProviderCredentials).where(where(orgId, provider));
      return row !== undefined;
    },
    async set(orgId, provider, credentials) {
      if (!box) throw new Error('SECRETS_KEY is not configured');
      const sealed = box.seal(JSON.stringify(credentials));
      await db.system
        .insert(paymentProviderCredentials)
        .values({ orgId, provider, sealed })
        .onConflictDoUpdate({
          target: [paymentProviderCredentials.orgId, paymentProviderCredentials.provider],
          set: { sealed, updatedAt: sql`now()` },
        });
    },
    async connect(orgId, provider, given, gym) {
      const fields = provider.credentialFields ?? [];
      if (fields.length === 0) return;
      if (!box) throw badRequest(`${provider.displayName} cannot be connected until the server administrator sets SECRETS_KEY`);
      if (!given) {
        if (await store.has(orgId, provider.id)) return;
        throw badRequest(`Enter your ${provider.displayName} keys to connect it`);
      }
      const unknown = Object.keys(given).filter((k) => !fields.some((f) => f.key === k));
      if (unknown.length) throw badRequest(`Unknown credential field(s): ${unknown.join(', ')}`);
      const missing = fields.filter((f) => !given[f.key]?.trim());
      if (missing.length) throw badRequest(`Missing: ${missing.map((f) => f.label).join(', ')}`);
      const trimmed = Object.fromEntries(Object.entries(given).map(([k, v]) => [k, v.trim()]));
      let learned: Record<string, string> | void;
      try {
        learned = await provider.verifyCredentials?.(trimmed, gym);
      } catch (err) {
        throw badRequest(err instanceof Error ? err.message : 'These credentials were not accepted');
      }
      await store.set(orgId, provider.id, { ...trimmed, ...learned });
    },
  };
  return store;
}
