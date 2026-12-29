/**
 * A small in-memory stand-in for the Resend endpoints the adapter calls, used
 * through an injected `fetch`. It records every request so tests can assert
 * exactly what was sent, and answers the way Resend is understood to answer.
 *
 * It models the author's reading of Resend's behavior. It is not Resend: a
 * test passing here does not show that Resend accepts the request.
 */
import { randomUUID } from 'node:crypto';
import { record } from '../json.js';

type Json = Record<string, unknown>;

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Json | undefined;
}

export interface FakeEmail {
  id: string;
  apiKey: string;
  body: Json;
}

interface Account {
  domains: Set<string>;
  sendingOnly: boolean;
  /** Only accepted sends are remembered. */
  idempotency: Map<string, { fingerprint: string; id: string }>;
}

interface Reply {
  status: number;
  body: Json | string;
}

const errorReply = (status: number, name: string, message: string): Reply => ({ status, body: { statusCode: status, name, message } });

const invalidField = (field: string): Reply =>
  errorReply(422, 'validation_error', `Invalid \`${field}\` field. The email address needs to follow the \`email@example.com\` or \`Name <email@example.com>\` format.`);

const addressOf = (value: unknown): string => /<([^>]*)>$/.exec(String(value))?.[1] ?? String(value);
const isAddress = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export class FakeResend {
  readonly requests: RecordedRequest[] = [];
  /** Messages that went out, in order. */
  readonly emails: FakeEmail[] = [];

  /** Emails somebody sent to an account's domain, by id. */
  private readonly received = new Map<string, Json>();

  private readonly accounts = new Map<string, Account>();
  private readonly queued: Array<Reply | Error | 'hang'> = [];

  /** Make an API key valid. Each key is its own Resend account. */
  addAccount(apiKey: string, options: { domains: string[]; sendingOnly?: boolean }): void {
    this.accounts.set(apiKey, { domains: new Set(options.domains), sendingOnly: options.sendingOnly ?? false, idempotency: new Map() });
  }

  /** Take in an email. Returns the `data` of the webhook that reports it. */
  receive(email: { from: string; to: string; subject: string; text?: string; html?: string; headers?: Record<string, string> }): Json {
    const id = randomUUID();
    const shared = { created_at: new Date().toISOString(), from: email.from, to: [email.to], cc: [], bcc: [], received_for: [email.to], message_id: `<${id}@mail>`, subject: email.subject, attachments: [] };
    this.received.set(id, { object: 'email', id, ...shared, text: email.text ?? null, html: email.html ?? null, headers: email.headers ?? {} });
    return { email_id: id, ...shared };
  }

  /** Answer the next request with this HTTP response instead of handling it. */
  respondNext(status: number, body: Json | string): void {
    this.queued.push({ status, body });
  }

  /** Make the next request fail before any response arrives. */
  failNext(error: Error): void {
    this.queued.push(error);
  }

  /** Never answer the next request; it ends when the caller gives up. */
  hangNext(): void {
    this.queued.push('hang');
  }

  /** How many messages went out carrying this tag value. */
  deliveries(tagValue: string): number {
    return this.emails.filter(({ body }) => Array.isArray(body.tags) && body.tags.some((tag: unknown) => record(tag).value === tagValue)).length;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const raw = await request.text();
    const recorded: RecordedRequest = {
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: raw ? record(JSON.parse(raw)) : undefined,
    };
    this.requests.push(recorded);

    const next = this.queued.shift();
    if (next === 'hang') {
      // The caller's own signal: the one a Request derives from it can be garbage collected before it fires.
      const signal = init!.signal!;
      await new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    }
    if (next instanceof Error) throw next;
    const reply = typeof next === 'object' ? next : this.handle(recorded);
    return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status });
  };

  private handle({ method, url, headers, body }: RecordedRequest): Reply {
    const apiKey = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1];
    if (!apiKey) return errorReply(401, 'missing_api_key', 'Missing API key in the authorization header');
    const account = this.accounts.get(apiKey);
    if (!account) return errorReply(403, 'invalid_api_key', 'API key is invalid');

    const { pathname } = new URL(url);
    if (method === 'GET' && pathname === '/domains') {
      if (account.sendingOnly) return errorReply(401, 'restricted_api_key', 'This API key is restricted to only send emails');
      return { status: 200, body: { object: 'list', has_more: false, data: [...account.domains].map((name) => ({ id: randomUUID(), name, status: 'verified' })) } };
    }
    const receivedId = /^\/emails\/receiving\/([^/]+)$/.exec(pathname)?.[1];
    if (method === 'GET' && receivedId) {
      if (account.sendingOnly) return errorReply(401, 'restricted_api_key', 'This API key is restricted to only send emails');
      const email = this.received.get(receivedId);
      return email ? { status: 200, body: email } : errorReply(404, 'not_found', 'Email not found');
    }
    if (method === 'POST' && pathname === '/emails') return this.sendEmail(apiKey, account, headers['idempotency-key'], body ?? {});
    return errorReply(404, 'not_found', 'The requested endpoint does not exist');
  }

  private sendEmail(apiKey: string, account: Account, key: string | undefined, body: Json): Reply {
    const fingerprint = JSON.stringify(body);
    const earlier = key ? account.idempotency.get(key) : undefined;
    if (earlier) {
      if (earlier.fingerprint === fingerprint) return { status: 200, body: { id: earlier.id } };
      return errorReply(409, 'invalid_idempotent_request', 'This idempotency key has already been used with a different payload');
    }
    const from = addressOf(body.from);
    if (!isAddress(from)) return invalidField('from');
    if (!Array.isArray(body.to) || !body.to.every((to) => isAddress(addressOf(to)))) return invalidField('to');
    const domain = from.split('@')[1]!;
    if (!account.domains.has(domain)) {
      return errorReply(403, 'validation_error', `The ${domain} domain is not verified. Please, add and verify your domain on https://resend.com/domains`);
    }
    const id = randomUUID();
    this.emails.push({ id, apiKey, body });
    if (key) account.idempotency.set(key, { fingerprint, id });
    return { status: 200, body: { id } };
  }
}
