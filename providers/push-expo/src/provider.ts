import type { PushInput, PushProvider, PushReceipt, PushResult } from '@openjim/provider-kit';
import { mapNotificationError, mapRequestError, type ExpoErrorBody } from './errors.js';

export interface ExpoPushProviderOptions {
  /** Needed once "enhanced security for push notifications" is switched on for the Expo account. */
  accessToken?: string;
  /** Replaces the global fetch, for tests. */
  fetch?: typeof fetch;
  /** How long to wait for a whole answer. Default 15 seconds, longer than Node's own 10-second limit for connecting. */
  timeoutMs?: number;
  /** Default https://exp.host */
  baseUrl?: string;
}

/** What Expo takes in one request, from its own SDK. */
export const SEND_LIMIT = 100;
export const RECEIPT_LIMIT = 300;
/** The Android channel the app creates. A notification for one it does not have is shown in a fallback channel. */
export const CHANNEL_ID = 'default';

interface Answer {
  data?: unknown;
  errors?: Array<{ code?: string; details?: unknown }>;
}

const chunks = <T>(items: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** True only when no connection was ever made, so the request cannot have left. */
function neverConnected(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined;
  if (!(cause instanceof Error)) return false;
  const isConnectError = (e: unknown) => {
    const { code, syscall } = e as { code?: unknown; syscall?: unknown };
    return code === 'UND_ERR_CONNECT_TIMEOUT' || syscall === 'connect' || syscall === 'getaddrinfo';
  };
  // Node tries every address of the host and reports the failures together.
  return cause instanceof AggregateError && cause.errors.length ? cause.errors.every(isConnectError) : isConnectError(cause);
}

export class ExpoPushProvider implements PushProvider {
  readonly id = 'expo';
  readonly displayName = 'Expo';
  readonly channel = 'push';

  private readonly accessToken: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(options: ExpoPushProviderOptions = {}) {
    this.accessToken = options.accessToken;
    this.fetchFn = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.baseUrl = (options.baseUrl ?? 'https://exp.host').replace(/\/+$/, '');
  }

  isToken(token: string): boolean {
    return /^Expo(nent)?PushToken\[[^\s[\]]{1,200}\]$/.test(token);
  }

  async send(inputs: readonly PushInput[]): Promise<PushResult[]> {
    const results: PushResult[] = [];
    for (const chunk of chunks(inputs, SEND_LIMIT)) results.push(...(await this.sendTogether(chunk)));
    return results;
  }

  private async sendTogether(inputs: PushInput[]): Promise<PushResult[]> {
    const all = (result: PushResult) => inputs.map(() => result);
    let response: Response;
    let answer: Answer;
    try {
      response = await this.request('send', inputs.map(toMessage));
    } catch (err) {
      if (neverConnected(err)) return all({ status: 'rejected', reason: 'unavailable', retryable: true, message: 'Could not connect to Expo' });
      return all({ status: 'unknown', message: 'Expo did not answer' });
    }
    try {
      answer = (await response.json()) as Answer;
    } catch {
      // Refused is refused, whatever the page says. A success that cannot be read has sent them.
      return all(response.ok ? { status: 'unknown', message: 'Expo’s answer could not be read' } : mapRequestError(response.status, undefined));
    }
    if (!response.ok || answer.errors?.length) {
      const error = answer.errors?.[0];
      const refused = mapRequestError(response.ok ? 400 : response.status, error?.code);
      // One that Expo does not like spoils the whole request, and so do phones with the apps of different publishers.
      if (inputs.length === 1 || refused.reason !== 'unknown') return all(refused);
      return this.sendApart(inputs, error?.code === 'PUSH_TOO_MANY_EXPERIENCE_IDS' ? error.details : undefined);
    }
    const tickets = answer.data;
    if (!Array.isArray(tickets) || tickets.length !== inputs.length) return all({ status: 'unknown', message: 'Expo’s answer could not be read' });
    return tickets.map((ticket: ExpoErrorBody & { status?: string; id?: unknown }) =>
      ticket.status === 'ok' && typeof ticket.id === 'string' ? { status: 'accepted', receiptId: ticket.id } : mapNotificationError(ticket),
    );
  }

  /** Again in smaller requests: one for each project, when Expo has said which token belongs to which, or else in halves. */
  private async sendApart(inputs: PushInput[], projects: unknown): Promise<PushResult[]> {
    const project = new Map<string, string>();
    for (const [name, tokens] of Object.entries((projects ?? {}) as Record<string, unknown>)) {
      if (Array.isArray(tokens)) for (const token of tokens) project.set(String(token), name);
    }
    const byProject = [...new Set(inputs.map((i) => project.get(i.token)))].map((name) => inputs.filter((i) => project.get(i.token) === name));
    const half = Math.ceil(inputs.length / 2);
    const parts = byProject.length > 1 ? byProject : [inputs.slice(0, half), inputs.slice(half)];
    const results = new Map<PushInput, PushResult>();
    for (const part of parts) (await this.sendTogether(part)).forEach((result, i) => results.set(part[i]!, result));
    return inputs.map((i) => results.get(i)!);
  }

  async receipts(receiptIds: readonly string[]): Promise<Map<string, PushReceipt>> {
    const known = new Map<string, PushReceipt>();
    for (const ids of chunks(receiptIds, RECEIPT_LIMIT)) {
      const response = await this.request('getReceipts', { ids });
      const answer = (response.ok ? await response.json() : {}) as Answer;
      if (!answer.data || typeof answer.data !== 'object') throw new Error(`Expo did not give the receipts (HTTP ${response.status})`);
      for (const [id, receipt] of Object.entries(answer.data as Record<string, ExpoErrorBody & { status?: string }>)) {
        known.set(id, receipt.status === 'ok' ? { status: 'delivered' } : mapNotificationError(receipt));
      }
    }
    return known;
  }

  private request(path: 'send' | 'getReceipts', body: unknown): Promise<Response> {
    return this.fetchFn(`${this.baseUrl}/--/api/v2/push/${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}) },
      body: JSON.stringify(body),
      // Following a redirect could repeat the send, or take the tokens elsewhere.
      redirect: 'manual',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }
}

const toMessage = (input: PushInput) => ({
  to: input.token,
  title: input.title,
  body: input.body,
  data: input.data,
  sound: 'default',
  channelId: CHANNEL_ID,
  priority: input.urgent ? 'high' : 'default',
  ...(input.expiresAt ? { expiration: Math.floor(input.expiresAt.getTime() / 1000) } : {}),
  // On iOS and on Android: one sent again takes the place of the first.
  collapseId: input.messageId,
  tag: input.messageId,
});
