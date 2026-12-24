import { z } from 'zod';

const id = z.uuid();
const minorUnits = z.number().int().min(0).max(100_000_000);
const name = z.string().trim().min(1).max(120);
/** An empty box in a form means "none". */
const optionalText = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null);
const reason = z.string().trim().min(1).max(200);
const quantity = z.number().int().min(1).max(9999);
const NamedRef = z.object({ id, name: z.string() });

// Products ---------------------------------------------------------------------

export const ProductCategory = z.object({ id, name: z.string() });
export const ProductCategoryBody = z.object({ name });

export const StockLevel = z.object({
  locationId: id,
  /** The sum of the stock ledger. Below zero when more was sold than was there, which only happens where the product allows it. */
  onHand: z.number().int(),
});

export const ProductVariant = z.object({
  id,
  size: z.string().nullable(),
  color: z.string().nullable(),
  sku: z.string().nullable(),
  barcode: z.string().nullable(),
  /** The listed price, before any tax that is added on top. */
  priceAmount: z.number().int(),
  taxRateId: id.nullable(),
  /** What one costs with tax. */
  totalAmount: z.number().int(),
  lowStockThreshold: z.number().int().nullable(),
  /** What one costs the gym, without sales tax. Null when nobody has said; left out for roles that may not see it. */
  costAmount: z.number().int().nullable().optional(),
  active: z.boolean(),
  /** One entry per location that has ever had any. Empty when stock is not counted. */
  stock: z.array(StockLevel),
});

export const Product = z.object({
  id,
  orgId: id,
  name: z.string(),
  description: z.string().nullable(),
  category: NamedRef.nullable(),
  currency: z.string(),
  /** False for what is never counted, such as a coffee. */
  trackStock: z.boolean(),
  /** Sell it even when the ledger says there is none left. */
  allowOversell: z.boolean(),
  active: z.boolean(),
  /** The outside till, by its id, that decides its name, price, variants and stock. Null when that is done here. */
  keptIn: z.string().nullable(),
  variants: z.array(ProductVariant),
});

export const ProductVariantBody = z.object({
  /** The variant to change. Leave out to add one. */
  id: id.optional(),
  size: optionalText(40).default(null),
  color: optionalText(40).default(null),
  sku: optionalText(60).default(null),
  barcode: optionalText(60).default(null),
  priceAmount: minorUnits,
  taxRateId: id.nullable().default(null),
  lowStockThreshold: z.number().int().min(0).max(100_000).nullable().default(null),
  /** What one costs the gym, without sales tax. Copied to each sale, for the margin in the reports. */
  costAmount: minorUnits.nullable().default(null),
});

export const ProductBody = z.object({
  name,
  description: optionalText(2000).default(null),
  categoryId: id.nullable().default(null),
  trackStock: z.boolean().default(true),
  allowOversell: z.boolean().default(false),
  /** All of them, in the order to show them. One left out is no longer sold; its history stays. */
  variants: z.array(ProductVariantBody).min(1).max(100),
});
export const UpdateProductBody = ProductBody.extend({ active: z.boolean() });

// Stock ------------------------------------------------------------------------

export const StockMovementKind = z.enum(['received', 'sold', 'returned', 'adjusted', 'transferred']);

export const StockMovement = z.object({
  id,
  variantId: id,
  productName: z.string(),
  variantName: z.string().nullable(),
  location: NamedRef,
  kind: StockMovementKind,
  /** Added to what is on hand; negative takes away. */
  quantity: z.number().int(),
  reason: z.string().nullable(),
  saleId: id.nullable(),
  /** The outside till, by its id, where it was sold, returned or counted. Null when that was here. */
  source: z.string().nullable(),
  /** Null when the system did it, for example because a charge failed. */
  by: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

const stockLines = z
  .array(z.object({ variantId: id, quantity }))
  .min(1)
  .max(200);

/** A change to the stock by hand. Repeat a request whose answer was lost with the same requestId. */
export const StockChangeBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('receive'), requestId: id, locationId: id, lines: stockLines, reason: reason.optional() }),
  z.object({ kind: z.literal('transfer'), requestId: id, locationId: id, toLocationId: id, lines: stockLines, reason: reason.optional() }),
  z.object({
    kind: z.literal('adjust'),
    requestId: id,
    locationId: id,
    variantId: id,
    /** Negative takes away. */
    quantity: z
      .number()
      .int()
      .min(-9999)
      .max(9999)
      .refine((q) => q !== 0, 'Say how many to add or take away'),
    reason,
  }),
]);

