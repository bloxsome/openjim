import { createHmac, randomUUID } from 'node:crypto';
import type { MessagingAccountRef, MessagingWebhookRequest } from '@openjim/provider-kit';
import { ResendEmailProvider, type ResendCredentials } from '../provider.js';
import { MESSAGE_ID_TAG } from '../webhook.js';
import { FakeResend } from './fakeResend.js';

export const KEY_A = 're_orgA_0000000000000000';
export const KEY_INSTALLATION = 're_installation_1111111111';
export const WEBHOOK_SECRET_A = `whsec_${Buffer.from('org-a webhook secret').toString('base64')}`;
export const WEBHOOK_SECRET_INSTALLATION = `whsec_${Buffer.from('installation webhook secret').toString('base64')}`;
export const DOMAIN_A = 'ironworks.example';
export const DOMAIN_INSTALLATION = 'mail.openjim.example';

export const ORG_A: MessagingAccountRef = { orgId: 'org-a' };
export const INSTALLATION: MessagingAccountRef = { orgId: null };

export interface TestWorld {
  fake: FakeResend;
  provider: ResendEmailProvider;
  /** Mutable, so tests can rotate or remove keys. The null key is the installation's own sender. */
  credentials: Map<string | null, ResendCredentials>;
}

export function createWorld(options: { timeoutMs?: number } = {}): TestWorld {
  const fake = new FakeResend();
  fake.addAccount(KEY_A, { domains: [DOMAIN_A] });
  fake.addAccount(KEY_INSTALLATION, { domains: [DOMAIN_INSTALLATION], sendingOnly: true });
  const credentials = new Map<string | null, ResendCredentials>([
    ['org-a', { apiKey: KEY_A, webhookSecret: WEBHOOK_SECRET_A }],
    [null, { apiKey: KEY_INSTALLATION, webhookSecret: WEBHOOK_SECRET_INSTALLATION }],
  ]);
  const provider = new ResendEmailProvider({ credentials: async (orgId) => credentials.get(orgId), fetch: fake.fetch, ...options });
  return { fake, provider, credentials };
}

/** A Resend webhook body about one email. `extra` adds the event's own part, e.g. `{ bounce: {…} }`. */
export function resendEvent(type: string, emailId: string, messageId?: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    type,
    created_at: now,
    data: {
      created_at: now,
      email_id: emailId,
      from: `Iron Works <front-desk@${DOMAIN_A}>`,
      to: ['mia@member.example'],
      subject: 'Hello',
      ...(messageId ? { tags: { [MESSAGE_ID_TAG]: messageId } } : {}),
      ...extra,
    },
  };
}

/** Sign a payload the way Resend (Svix) does. */
export function signedWebhook(
  payload: unknown,
  options: { secret?: string; orgId?: string | null; timestamp?: number } = {},
): MessagingWebhookRequest {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const id = `msg_${randomUUID()}`;
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const key = Buffer.from((options.secret ?? WEBHOOK_SECRET_A).slice('whsec_'.length), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return {
    orgId: options.orgId === undefined ? 'org-a' : options.orgId,
    url: 'https://gym.example/v1/webhooks/email/resend',
    headers: { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` },
    rawBody: Buffer.from(body),
  };
}
