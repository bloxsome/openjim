import type { CredentialField } from '@openjim/provider-kit';

export interface StripeCredentials {
  secretKey: string;
  webhookSecret: string;
}

export type StripeMode = 'test' | 'live';

/**
 * Whether a secret or restricted key belongs to test mode or live mode, read
 * from its prefix. Undefined when the prefix says neither.
 */
export function stripeMode(secretKey: string): StripeMode | undefined {
  const mode = /^(?:sk|rk)_(test|live)_/.exec(secretKey.trim())?.[1];
  return mode === 'test' || mode === 'live' ? mode : undefined;
}

export const NOT_CONNECTED_MESSAGE = 'Stripe is not connected for this organization';

export const CREDENTIAL_FIELDS: readonly CredentialField[] = [
  {
    key: 'secretKey',
    label: 'Secret key',
    help:
      'A restricted key (starts with rk_) is recommended. Give it Write permission on Customers, Checkout Sessions, ' +
      'PaymentIntents, Refunds and PaymentMethods, and nothing else. For card readers, add Terminal. A standard secret key (sk_) also works.',
    secret: true,
  },
  {
    key: 'webhookSecret',
    label: 'Webhook signing secret',
    help: 'Starts with whsec_. Shown when you add the webhook endpoint in Stripe.',
    secret: true,
  },
];

/** Refuses keys that cannot be right, saying which key was pasted instead. Returns them trimmed. */
export function checkedKeys(credentials: Record<string, string>): StripeCredentials {
  const secretKey = (credentials.secretKey ?? '').trim();
  const webhookSecret = (credentials.webhookSecret ?? '').trim();

  if (!secretKey) throw new Error('Enter your Stripe secret key.');
  if (secretKey.startsWith('pk_')) {
    throw new Error('That is a publishable key (it starts with pk_). OpenJim needs a secret or restricted key, which starts with sk_ or rk_.');
  }
  if (secretKey.startsWith('whsec_')) {
    throw new Error('That is a webhook signing secret, not a secret key. The secret key starts with sk_ or rk_.');
  }
  if (!/^(sk|rk)_/.test(secretKey)) {
    throw new Error('The Stripe secret key must start with sk_ or rk_.');
  }
  if (!webhookSecret) throw new Error('Enter the webhook signing secret.');
  if (!webhookSecret.startsWith('whsec_')) {
    throw new Error('The webhook signing secret must start with whsec_. It is shown on the webhook endpoint in Stripe, not on the API keys page.');
  }
  return { secretKey, webhookSecret };
}
