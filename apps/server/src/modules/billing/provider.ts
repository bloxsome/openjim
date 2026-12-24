import type { PaymentProvider, PaymentProviderRegistry, ProviderAccountRef } from '@openjim/provider-kit';
import type { Config } from '../../config.js';
import type { Database } from '../../db/client.js';
import { orgs } from '../../db/schema.js';
import { conflict, HttpError } from '../../lib/errors.js';

export interface BillingDeps {
  db: Database;
  payments: PaymentProviderRegistry;
}

export const MANUAL_PROVIDER = 'manual';

export const account = (orgId: string): ProviderAccountRef => ({ orgId, account: {} });

export function findProvider(registry: PaymentProviderRegistry, id: string): PaymentProvider | undefined {
  return registry.list().find((p) => p.id === id);
}

/** Where a provider reports what happened at one organization's account. Shown in settings, and signed by some providers. */
export const webhookUrl = (config: Pick<Config, 'publicApiUrl'>, provider: string, orgId: string): string =>
  `${config.publicApiUrl}/v1/webhooks/payments/${provider}/${orgId}`;

export const providerUnavailable = (message = 'The payment provider did not answer. Nothing was lost: the payment will be confirmed automatically.', cause?: unknown) =>
  new HttpError(502, 'payment_provider_unavailable', message, cause);

export async function orgProvider(deps: BillingDeps, orgId: string): Promise<PaymentProvider> {
  const [org] = await deps.db.withOrg(orgId, (tx) => tx.select({ paymentProvider: orgs.paymentProvider }).from(orgs));
  const provider = org?.paymentProvider ? findProvider(deps.payments, org.paymentProvider) : undefined;
  if (!provider) throw conflict('This organization has no payment provider set up');
  return provider;
}
