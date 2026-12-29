import {
  WebhookVerificationError,
  type CredentialField,
  htmlToText,
  isAutomatic,
  type EmailAddress,
  type EmailEvent,
  type EmailInput,
  type EmailProvider,
  type InboundEmailText,
  type MessagingAccountRef,
  type MessagingWebhookRequest,
  type RejectReason,
  type SendResult,
} from '@openjim/provider-kit';
import { isKeyError, mapSendFailure, type ResendFailure } from './errors.js';
import { record } from './json.js';
import { MESSAGE_ID_TAG, translateEvent, verifySignature, WEBHOOK_SECRET_PATTERN } from './webhook.js';

export interface ResendCredentials {
  apiKey: string;
  webhookSecret: string;
}

export interface ResendEmailProviderOptions {
  /**
   * Looks up the Resend keys of an organization, or of the installation's own
   * sender when orgId is null. Called on every operation, so a rotated key
   * takes effect on the next call. Return undefined when Resend is not connected.
   */
  credentials: (orgId: string | null) => Promise<ResendCredentials | undefined>;
  /** Replaces the HTTP transport, for tests. */
  fetch?: typeof fetch;
  /** How long to wait for a complete answer. Default 15 seconds. */
  timeoutMs?: number;
  baseUrl?: string;
}

export const NOT_CONNECTED_MESSAGE = 'Resend is not connected';

const CREDENTIAL_FIELDS: readonly CredentialField[] = [
  {
    key: 'apiKey',
    label: 'API key',
    help: 'Starts with re_. In Resend, open API Keys and create one. "Sending access" is enough, unless replies to your email should arrive in the inbox: reading them takes "Full access".',
    secret: true,
  },
  {
    key: 'webhookSecret',
    label: 'Webhook signing secret',
    help: 'Starts with whsec_. Shown on the webhook\'s page in Resend after you add the webhook address.',
    secret: true,
  },
];

/** Printable ASCII only. Anything else makes fetch throw an error that quotes the Authorization header. */
const API_KEY_PATTERN = /^re_[\x21-\x7e]+$/;

/** What Resend allows in a tag value. */
const TAG_VALUE_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

/** Characters that could end the address and start another one. Whether the address exists is for Resend to say. */
const UNSAFE_ADDRESS_PATTERN = /[\s\p{Cc}<>,;:"()\\]/u;

const isSafeAddress = (address: string): boolean => address !== '' && !UNSAFE_ADDRESS_PATTERN.test(address);

/** Line breaks would let a name or subject add headers of its own. */
const singleLine = (value: string): string => value.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim();

function formatAddress({ address, name }: EmailAddress): string {
  const displayName = singleLine(name ?? '');
  return displayName ? `"${displayName.replace(/["\\]/g, '\\$&')}" <${address}>` : address;
}

function toRequestBody(input: EmailInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    from: formatAddress(input.from),
    to: [formatAddress(input.to)],
    subject: singleLine(input.subject),
    text: input.text,
    html: input.html,
  };
  if (input.replyTo) body.reply_to = input.replyTo;
  const headers = Object.entries(input.headers ?? {});
  if (headers.length) body.headers = Object.fromEntries(headers.map(([name, value]) => [name, singleLine(value)]));
  if (input.attachments?.length) {
    body.attachments = input.attachments.map((file) => ({
      filename: singleLine(file.filename),
      content: file.content.toString('base64'),
      content_type: singleLine(file.contentType),
    }));
  }
  if (TAG_VALUE_PATTERN.test(input.messageId)) body.tags = [{ name: MESSAGE_ID_TAG, value: input.messageId }];
  return body;
}

export class ResendEmailProvider implements EmailProvider {
  readonly id = 'resend';
  readonly displayName = 'Resend';
  readonly channel = 'email';
  readonly capabilities = { idempotentSends: true, attachments: true, deliveryEvents: true, inbound: true };
  readonly credentialFields = CREDENTIAL_FIELDS;

  private readonly resolveCredentials: ResendEmailProviderOptions['credentials'];
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(options: ResendEmailProviderOptions) {
    this.resolveCredentials = options.credentials;
    this.fetchFn = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.baseUrl = (options.baseUrl ?? 'https://api.resend.com').replace(/\/+$/, '');
  }

  async verifyCredentials(credentials: Record<string, string>): Promise<void> {
    const apiKey = (credentials.apiKey ?? '').trim();
    const webhookSecret = (credentials.webhookSecret ?? '').trim();

    if (!apiKey) throw new Error('Enter your Resend API key.');
    if (apiKey.startsWith('whsec_')) throw new Error('That is a webhook signing secret, not an API key. The API key starts with re_.');
    if (!API_KEY_PATTERN.test(apiKey)) throw new Error('The Resend API key must start with re_ and contain no spaces.');
    if (!webhookSecret) throw new Error('Enter the webhook signing secret.');
    if (!WEBHOOK_SECRET_PATTERN.test(webhookSecret)) {
      throw new Error('The webhook signing secret must start with whsec_. It is shown on the webhook\'s page in Resend, not on the API keys page.');
    }

    let answer: { ok: boolean; status: number; body: Record<string, unknown> };
    try {
      answer = await this.request(apiKey, 'GET', '/domains');
    } catch {
      throw new Error('Could not reach Resend to check the key. Try again in a moment.');
    }
    if (answer.ok) return;
    const failure = failureOf(answer, apiKey);
    // A sending-only key may not list domains. Being told so proves that Resend knows the key.
    if (failure.name === 'restricted_api_key') return;
    if (failure.name === 'suspended_api_key') throw new Error('Resend has suspended this API key. Create a new one or contact Resend.');
    if (isKeyError(failure)) throw new Error('Resend did not accept this API key. Check that it was copied in full and has not been deleted.');
    throw new Error('Resend could not check this key right now. Try again in a moment.');
  }

