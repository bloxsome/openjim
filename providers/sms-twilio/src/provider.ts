import {
  isE164,
  smsKeyword,
  WebhookVerificationError,
  type CredentialField,
  type InboundSms,
  type MessagingAccountRef,
  type MessagingWebhookRequest,
  type RejectReason,
  type SendResult,
  type SmsEvent,
  type SmsInput,
  type SmsKeyword,
  type SmsProvider,
} from '@openjim/provider-kit';
import { describeCode, isPermanentFailure, isSoftBounce, mapSendError, type TwilioErrorBody } from './errors.js';
import { isValidSignature } from './signature.js';

export interface TwilioCredentials {
  accountSid: string;
  authToken: string;
  /** A phone number in E.164, or the SID of a messaging service (MG…). */
  sender: string;
}

export interface TwilioSmsProviderOptions {
  /**
   * Looks up the Twilio credentials of an organization, or with null those of
   * the installation's own sender. Called on every operation, so a rotated
   * token takes effect on the next call. Return undefined when not connected.
   */
  credentials: (orgId: string | null) => Promise<TwilioCredentials | undefined>;
  /** Replaces the global fetch, for tests. */
  fetch?: typeof fetch;
  /**
   * How long to wait for Twilio's whole answer. Default 15 seconds, longer than
   * Node's own 10-second limit for connecting, so that a server that cannot be
   * reached is reported as such and not as an unknown outcome.
   */
  timeoutMs?: number;
  /** Default https://api.twilio.com */
  baseUrl?: string;
}

export const NOT_CONNECTED_MESSAGE = 'Twilio is not connected';

/** Added to the status callback address, so a report can be matched even before the send has returned. */
const MESSAGE_ID_PARAM = 'messageId';

const SERVICE_SID = /^MG[0-9a-f]{32}$/i;

const CREDENTIAL_FIELDS: readonly CredentialField[] = [
  { key: 'accountSid', label: 'Account SID', help: 'Starts with AC. Shown under Account Info on the Twilio Console home page.', secret: false },
  {
    key: 'authToken',
    label: 'Auth token',
    help: 'The primary auth token, next to the account SID. An API key does not work: Twilio signs its reports with the auth token.',
    secret: true,
  },
  {
    key: 'sender',
    label: 'Sending number or messaging service',
    help: 'A Twilio phone number with country code, such as +15551234567, or the SID of a messaging service, which starts with MG.',
    secret: false,
  },
];