export const Stocktake = z.object({
  id,
  location: NamedRef,
  status: z.enum(['open', 'finished', 'canceled']),
  startedBy: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  /** How many variants have been counted. */
  countedVariants: z.number().int(),
});

export const StocktakeCount = z.object({
  variantId: id,
  counted: z.number().int(),
  /** What the ledger said when this was counted. The difference is what finishing the stocktake records. */
  expected: z.number().int(),
});
export const StocktakeDetail = Stocktake.extend({ counts: z.array(StocktakeCount) });
export const StartStocktakeBody = z.object({ locationId: id });
/** Null takes a count back. */
export const StocktakeCountBody = z.object({ counted: z.number().int().min(0).max(1_000_000).nullable() });

// The till ---------------------------------------------------------------------

export const TillItem = z.object({
  variantId: id,
  productId: id,
  /** "T-shirt (M, black)". */
  name: z.string(),
  productName: z.string(),
  variantName: z.string().nullable(),
  category: NamedRef.nullable(),
  sku: z.string().nullable(),
  barcode: z.string().nullable(),
  /** What one costs with tax. */
  totalAmount: z.number().int(),
  currency: z.string(),
  /** What is left at this location. Null when it is not counted. */
  onHand: z.number().int().nullable(),
  /** True when it can be sold whatever `onHand` says. */
  allowOversell: z.boolean(),
});

export const Till = z.object({
  items: z.array(TillItem),
  /** What sold most here in the last 30 days, best first. */
  bestSellers: z.array(id),
  /** Card readers at this location. Empty when the payment provider cannot take a card in person. */
  readers: z.array(NamedRef),
});

export const TillCustomer = z.object({
  id,
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullable(),
  /** Stored methods that can be charged now, the usual one first. Last come those of whoever pays for their family, with that name in `owner`. */
  paymentMethods: z.array(z.object({ id, kind: z.string(), brand: z.string().nullable(), last4: z.string().nullable(), owner: z.string().nullable() })),
  /** The next renewal a purchase on account would be charged with. Null when there is none. */
  nextRenewal: z.iso.datetime().nullable(),
  /** Whose stored method that renewal is charged to, when it is not their own. */
  renewalPaidBy: z.string().nullable(),
});

const Discount = z.object({ amount: z.number().int().min(1).max(100_000_000), reason });

const CartBody = z.object({
  locationId: id,
  personId: id.nullable(),
  lines: z
    .array(
      z.object({
        variantId: id,
        quantity,
        /** Taken off the whole line, before tax. */
        discount: Discount.optional(),
      }),
    )
    .min(1)
    .max(100),
  /** Taken off the whole sale, before tax: shared over the lines in proportion to their price. */
  discount: Discount.optional(),
});

export const QuoteBody = CartBody;
export const Quote = z.object({
  lines: z.array(
    z.object({
      variantId: id,
      name: z.string(),
      quantity: z.number().int(),
      /** Quantity × the listed price. */
      listedAmount: z.number().int(),
      /** This line's own discount and its share of the sale's. */
      discountAmount: z.number().int(),
      /** What the line adds to the total, tax included. */
      amount: z.number().int(),
      /** What is left when it is fewer than asked for and the product may not be oversold; otherwise null. */
      onlyLeft: z.number().int().nullable(),
    }),
  ),
  discountAmount: z.number().int(),
  taxAmount: z.number().int(),
  amount: z.number().int(),
  currency: z.string(),
});

export const SalePayment = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cash') }),
  /** A card terminal OpenJim does not talk to; the payment is only recorded. */
  z.object({ type: z.literal('terminal'), note: z.string().trim().max(200).optional() }),
  z.object({ type: z.literal('method'), paymentMethodId: id }),
  z.object({ type: z.literal('reader'), readerId: id }),
  /** On the person's account, charged when their membership next renews. */
  z.object({ type: z.literal('account') }),
]);

