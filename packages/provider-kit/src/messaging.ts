/**
 * Messaging ports: email and SMS. The one for notifications on phones is in push.ts.
 *
 * OpenJim owns everything about a message except its transport: templates,
 * consent, suppression, quiet hours, retries and the log. A provider accepts
 * one finished message at a time and later reports what became of it.
 */
import type { CredentialField } from './payments.js';
import type { PushProvider } from './push.js';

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
  /** Takes in email and reports it through webhooks; readInbound then gives its text. */
  inbound: boolean;
}

/** An email somebody sent. Everything in it is whatever the sender chose to write, the From address included. */
export interface InboundEmail {
  type: 'inbound';
  /** The provider's id for the email, by which a report sent twice is recognized. */
  providerMessageId: string;
  /** Bare address, lower case. */
  from: string;
  /** Every address it was sent to, bare and in lower case. */
  to: string[];
  subject: string;
  /** How many files came with it. They stay at the provider. */
  attachments: number;
}

export interface InboundEmailText {
  /** Plain text, made from the HTML when the sender's program wrote nothing else. Null when it cannot be had, now or later. */
  text: string | null;
  /** Why there is no text, in words staff can act on. */
  problem?: string;
  /** Written by a program, such as an out-of-office notice. */
  automatic: boolean;
}

export type EmailEvent = DeliveryEvent | InboundEmail;

export interface EmailProvider extends MessagingProviderBase {
  readonly channel: 'email';
  readonly capabilities: EmailCapabilities;
  send(account: MessagingAccountRef, input: EmailInput): Promise<SendResult>;
  /** Verify and translate a webhook. Throws WebhookVerificationError on a bad signature. */
  parseWebhook(request: MessagingWebhookRequest): Promise<EmailEvent[]>;
  /** The text of an email reported by a webhook. Needed when capabilities.inbound is true. Throws when asking again may help. */
  readInbound?(account: MessagingAccountRef, providerMessageId: string): Promise<InboundEmailText>;
}

/** The address in `Mia <mia@example.com>` or a bare one, in lower case. */
export const bareAddress = (value: string): string => (/<([^<>]*)>\s*$/.exec(value)?.[1] ?? value).trim().toLowerCase();

/** Whether the headers of an email say that a program wrote it (RFC 3834, and what older ones used before it). */
export function isAutomatic(headers: Record<string, unknown>): boolean {
  const values = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value).trim().toLowerCase()]));
  const submitted = values.get('auto-submitted');
  return (submitted !== undefined && !submitted.startsWith('no')) || values.has('x-autoreply') || ['auto_reply', 'bulk', 'junk'].includes(values.get('precedence') ?? '');
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const SILENT = new Set(['script', 'style', 'title', 'template']);
const BREAKS = new Set(['p', 'div', 'br', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'table', 'hr']);

/**
 * The words of an HTML email. The result is text and must be shown as text: it may well contain "<script>", written
 * out by the sender. Reads the input once from start to end, so that no input can make it slow.
 */
export function htmlToText(html: string): string {
  let out = '';
  let silent = '';
  for (let at = 0; at < html.length; ) {
    const open = html.indexOf('<', at);
    if (!silent) out += html.slice(at, open < 0 ? undefined : open);
    if (open < 0) break;
    const comment = html.startsWith('<!--', open);
    const close = html.indexOf(comment ? '-->' : '>', open);
    if (close < 0) break;
    const [, slash, name] = /^<(\/?)([a-z][a-z0-9]*)/i.exec(html.slice(open, open + 20)) ?? [];
    const tag = name?.toLowerCase();
    if (!comment && tag) {
      if (silent) silent = slash && tag === silent ? '' : silent;
      else if (!slash && SILENT.has(tag)) silent = tag;
      else if (BREAKS.has(tag)) out += '\n';
    }
    at = close + (comment ? 3 : 1);
  }
  return out
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (whole, dec?: string, hex?: string, name?: string) => {
      if (name) return NAMED[name.toLowerCase()] ?? whole;
      const code = dec ? Number(dec) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    })
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
  /** How many pictures or files came with it. They stay at the provider. */
  attachments?: number;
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

type MessagingProviders = { email: EmailProvider; sms: SmsProvider; push: PushProvider };

/** Holds the messaging providers installed on a server. */
export class MessagingRegistry {
  private readonly providers = new Map<string, EmailProvider | SmsProvider | PushProvider>();

  register(provider: EmailProvider | SmsProvider | PushProvider): this {
    // Ids are shared between channels because stored keys are filed under them.
    if (this.providers.has(provider.id)) throw new Error(`Messaging provider "${provider.id}" is already registered`);
    this.providers.set(provider.id, provider);
    return this;
  }

  private find<C extends keyof MessagingProviders>(channel: C, id: string): MessagingProviders[C] | undefined {
    const found = this.providers.get(id);
    return found?.channel === channel ? (found as MessagingProviders[C]) : undefined;
  }

  email(id: string): EmailProvider | undefined {
    return this.find('email', id);
  }

  sms(id: string): SmsProvider | undefined {
    return this.find('sms', id);
  }

  push(id: string): PushProvider | undefined {
    return this.find('push', id);
  }

  list<C extends keyof MessagingProviders>(channel: C): Array<MessagingProviders[C]> {
    return [...this.providers.values()].filter((p) => p.channel === channel) as Array<MessagingProviders[C]>;
  }
}