  async send(account: MessagingAccountRef, input: EmailInput): Promise<SendResult> {
    const credentials = await this.resolveCredentials(account.orgId);
    if (!credentials) return refuse('unauthorized', NOT_CONNECTED_MESSAGE);
    const apiKey = credentials.apiKey.trim();
    if (!API_KEY_PATTERN.test(apiKey)) return refuse('unauthorized', 'The saved Resend API key is not valid. Enter it again in the email settings.');
    if (!isSafeAddress(input.to.address)) return refuse('invalid_recipient', 'The recipient is not a valid email address');
    if (!isSafeAddress(input.from.address)) return refuse('sender_not_ready', 'The sender is not a valid email address');
    if (input.replyTo && !isSafeAddress(input.replyTo)) return refuse('content_rejected', 'The reply-to address is not a valid email address');
    if (Object.keys(input.headers ?? {}).some((name) => !HEADER_NAME_PATTERN.test(name))) {
      return refuse('content_rejected', 'The message has a header with an invalid name');
    }

    const answer = await this.request(apiKey, 'POST', '/emails', toRequestBody(input), { 'idempotency-key': input.messageId });
    if (!answer.ok) return mapSendFailure(failureOf(answer, apiKey));
    const { id } = answer.body;
    if (typeof id !== 'string' || !id) throw new Error('Resend accepted the message but did not return an id for it');
    return { status: 'accepted', providerMessageId: id };
  }

  async parseWebhook(request: MessagingWebhookRequest): Promise<EmailEvent[]> {
    const credentials = await this.resolveCredentials(request.orgId);
    if (!credentials) throw new WebhookVerificationError(NOT_CONNECTED_MESSAGE);
    verifySignature(request, credentials.webhookSecret.trim());
    let payload: unknown;
    try {
      payload = JSON.parse(request.rawBody.toString('utf8'));
    } catch {
      throw new WebhookVerificationError('The webhook body is not valid JSON');
    }
    return translateEvent(payload);
  }

  /** The webhook leaves the text of an email out, so it is asked for. */
  async readInbound(account: MessagingAccountRef, providerMessageId: string): Promise<InboundEmailText> {
    const nothing = (problem: string): InboundEmailText => ({ text: null, problem, automatic: false });
    const apiKey = (await this.resolveCredentials(account.orgId))?.apiKey.trim();
    if (!apiKey || !API_KEY_PATTERN.test(apiKey)) return nothing(NOT_CONNECTED_MESSAGE);
    // Pictures stay references: as part of the HTML, which is the default, they could make it many megabytes long.
    const answer = await this.request(apiKey, 'GET', `/emails/receiving/${encodeURIComponent(providerMessageId)}?html_format=cid`);
    if (!answer.ok) {
      const failure = failureOf(answer, apiKey);
      if (isKeyError(failure)) return nothing('The Resend API key may not read received email. Create one with "Full access" and enter it in the settings.');
      if (answer.status === 404) return nothing('Resend no longer has this email');
      throw new Error(`Resend answered with HTTP status ${answer.status} when asked for a received email`);
    }
    const { text, html, headers } = answer.body;
    return {
      text: typeof text === 'string' && text.trim() ? text : typeof html === 'string' ? htmlToText(html) : '',
      automatic: isAutomatic(headers && typeof headers === 'object' ? (headers as Record<string, unknown>) : {}),
    };
  }

  /** Throws only when no complete answer arrived. */
  private async request(apiKey: string, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { authorization: `Bearer ${apiKey}`, 'user-agent': 'openjim', ...extraHeaders };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    let raw: string;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      raw = await response.text();
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
      throw new Error(timedOut ? `Resend did not answer within ${this.timeoutMs} ms` : 'The connection to Resend failed', { cause });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Proxies in front of the API answer in HTML. The status still counts.
    }
    return { ok: response.ok, status: response.status, body: record(parsed) };
  }
}

const refuse = (reason: RejectReason, message: string): SendResult => ({ status: 'rejected', reason, retryable: false, message });

function failureOf(answer: { status: number; body: Record<string, unknown> }, apiKey: string): ResendFailure {
  const { name, message } = answer.body;
  return {
    status: answer.status,
    name: typeof name === 'string' ? name : '',
    message: typeof message === 'string' ? message.replaceAll(apiKey, '[API key]').slice(0, 500) : '',
  };
}
