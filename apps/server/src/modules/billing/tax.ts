/**
 * Sales tax arithmetic, in whole minor units only.
 *
 * Tax is rounded once per invoice line, on the line's full amount, to the
 * nearest minor unit with halves away from zero, so that the line for a credit
 * or a return is exactly the negative of the sale. An invoice's tax and total
 * are the sums of its lines and are never rounded again.
 */

/** Rates are stored in millionths of the price: 8.875% is 88 750. */
const WHOLE = 1_000_000;

export interface TaxTerms {
  ratePpm: number;
  /** True when the listed price contains the tax. */
  inclusive: boolean;
}

export const toPercentage = (ratePpm: number): number => ratePpm / 10_000;
export const toRatePpm = (percentage: number): number => Math.round(percentage * 10_000);

/** amount × numerator / denominator, rounded half away from zero. BigInt because the product can exceed 2^53. */
export function share(amount: number, numerator: number, denominator: number): number {
  const product = BigInt(Math.abs(amount)) * BigInt(numerator);
  const rounded = Number((product * 2n + BigInt(denominator)) / (BigInt(denominator) * 2n));
  return amount < 0 && rounded !== 0 ? -rounded : rounded;
}

/** The tax in, or on top of, a listed amount. */
export function taxOn(listed: number, tax: TaxTerms | null): number {
  if (!tax) return 0;
  return share(listed, tax.ratePpm, tax.inclusive ? WHOLE + tax.ratePpm : WHOLE);
}

/** What the buyer pays for a listed amount. */
export const totalOf = (listed: number, tax: TaxTerms | null): number => (tax && !tax.inclusive ? listed + taxOn(listed, tax) : listed);

/**
 * How much of a refund is tax: that of the goods it is for, or else a share in
 * proportion to the invoice. The share is worked out from the running total
 * rather than from each refund alone, so rounding never adds up.
 * `before` is what earlier refunds that still stand gave back.
 */
export function taxInRefund(
  invoice: { amount: number; taxAmount: number },
  before: { amount: number; taxAmount: number },
  amount: number,
  ofGoods?: number,
): number {
  // A change of plan can credit more tax than it charges. None came in with that money, so none goes back with it.
  if (invoice.amount <= 0 || invoice.taxAmount <= 0) return 0;
  const due = ofGoods ?? share(invoice.taxAmount, Math.min(before.amount + amount, invoice.amount), invoice.amount) - before.taxAmount;
  // The tax left must fit in the money left, so that refunding everything gives back exactly the invoice's tax.
  const taxLeft = invoice.taxAmount - before.taxAmount;
  const least = Math.max(taxLeft - (invoice.amount - before.amount - amount), 0);
  return Math.min(Math.max(due, least), taxLeft, amount);
}
