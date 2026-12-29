import type { Money, PaymentMethod } from '@openjim/provider-kit';
import type { SquareCard, SquareMoney } from './client.js';

const CARD_BRANDS: Record<string, string> = {
  AMERICAN_EXPRESS: 'American Express',
  CHINA_UNIONPAY: 'UnionPay',
  DISCOVER: 'Discover',
  DISCOVER_DINERS: 'Diners Club',
  EFTPOS: 'eftpos',
  INTERAC: 'Interac',
  JCB: 'JCB',
  MASTERCARD: 'Mastercard',
  SQUARE_GIFT_CARD: 'Square Gift Card',
  VISA: 'Visa',
};

/**
 * Square counts in the currency's smallest unit and writes the code in upper case, as OpenJim does: cents for USD, whole yen for
 * JPY (https://developer.squareup.com/docs/build-basics/common-data-types/working-with-monetary-amounts). It takes payments in
 * AUD, CAD, EUR, GBP, JPY and USD only, so no currency needs converting.
 */
export const toMoney = (money: SquareMoney): Money => ({ amount: Number(money.amount ?? 0), currency: money.currency ?? '' });

/** Undefined for a card that can no longer be charged. */
export function toMethod(card: SquareCard): PaymentMethod | undefined {
  if (!card.id || card.enabled === false) return undefined;
  const method: PaymentMethod = { providerMethodId: card.id, kind: 'card', brand: CARD_BRANDS[card.card_brand ?? ''] ?? 'Card' };
  if (card.last_4) method.last4 = card.last_4;
  if (card.exp_month) method.expMonth = Number(card.exp_month);
  if (card.exp_year) method.expYear = Number(card.exp_year);
  return method;
}
