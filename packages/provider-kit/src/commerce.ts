import type { CredentialField, Money, RawWebhookRequest } from './payments.js';

/**
 * Port to a point of sale a gym uses next to OpenJim's own till. It knows the
 * same products and counts the same shelves, so the two have to be kept alike.
 *
 * OpenJim decides which side wins, what is linked with what, and what to do
 * about a difference. An adapter only reads and writes. What an outside system
 * reports by webhook is never taken as a fact: it says that something changed,
 * and OpenJim then reads how things are. Reports that are late, repeated or out
 * of order therefore do no harm.
 */

export interface OutsideLocation {
  id: string;
  name: string;
  currency: string;
  /** False when the outside system no longer sells there. */
  active: boolean;
}

export interface OutsideAccount {
  /** Stays the same for one account. Another one means that every id OpenJim has stored is meaningless. */
  accountId: string;
  locations: OutsideLocation[];
}

export interface OutsideVariant {
  id: string;
  /** What OpenJim called it when it wrote it there. */
  reference: string | null;
  /** Null for an item that comes in one kind only. */
  name: string | null;
  sku: string | null;
  barcode: string | null;
  /** What one costs at the locations asked for. `varies` when that differs between them, null when it is typed in at the till. */
  price: Money | 'varies' | null;
  /** Whether its stock is counted: at every location asked for, at none, or at some. */
  counted: 'all' | 'some' | 'none';
  /** False when it is not sold at any location asked for. */
  active: boolean;
}

export interface OutsideItem {
  id: string;
  name: string;
  /** Plain text. */
  description: string | null;
  /** False when it is put away, or not sold at any location asked for. */
  active: boolean;
  /** Why OpenJim cannot sell it, in words, e.g. that it is sold by weight. */
  unsupported?: string;
  /** Every variant it has, in order. One that is missing no longer exists. */
  variants: OutsideVariant[];
}

export interface SaveItemInput {
  /** Leave out to create the item. */
  itemId?: string;
  /** The same for every attempt to create one item, so that a repeated request does not create it twice. */
  key: string;
  /** Where it is sold. Other locations of the account are left as they are. */
  locationIds: string[];
  name: string;
  description: string | null;
  active: boolean;
  counted: boolean;
  /** Variants the outside system has and that are not listed stay as they are. */
  variants: {
    /** Leave out to create the variant. */
    id?: string;
    reference: string;
    name: string | null;
    sku: string | null;
    barcode: string | null;
    price: Money;
    active: boolean;
  }[];
}

export interface StockPlace {
  variantId: string;
  locationId: string;
}

export interface StockCount extends StockPlace {
  /** Not a whole number for what is sold by weight or length. */
  quantity: number;
  /** When it last changed, on the outside system's clock. */
  asOf: Date;
}

/** Something sold or brought back at the outside system's own till. */
export interface OutsideSale extends StockPlace {
  /** Stays the same however often it is listed. */
  id: string;
  /** Added to the stock: negative for a sale. */
  quantity: number;
  at: Date;
}

export interface StockChangeInput extends StockPlace {
  /** The same for every attempt at one change. The outside system must apply it once. */
  key: string;
  /** Added to the stock; negative takes away. */
  quantity: number;
  /** What it is written down as. It makes no difference to the count. */
  as: 'sold' | 'returned' | 'corrected';
  firstSentAt: Date;
}

export type CommerceEvent = { type: 'catalogue.changed' } | { type: 'stock.changed' };

/** The outside system turned this one request down, and would again. The message is fit to show to staff. */
export class CommerceRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommerceRefusedError';
  }
}

/** Nothing can be read or written until a person looks at the connection. The message is fit to show to staff. */
export class CommerceAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommerceAccessError';
  }
}

/** Every method throws one of the two errors above, or any other for trouble that may pass. */
export interface CommerceProvider {
  /** Stable identifier, e.g. "square". The same as the payment adapter's when both use one set of keys and one webhook address. */
  readonly id: string;
  readonly displayName: string;
  readonly credentialFields?: readonly CredentialField[];
  verifyCredentials?(credentials: Record<string, string>, gym?: { currency: string }): Promise<Record<string, string> | void>;
  /** What the gym has to subscribe its webhook to over there, by the outside system's own names. */
  readonly webhookEvents: readonly string[];

  readAccount(orgId: string): Promise<OutsideAccount>;
  /** Everything that is or was sold there, except what no longer exists. */
  listItems(orgId: string, locationIds: string[]): Promise<OutsideItem[]>;
  /** Which of these items were deleted. One that is missing from `listItems` for another reason is not in the answer. */
  findDeleted(orgId: string, itemIds: string[]): Promise<string[]>;
  saveItem(orgId: string, input: SaveItemInput): Promise<OutsideItem>;

  /** What is on hand. A place where the variant was never counted is left out. */
  readStock(orgId: string, variantIds: string[], locationIds: string[]): Promise<StockCount[]>;
  /** What the outside system's own till sold and took back since then, without what OpenJim wrote there. */
  listSales(orgId: string, variantIds: string[], locationIds: string[], since: Date): Promise<OutsideSale[]>;
  /** Answers with the count after the change, where the outside system says. */
  changeStock(orgId: string, input: StockChangeInput): Promise<StockCount | undefined>;

  /** Check that a request is genuine and say what it reports. Throws WebhookVerificationError. Events of no interest give an empty list. */
  parseWebhook(request: RawWebhookRequest): Promise<CommerceEvent[]>;
}

/** The outside systems this installation can connect. */
export class CommerceRegistry {
  private readonly providers = new Map<string, CommerceProvider>();

  register(provider: CommerceProvider): this {
    this.providers.set(provider.id, provider);
    return this;
  }

  find(id: string): CommerceProvider | undefined {
    return this.providers.get(id);
  }

  list(): CommerceProvider[] {
    return [...this.providers.values()];
  }
}
