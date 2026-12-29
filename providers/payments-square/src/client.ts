/** The parts of Square's API objects this adapter reads, as they travel in JSON. */
export interface SquareMoney {
  amount?: number | null;
  currency?: string;
}

export interface SquareErrorDetail {
  category: string;
  code: string;
  /** Written for developers, not for the person paying. */
  detail?: string;
  field?: string;
}

export interface SquareLocation {
  id?: string;
  name?: string | null;
  status?: string;
  capabilities?: string[];
  currency?: string;
  merchant_id?: string;
}

export interface SquareCard {
  id?: string;
  card_brand?: string;
  last_4?: string;
  exp_month?: number | null;
  exp_year?: number | null;
  customer_id?: string | null;
  enabled?: boolean;
}

export interface SquarePayment {
  id?: string;
  /** APPROVED, PENDING, COMPLETED, CANCELED or FAILED. */
  status?: string;
  amount_money?: SquareMoney;
  /** amount_money and any tip. */
  total_money?: SquareMoney;
  refunded_money?: SquareMoney;
  card_details?: { errors?: SquareErrorDetail[] };
  reference_id?: string;
}

export interface SquareRefund {
  id?: string;
  /** PENDING, COMPLETED, REJECTED or FAILED. */
  status?: string | null;
  payment_id?: string | null;
  amount_money?: SquareMoney;
}

/** An object of the catalogue. A write replaces the whole of it, so what this adapter does not know is carried along. */
export interface SquareCatalogObject {
  type?: string;
  id: string;
  version?: number;
  is_deleted?: boolean;
  present_at_all_locations?: boolean;
  present_at_location_ids?: string[];
  absent_at_location_ids?: string[];
  [other: string]: unknown;
}

export interface SquareItem extends SquareCatalogObject {
  item_data?: {
    name?: string | null;
    description?: string | null;
    description_html?: string | null;
    /** Written by Square from the HTML. */
    description_plaintext?: string;
    product_type?: string;
    is_archived?: boolean | null;
    variations?: SquareVariation[] | null;
    [other: string]: unknown;
  };
}

export interface SquareVariation extends SquareCatalogObject {
  item_variation_data?: {
    item_id?: string | null;
    name?: string | null;
    sku?: string | null;
    upc?: string | null;
    pricing_type?: string;
    price_money?: SquareMoney;
    location_overrides?: SquareLocationOverride[] | null;
    track_inventory?: boolean | null;
    /** Not shown to anyone; free for applications to use. */
    user_data?: string | null;
    measurement_unit_id?: string | null;
    stockable?: boolean | null;
    [other: string]: unknown;
  };
}

export interface SquareLocationOverride {
  location_id?: string | null;
  price_money?: SquareMoney;
  pricing_type?: string;
  track_inventory?: boolean | null;
  [other: string]: unknown;
}

export interface SquareCount {
  catalog_object_id?: string | null;
  location_id?: string | null;
  state?: string;
  /** A decimal in a string. */
  quantity?: string | null;
  calculated_at?: string;
}

export interface SquareAdjustment {
  id?: string;
  reference_id?: string | null;
  from_state?: string;
  to_state?: string;
  from_location_id?: string | null;
  to_location_id?: string | null;
  catalog_object_id?: string | null;
  quantity?: string | null;
  occurred_at?: string | null;
  /** When Square received it. A register that was offline reports later than it sold. */
  created_at?: string;
  source?: { application_id?: string | null };
  transaction_id?: string;
  refund_id?: string;
}

/** Square answered, and the answer was no. */
export class SquareApiError extends Error {
  constructor(
    readonly status: number,
    readonly errors: SquareErrorDetail[],
    readonly body: Record<string, unknown>,
  ) {
    super(`Square refused the request (HTTP ${status}${errors.length ? `, ${errors.map((e) => e.code).join(', ')}` : ''})`);
    this.name = 'SquareApiError';
  }

  has(...codes: string[]): boolean {
    return this.errors.some((e) => codes.includes(e.code));
  }

  /** Square does not accept the access token, or not for this. Something in between can answer with the same status, but not with this category. */
  get refusesAccess(): boolean {
    return (this.status === 401 || this.status === 403) && this.errors.some((e) => e.category === 'AUTHENTICATION_ERROR');
  }

  /** Square turned the request itself down. Anything else (keys, rate limits, Square's own trouble) says nothing about it. */
  get isRefusal(): boolean {
    return this.status >= 400 && this.status < 500 && ![401, 403, 408, 429].includes(this.status);
  }
}

export const LIVE_URL = 'https://connect.squareup.com';
export const SANDBOX_URL = 'https://connect.squareupsandbox.com';

/** The version of Square's API whose requests and answers this adapter was written against. */
const API_VERSION = '2026-12-16';

export interface SquareClientOptions {
  baseUrl: string;
  accessToken: string;
  fetch: typeof fetch;
  timeoutMs: number;
  maxNetworkRetries: number;
  retryDelayMs: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export class SquareClient {
  constructor(private readonly options: SquareClientOptions) {}

  /**
   * Call Square, again after a lost connection, a rate limit or trouble at
   * Square's end. Repeating is safe: everything sent here that creates
   * something carries an idempotency key.
   */
  async request<T extends object>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.send(method, path, body)) as T;
      } catch (err) {
        const refused = err instanceof SquareApiError && err.status < 500 && err.status !== 408 && err.status !== 429;
        if (refused || attempt >= this.options.maxNetworkRetries) throw err;
        await new Promise((resolve) => setTimeout(resolve, this.options.retryDelayMs * 2 ** attempt * (0.5 + Math.random() / 2)));
      }
    }
  }

  private async send(method: string, path: string, body: object | undefined): Promise<Record<string, unknown>> {
    const { baseUrl, accessToken, timeoutMs } = this.options;
    let status: number;
    let raw: string;
    try {
      const response = await this.options.fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          'square-version': API_VERSION,
          'user-agent': 'openjim',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = response.status;
      raw = await response.text();
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
      throw new Error(timedOut ? `Square did not answer within ${timeoutMs} ms` : 'The connection to Square failed', { cause });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Proxies in front of the API answer in HTML. The status still counts.
    }
    const answer = isRecord(parsed) ? parsed : undefined;
    if (status < 200 || status >= 300) {
      throw new SquareApiError(status, Array.isArray(answer?.errors) ? (answer.errors as SquareErrorDetail[]) : [], answer ?? {});
    }
    if (!answer) throw new Error('Square sent an answer that is not JSON');
    return answer;
  }
}

/** Every entry of a list, however many pages Square splits it into. */
export async function* pages<T>(client: SquareClient, path: string, key: string, query: Record<string, string>): AsyncGenerator<T> {
  let cursor: string | undefined;
  do {
    const search = new URLSearchParams(cursor ? { ...query, cursor } : query);
    const page = await client.request<Record<string, unknown>>('GET', `${path}?${search}`);
    yield* (page[key] as T[] | undefined) ?? [];
    cursor = page.cursor as string | undefined;
  } while (cursor);
}

/** The same for lists that are asked for by POST. */
export async function* searchPages<T>(client: SquareClient, path: string, key: string, query: object): AsyncGenerator<T> {
  let cursor: string | undefined;
  do {
    const page = await client.request<Record<string, unknown>>('POST', path, cursor ? { ...query, cursor } : query);
    yield* (page[key] as T[] | undefined) ?? [];
    cursor = page.cursor as string | undefined;
  } while (cursor);
}
