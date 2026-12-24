import type { MessagingWebhookRequest } from '@openjim/provider-kit';
import { twilioSignature } from '../signature.js';

/**
 * A small in-memory stand-in for the two Twilio endpoints the adapter calls,
 * used through an injected `fetch`. It records every request and answers the
 * way Twilio is understood to answer. A test passing here shows the adapter
 * handles the modelled answers, not that Twilio accepts the request.
 */
export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  form: Record<string, string>;
}

export interface FakeMessage {
  sid: string;
  accountSid: string;
  to: string;
  /** Empty when a messaging service picks the number. */
  from: string;
  messagingServiceSid?: string;
  body: string;
  statusCallback?: string;
}

interface Account {
  authToken: string;
  status: 'active' | 'suspended' | 'closed';
}

interface Reply {
  status: number;
  body: unknown;
}

const error = (status: number, code: number, message: string): Reply => ({
  status,
  body: { code, message, more_info: `https://www.twilio.com/docs/errors/${code}`, status },
});

export class FakeTwilio {
  readonly requests: RecordedRequest[] = [];
  readonly messages: FakeMessage[] = [];
  /** Numbers Twilio refuses, with the error code it gives. */
  readonly refusals = new Map<string, number>();
  private readonly accounts = new Map<string, Account>();
  private readonly queued: Array<Reply | Error> = [];
  private counter = 0;

  addAccount(accountSid: string, authToken: string, status: Account['status'] = 'active'): void {
    this.accounts.set(accountSid, { authToken, status });
  }

  /** Answer the next request with this instead of handling it. A string is sent as is, anything else as JSON. */
  respondNext(status: number, body: unknown): void {
    this.queued.push({ status, body });
  }

  /** Make the next request fail before any response arrives. */
  failNext(err: Error): void {
    this.queued.push(err);
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const recorded: RecordedRequest = {
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      form: Object.fromEntries(new URLSearchParams(await request.text())),
    };
    this.requests.push(recorded);
    const reply = this.queued.shift() ?? this.handle(recorded);
    if (reply instanceof Error) throw reply;
    return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status });
  };

  /** The report Twilio posts to a message's status callback address. */
  statusCallback(sid: string, status: string, errorCode?: number, orgId: string | null = null): MessagingWebhookRequest {
    const message = this.messages.find((m) => m.sid === sid);
    if (!message?.statusCallback) throw new Error(`No message ${sid} with a status callback`);
    return this.webhook(message.accountSid, message.statusCallback, {
      SmsSid: sid,
      SmsStatus: status,
      MessageStatus: status,
      To: message.to,
      From: message.from,
      MessageSid: sid,
      ApiVersion: '2010-04-01',
      ...(message.messagingServiceSid ? { MessagingServiceSid: message.messagingServiceSid } : {}),
      ...(errorCode === undefined ? {} : { ErrorCode: String(errorCode) }),
    }, orgId);
  }

  /** A text someone sent to one of the account's numbers. */
  inbound(
    accountSid: string,
    url: string,
    message: { from: string; to: string; body: string; optOutType?: string },
    orgId: string | null = null,
  ): MessagingWebhookRequest {
    const sid = this.nextSid();
    return this.webhook(accountSid, url, {
      ToCountry: 'US',
      SmsMessageSid: sid,
      NumMedia: '0',
      SmsSid: sid,
      SmsStatus: 'received',
      Body: message.body,
      To: message.to,
      NumSegments: '1',
      MessageSid: sid,
      From: message.from,
      ApiVersion: '2010-04-01',
      ...(message.optOutType ? { OptOutType: message.optOutType } : {}),
    }, orgId);
  }

  /** Any webhook, signed with the account's token. */
  webhook(accountSid: string, url: string, fields: Record<string, string>, orgId: string | null = null): MessagingWebhookRequest {
    const account = this.accounts.get(accountSid);
    if (!account) throw new Error(`No account ${accountSid}`);
    const params = new URLSearchParams({ AccountSid: accountSid, ...fields });
    return {
      orgId,
      url,
      headers: {
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'x-twilio-signature': twilioSignature(account.authToken, url, params),
      },
      rawBody: Buffer.from(params.toString()),
    };
  }

  private nextSid(): string {
    this.counter += 1;
    return `SM${this.counter.toString(16).padStart(32, '0')}`;
  }

  private handle({ method, url, headers, form }: RecordedRequest): Reply {
    const match = /^\/2010-04-01\/Accounts\/([^/]+?)(\/Messages)?\.json$/.exec(new URL(url).pathname);
    const accountSid = match?.[1] ?? '';
    const account = this.accounts.get(accountSid);
    const authorization = `Basic ${Buffer.from(`${accountSid}:${account?.authToken}`).toString('base64')}`;
    if (!account || headers.authorization !== authorization) return error(401, 20003, 'Authenticate');
    if (!match?.[2] && method === 'GET') return { status: 200, body: { sid: accountSid, status: account.status, type: 'Full' } };
    if (!match?.[2] || method !== 'POST') return error(404, 20404, 'The requested resource was not found');
    if (account.status !== 'active') return error(403, 20005, 'Account is not active');

    const { To: to, From: from, MessagingServiceSid: messagingServiceSid, Body: body, StatusCallback: statusCallback } = form;
    if (!to) return error(400, 21604, "A 'To' phone number is required.");
    if (!from && !messagingServiceSid) return error(400, 21603, "A 'From' phone number is required.");
    if (!body) return error(400, 21602, 'Message body is required.');
    const refusal = this.refusals.get(to);
    if (refusal) return error(400, refusal, `Refused with ${refusal}`);

    const message: FakeMessage = { sid: this.nextSid(), accountSid, to, from: from ?? '', body };
    if (messagingServiceSid) message.messagingServiceSid = messagingServiceSid;
    if (statusCallback) message.statusCallback = statusCallback;
    this.messages.push(message);
    return {
      status: 201,
      body: { sid: message.sid, account_sid: accountSid, to, from: from ?? null, body, status: from ? 'queued' : 'accepted', error_code: null },
    };
  }
}