function clean(credentials: Partial<Record<keyof TwilioCredentials, string>> | undefined): TwilioCredentials {
  return {
    accountSid: (credentials?.accountSid ?? '').trim(),
    authToken: (credentials?.authToken ?? '').trim(),
    sender: (credentials?.sender ?? '').trim(),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function parseJson(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function errorBody(text: string): TwilioErrorBody {
  const { code, message } = parseJson(text);
  return { ...(typeof code === 'number' ? { code } : {}), ...(typeof message === 'string' ? { message } : {}) };
}

const rejected = (reason: RejectReason, retryable: boolean, message: string): SendResult => ({ status: 'rejected', reason, retryable, message });

/**
 * True only when no connection was ever made, so the request cannot have left.
 * A bare ETIMEDOUT or EHOSTUNREACH is not enough: an open connection can
 * break with those too, and then `syscall` is "read" or "write".
 */
function neverConnected(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined;
  if (!(cause instanceof Error)) return false;
  // Node tries every address of the host and reports the failures together.
  if (cause instanceof AggregateError && cause.errors.length) return cause.errors.every(isConnectError);
  return isConnectError(cause);
}

function isConnectError(err: unknown): boolean {
  if (!isRecord(err)) return false;
  const { code, syscall } = err;
  return code === 'UND_ERR_CONNECT_TIMEOUT' || syscall === 'connect' || syscall === 'getaddrinfo';
}

export class TwilioSmsProvider implements SmsProvider {
  readonly id = 'twilio';
  readonly displayName = 'Twilio';
  readonly channel = 'sms';
  /** Twilio has no idempotency key for messages: every accepted request sends a text. */
  readonly capabilities = { idempotentSends: false, deliveryEvents: true, inbound: true };
  readonly credentialFields = CREDENTIAL_FIELDS;

  private readonly resolveCredentials: TwilioSmsProviderOptions['credentials'];
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(options: TwilioSmsProviderOptions) {
    this.resolveCredentials = options.credentials;
    this.fetchFn = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.baseUrl = (options.baseUrl ?? 'https://api.twilio.com').replace(/\/+$/, '');
  }

  async verifyCredentials(input: Record<string, string>): Promise<void> {
    const credentials = clean(input);
    const { accountSid, authToken, sender } = credentials;
    if (!accountSid) throw new Error('Enter your Twilio account SID.');
    if (/^SK/i.test(accountSid)) {
      throw new Error('That is an API key SID (it starts with SK). OpenJim needs the account SID, which starts with AC, and the auth token.');
    }
    if (!/^AC[0-9a-f]{32}$/i.test(accountSid)) throw new Error('The account SID must be AC followed by 32 letters and digits.');
    if (!authToken) throw new Error('Enter your Twilio auth token.');
    if (!/^[0-9a-z]{32,}$/i.test(authToken)) {
      throw new Error('That does not look like a Twilio auth token, which has 32 letters and digits. Check that it was copied in full.');
    }
    if (!sender) throw new Error('Enter the phone number or messaging service to send from.');
    if (!isE164(sender) && !SERVICE_SID.test(sender)) {
      throw new Error('The sender must be a phone number with country code, such as +15551234567, or a messaging service SID, which starts with MG.');
    }

    let response: Response;
    let text: string;
    try {
      response = await this.request(credentials, '.json');
      text = await response.text();
    } catch {
      throw new Error('Could not reach Twilio to check the credentials. Try again in a moment.');
    }
    const { code } = errorBody(text);
    if (code === 20005) throw new Error('This Twilio account is not active. Sign in to Twilio to see why.');
    if (code === 20008) throw new Error('These are Twilio test credentials, which cannot send texts. Use the live account SID and auth token.');
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      throw new Error('Twilio did not accept this account SID and auth token. Check that both were copied in full and belong together.');
    }
    const { status } = parseJson(text);
    if (!response.ok || typeof status !== 'string') throw new Error('Twilio could not check these credentials right now. Try again in a moment.');
    if (status !== 'active') {
      throw new Error(`This Twilio account is ${status === 'suspended' || status === 'closed' ? status : 'not active'}. Sign in to Twilio to see why.`);
    }
  }

  async send(account: MessagingAccountRef, input: SmsInput): Promise<SendResult> {
    let credentials: TwilioCredentials;
    try {
      credentials = clean(await this.resolveCredentials(account.orgId));
    } catch {
      // Nothing has been sent, so this must not look like an unknown outcome.
      return rejected('unavailable', true, 'The saved Twilio credentials could not be read');
    }
    const { accountSid, authToken, sender } = credentials;
    if (!accountSid || !authToken) return rejected('unauthorized', false, NOT_CONNECTED_MESSAGE);
    const fromService = SERVICE_SID.test(sender);
    if (!fromService && !isE164(sender)) {
      return rejected('sender_not_ready', false, 'The Twilio sender must be a phone number with country code or a messaging service SID');
    }
    if (!isE164(input.to)) return rejected('invalid_recipient', false, 'This is not a valid phone number with country code');
    if (!URL.canParse(input.webhookUrl)) return rejected('unknown', false, 'The address for Twilio delivery reports is not a valid URL');

    const callback = new URL(input.webhookUrl);
    callback.searchParams.set(MESSAGE_ID_PARAM, input.messageId);
    const form = new URLSearchParams({
      To: input.to,
      Body: input.body,
      [fromService ? 'MessagingServiceSid' : 'From']: sender,
      StatusCallback: callback.toString(),
    });

    let response: Response;
    try {
      response = await this.request(credentials, '/Messages.json', form);
    } catch (err) {
      if (neverConnected(err)) return rejected('unavailable', true, 'Could not connect to Twilio');
      throw new Error('Twilio did not answer, so it is not known whether the text was sent', { cause: err });
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      // The status alone settles it, even if the explanation is lost on the way.
      return mapSendError(response.status, errorBody(await response.text().catch(() => '')));
    }
    if (response.ok) {
      const { sid } = parseJson(await response.text());
      if (typeof sid === 'string' && sid) return { status: 'accepted', providerMessageId: sid };
    }
    // A 5xx can come from a gateway after the message was queued behind it, and
    // a repeat would text the person twice.
    throw new Error(`Twilio answered with HTTP ${response.status}, so it is not known whether the text was sent`);
  }

  async parseWebhook(request: MessagingWebhookRequest): Promise<SmsEvent[]> {
    const { accountSid, authToken } = clean(await this.resolveCredentials(request.orgId));
    // An empty token would make the signature something anyone can compute.
    if (!accountSid || !authToken) throw new WebhookVerificationError(NOT_CONNECTED_MESSAGE);

    const headerName = Object.keys(request.headers).find((name) => name.toLowerCase() === 'x-twilio-signature');
    const signature = headerName ? request.headers[headerName] : undefined;
    if (typeof signature !== 'string' || !signature) throw new WebhookVerificationError('Missing X-Twilio-Signature header');

    const params = new URLSearchParams(request.rawBody.toString('utf8'));
    if (!isValidSignature(authToken, signature, request.url, params)) throw new WebhookVerificationError();
    if (params.get('AccountSid') !== accountSid) throw new WebhookVerificationError('The webhook is for a different Twilio account');

    const status = params.get('MessageStatus') ?? params.get('SmsStatus');
    if (status && status !== 'received' && status !== 'receiving') return statusEvents(status, params, request.url);
    return inboundEvents(params);
  }

  private request(credentials: TwilioCredentials, path: string, form?: URLSearchParams): Promise<Response> {
    const { accountSid, authToken } = credentials;
    return this.fetchFn(`${this.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(accountSid)}${path}`, {
      method: form ? 'POST' : 'GET',
      headers: {
        Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
        Accept: 'application/json',
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(form ? { body: form.toString() } : {}),
      // Following a redirect could repeat the send.
      redirect: 'manual',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }
}

function statusEvents(status: string, params: URLSearchParams, url: string): SmsEvent[] {
  const providerMessageId = params.get('MessageSid') ?? params.get('SmsSid');
  if (!providerMessageId) return [];
  const messageId = URL.canParse(url) ? new URL(url).searchParams.get(MESSAGE_ID_PARAM) : null;
  const message = { providerMessageId, ...(messageId ? { messageId } : {}) };

  switch (status) {
    case 'delivered':
    // Only channels such as RCS report this; whatever was read was delivered.
    case 'read':
      return [{ ...message, type: 'delivered' }];
    case 'canceled':
      return [{ ...message, type: 'failed', detail: 'The text was canceled in Twilio' }];
    case 'undelivered':
    case 'failed': {
      const code = Number(params.get('ErrorCode')) || undefined;
      const detail = describeCode(code, params.get('ErrorMessage') ?? undefined);
      if (isPermanentFailure(code)) return [{ ...message, type: 'bounced', permanent: true, detail }];
      if (isSoftBounce(code)) return [{ ...message, type: 'bounced', permanent: false, detail }];
      return [{ ...message, type: 'failed', detail }];
    }
    default:
      return [];
  }
}

const OPT_OUT_TYPES: Record<string, SmsKeyword> = { STOP: 'stop', START: 'start', HELP: 'help' };

function inboundEvents(params: URLSearchParams): SmsEvent[] {
  const from = params.get('From');
  const body = params.get('Body');
  const providerMessageId = params.get('MessageSid') ?? params.get('SmsSid');
  if (!from || body === null || !providerMessageId) return [];
  const event: InboundSms = {
    type: 'inbound',
    providerMessageId,
    // A messaging service may reach a phone over RCS, whose replies come from "rcs:+1555…". A STOP must still find the person.
    from: from.replace(/^[a-z]+:(?=\+)/, ''),
    to: params.get('To') ?? '',
    body,
  };
  // With Advanced Opt-Out a gym can choose its own keywords; Twilio then says what the reply meant.
  const keyword = OPT_OUT_TYPES[(params.get('OptOutType') ?? '').toUpperCase()] ?? smsKeyword(body);
  if (keyword) event.keyword = keyword;
  const attachments = Number(params.get('NumMedia')) || 0;
  if (attachments > 0) event.attachments = attachments;
  return [event];
}
