/**
 * Messaging ports: email and SMS.
 *
 * OpenJim owns everything about a message except its transport: templates,
 * consent, suppression, quiet hours, retries and the log. A provider accepts
 * one finished message at a time and later reports what became of it.
 */
import type { CredentialField } from './payments.js';

/** Whose account sends. Null is the installation's own sender, configured by the server administrator. */
export interface MessagingAccountRef {
  orgId: string | null;
}

export type RejectReason =
  | 'invalid_recipient'
  /** The provider itself refuses this address, e.g. after an earlier bounce or STOP. */
  | 'recipient_suppressed'
  /** The sending domain or number is not set up at the provider. */
  | 'sender_not_ready'
  | 'unauthorized'
  | 'rate_limited'
  | 'content_rejected'
  | 'unavailable'
  | 'unknown';

/**
 * `rejected` means the provider certainly did not send. Throw only when the
 * outcome is unknown (a timeout after the request left, for example): OpenJim
 * then repeats the send if the provider honors idempotency keys, and
 * otherwise records a failure instead of risking a duplicate.
 */
export type SendResult =
  | { status: 'accepted'; providerMessageId: string }
  | { status: 'rejected'; reason: RejectReason; retryable: boolean; message: string };

export interface MessagingWebhookRequest {
  /** The organization whose webhook address was called; null for the installation's own address. */
  orgId: string | null;
  /** Full public address the provider called, query string included. Some providers sign it. */
  url: string;
  headers: Record<string, string | string[] | undefined>;
  /** Unparsed body; adapters verify signatures over the exact bytes. */
  rawBody: Buffer;
}

/** What later became of a message. */
export type DeliveryEvent = {
  /** The id returned by send. */
  providerMessageId: string;
  /** OpenJim's own message id, when the provider echoes it. Lets an event that overtakes the send response find its message. */
  messageId?: string;
} & (
  | { type: 'delivered' }
  /** `permanent`: the address does not work and must not be used again. */
  | { type: 'bounced'; permanent: boolean; detail?: string }
  /** The recipient reported the message as spam. */
  | { type: 'complained' }
  | { type: 'failed'; detail?: string }
);

interface MessagingProviderBase {
  /** Stable identifier stored with every message, e.g. "resend", "twilio". */
  readonly id: string;
  readonly displayName: string;
  /** What an organization enters to use its own account. Same rules as for payment providers. */
  readonly credentialFields?: readonly CredentialField[];
  /** Check credentials before they are saved. Throws an Error with a message fit to show the person. */
  verifyCredentials?(credentials: Record<string, string>): Promise<void>;
}

// Email ---------------------------------------------------------------------

export interface EmailAddress {
  address: string;
  name?: string;
}

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface EmailInput {
  /** OpenJim's message id. Also the idempotency key: the same id must never be delivered twice. */
  messageId: string;
  from: EmailAddress;
  replyTo?: string;
  to: EmailAddress;
  subject: string;
  text: string;
  html: string;
  /** Extra headers, e.g. List-Unsubscribe. */
  headers?: Record<string, string>;
  attachments?: EmailAttachment[];
}

export interface EmailCapabilities {
  /** Repeating a send with the same messageId is safe. */
  idempotentSends: boolean;
  attachments: boolean;
  /** Reports deliveries and bounces through webhooks. */
  deliveryEvents: boolean;
}

export interface EmailProvider extends MessagingProviderBase {
  readonly channel: 'email';
  readonly capabilities: EmailCapabilities;
  send(account: MessagingAccountRef, input: EmailInput): Promise<SendResult>;
  /** Verify and translate a webhook. Throws WebhookVerificationError on a bad signature. */
  parseWebhook(request: MessagingWebhookRequest): Promise<DeliveryEvent[]>;
}

// SMS -----------------------------------------------------------------------

export interface SmsInput {
  messageId: string;
  /** E.164, e.g. +15551234567. The sending number belongs to the account's credentials. */
  to: string;
  body: string;
  /** Where the provider should report delivery, for providers that take the address per message. */
  webhookUrl: string;
}

export interface SmsCapabilities {
  idempotentSends: boolean;
  deliveryEvents: boolean;
  /** Reports replies, including STOP and START. */
  inbound: boolean;
}

export interface InboundSms {
  type: 'inbound';
  /** The provider's id for the text, by which a report sent twice is recognized. */
  providerMessageId: string;
  from: string;
  to: string;
  body: string;
  /** Set when the reply is an opt-out, opt-in or help request (see smsKeyword). */
  keyword?: SmsKeyword;
}

export type SmsEvent = DeliveryEvent | InboundSms;

export interface SmsProvider extends MessagingProviderBase {
  readonly channel: 'sms';
  readonly capabilities: SmsCapabilities;
  send(account: MessagingAccountRef, input: SmsInput): Promise<SendResult>;
  parseWebhook(request: MessagingWebhookRequest): Promise<SmsEvent[]>;
}

export type SmsKeyword = 'stop' | 'start' | 'help';

const KEYWORDS: Record<string, SmsKeyword> = {
  STOP: 'stop', STOPALL: 'stop', UNSUBSCRIBE: 'stop', CANCEL: 'stop', END: 'stop', QUIT: 'stop',
  START: 'start', UNSTOP: 'start', YES: 'start',
  HELP: 'help', INFO: 'help',
};

/** The standard carrier keywords. Only a message that is nothing but the keyword counts. */
export function smsKeyword(body: string): SmsKeyword | undefined {
  return KEYWORDS[body.trim().toUpperCase()];
}

export const isE164 = (value: string): boolean => /^\+[1-9]\d{6,14}$/.test(value);

// Registry ------------------------------------------------------------------

/** Holds the messaging providers installed on a server. */
export class MessagingRegistry {
  private readonly emails = new Map<string, EmailProvider>();
  private readonly texts = new Map<string, SmsProvider>();

  register(provider: EmailProvider | SmsProvider): this {
    // Ids are shared between channels because stored keys are filed under them.
    if (this.emails.has(provider.id) || this.texts.has(provider.id)) {
      throw new Error(`Messaging provider "${provider.id}" is already registered`);
    }
    if (provider.channel === 'email') this.emails.set(provider.id, provider);
    else this.texts.set(provider.id, provider);
    return this;
  }

  email(id: string): EmailProvider | undefined {
    return this.emails.get(id);
  }

  sms(id: string): SmsProvider | undefined {
    return this.texts.get(id);
  }

  list(channel: 'email'): EmailProvider[];
  list(channel: 'sms'): SmsProvider[];
  list(channel: 'email' | 'sms'): EmailProvider[] | SmsProvider[];
  list(channel: 'email' | 'sms'): EmailProvider[] | SmsProvider[] {
    return channel === 'email' ? [...this.emails.values()] : [...this.texts.values()];
  }
}
