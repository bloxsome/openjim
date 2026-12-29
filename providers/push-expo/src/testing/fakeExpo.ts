export interface ExpoMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, string>;
  [field: string]: unknown;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export class FakeExpo {
  /** Every request, with how many notifications or receipt ids it held. */
  readonly requests: Array<{ path: string; count: number; headers: Record<string, string> }> = [];
  readonly arrived: ExpoMessage[] = [];
  /** Phones a ticket refuses with this error, and ones only the receipt does. */
  readonly ticketErrors = new Map<string, string>();
  readonly receiptErrors = new Map<string, string>();
  /** Tokens whose form Expo does not accept, which fails the whole request. */
  readonly invalid = new Set<string>();
  /** The project of a token, where it is not the usual one. */
  readonly projects = new Map<string, string>();
  /** Tokens for which the answer gets lost after Expo has taken the request. */
  readonly lost = new Set<string>();
  /** Answers the next request instead, or makes it fail. */
  next: Array<() => Response> = [];
  accessToken: string | undefined;
  private readonly receipts = new Map<string, string>();
  private counter = 0;

  readonly fetch: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.replace('/--/api/v2/push/', '');
    const headers = init!.headers as Record<string, string>;
    const body = JSON.parse(String(init!.body)) as unknown;
    this.requests.push({ path, count: path === 'send' ? (body as unknown[]).length : (body as { ids: unknown[] }).ids.length, headers });
    const instead = this.next.shift();
    if (instead) return instead();
    if (this.accessToken && headers['Authorization'] !== `Bearer ${this.accessToken}`) return json(403, { errors: [{ code: 'FORBIDDEN', message: 'Insufficient permissions' }] });
    return path === 'send' ? this.send(body as ExpoMessage[]) : this.answerReceipts((body as { ids: string[] }).ids);
  };

  private send(messages: ExpoMessage[]): Response {
    if (messages.length > 100) return json(400, { errors: [{ code: 'PUSH_TOO_MANY_NOTIFICATIONS', message: 'Too many' }] });
    if (messages.some((m) => this.invalid.has(m.to))) return json(400, { errors: [{ code: 'VALIDATION_ERROR', message: 'Not a valid Expo push token' }] });
    const details: Record<string, string[]> = {};
    for (const { to } of messages) (details[this.projects.get(to) ?? '@gym/app'] ??= []).push(to);
    if (Object.keys(details).length > 1) return json(400, { errors: [{ code: 'PUSH_TOO_MANY_EXPERIENCE_IDS', message: 'Different projects', details }] });
    const data = messages.map((m) => {
      const error = this.ticketErrors.get(m.to);
      if (error) return { status: 'error', message: `"${m.to}" is not a registered push notification recipient`, details: { error, expoPushToken: m.to } };
      this.arrived.push(m);
      const id = `ticket-${++this.counter}`;
      this.receipts.set(id, m.to);
      return { status: 'ok', id };
    });
    if (messages.some((m) => this.lost.has(m.to))) throw new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', syscall: 'read' }) });
    return json(200, { data });
  }

  private answerReceipts(ids: string[]): Response {
    if (ids.length > 300) return json(400, { errors: [{ code: 'PUSH_TOO_MANY_RECEIPTS', message: 'Too many' }] });
    const data: Record<string, unknown> = {};
    for (const id of ids) {
      const token = this.receipts.get(id);
      if (!token) continue;
      const error = this.receiptErrors.get(token);
      data[id] = error ? { status: 'error', message: `The recipient ${token} is not registered with FCM`, details: { error } } : { status: 'ok' };
    }
    return json(200, { data });
  }
}