/** Repeat a request whose answer was lost with the same requestId; use a new one for every other sale. */
export const CreateSaleBody = CartBody.extend({
  requestId: id,
  payment: SalePayment,
  /** The total the buyer was told. The sale is refused when prices have changed since. */
  expectedAmount: z.number().int().min(0),
});

export const SaleStatus = z.enum([
  'paid',
  /** Waiting for the buyer at the card reader. */
  'at_reader',
  /** A bank debit, or a charge whose answer was lost. */
  'settling',
  'on_account',
  /** Handed over, but the money did not come. */
  'unpaid',
  'written_off',
  /** The payment did not go through and nothing was sold, or everything was brought back before it was paid. */
  'void',
]);

export const Sale = z.object({
  id,
  invoiceId: id,
  status: SaleStatus,
  description: z.string(),
  location: NamedRef,
  /** Null for a walk-in. */
  person: NamedRef.nullable(),
  soldBy: z.string().nullable(),
  amount: z.number().int(),
  refundedAmount: z.number().int(),
  currency: z.string(),
  createdAt: z.iso.datetime(),
});

export const SaleDetail = Sale.extend({
  taxAmount: z.number().int(),
  lines: z.array(
    z.object({
      id,
      variantId: id.nullable(),
      description: z.string(),
      quantity: z.number().int(),
      returnedQuantity: z.number().int(),
      unitAmount: z.number().int(),
      discountAmount: z.number().int(),
      discountReason: z.string().nullable(),
      amount: z.number().int(),
      /** What bringing back all that is left of this line would give back. */
      refundableAmount: z.number().int(),
    }),
  ),
  /** How it was paid: `cash`, `terminal`, `reader`, `method` or `account`. Null when it cost nothing. */
  paidWith: z.enum(['cash', 'terminal', 'reader', 'method', 'account']).nullable(),
  /** Why the last attempt to collect the money failed, in words. */
  problem: z.string().nullable(),
});

export const ReturnBody = z.object({
  requestId: id,
  lines: z
    .array(
      z.object({
        lineId: id,
        quantity,
        /** False when it cannot be sold again. */
        restock: z.boolean(),
      }),
    )
    .min(1)
    .max(100),
  /** Give back less than what was paid for these. Omit to give back all of it, or as much as is left of the payment. */
  refundAmount: minorUnits.optional(),
  reason: reason.optional(),
});

export const SendReceiptBody = z.object({ email: z.email().max(254) });
export const SentReceipt = z.object({
  /** Why it will not be sent, when it will not. */
  problem: z.string().nullable(),
});

export const SalesSummary = z.object({
  /** The day, in the location's time zone. */
  date: z.iso.date(),
  currency: z.string(),
  salesCount: z.number().int(),
  itemsSold: z.number().int(),
  soldAmount: z.number().int(),
  discountAmount: z.number().int(),
  taxAmount: z.number().int(),
  refundedAmount: z.number().int(),
  /** One entry per way of paying that was used. */
  byPayment: z.array(
    z.object({
      type: z.enum(['cash', 'terminal', 'reader', 'method', 'account', 'other']),
      salesCount: z.number().int(),
      soldAmount: z.number().int(),
      /** Given back this day, also for sales of other days. */
      refundedAmount: z.number().int(),
    }),
  ),
  /** Of soldAmount, what has not arrived: on account, settling, or unpaid. */
  outstandingAmount: z.number().int(),
});

// Card readers -----------------------------------------------------------------

export const CardReader = z.object({
  id,
  label: z.string(),
  location: NamedRef,
  /** Null when the payment provider could not be asked, or no longer knows the reader. */
  online: z.boolean().nullable(),
});

export const CardReaders = z.object({
  /** False when the payment provider in use cannot take cards in person. */
  supported: z.boolean(),
  readers: z.array(CardReader),
  /** Readers the provider knows that are not connected to a location here yet. */
  available: z.array(z.object({ providerReaderId: z.string(), label: z.string() })),
});

export const ConnectReaderBody = z.object({
  locationId: id,
  label: z.string().trim().min(1).max(60),
  /** Either the code a new reader shows on its screen, or one the provider already knows. */
  reader: z.union([z.object({ registrationCode: z.string().trim().min(1).max(200) }), z.object({ providerReaderId: z.string().min(1).max(200) })]),
});
