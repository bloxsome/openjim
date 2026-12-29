import type { Money } from '@openjim/provider-kit';

/**
 * Currencies Stripe accepts for card payments in most countries. This is a
 * fixed list, not a reading of the connected account: which of these a given
 * account can charge depends on its country and enabled payment methods.
 *
 * Only currencies whose unit at Stripe is confirmed belong here (see the
 * README): listed with the wrong unit, a price is charged a hundred times over
 * or at a hundredth. OpenJim's own units are in packages/contracts/src/money.ts.
 */
export const CURRENCIES: readonly string[] = [
  'USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'BGN',
  'JPY', 'SGD', 'HKD', 'MYR', 'THB', 'INR', 'AED', 'MXN', 'BRL', 'ZAR', 'ISK', 'UGX',
];

/** Stripe's units in one of OpenJim's, where that is not 1. These two have no decimals, but Stripe still takes them with two, always 00. */
const STRIPE_UNITS: Readonly<Record<string, number>> = { ISK: 100, UGX: 100 };

const unitsOf = (currency: string) => STRIPE_UNITS[currency] ?? 1;

/** An amount as Stripe is to be told it. */
export const toStripe = ({ amount, currency }: Money) => ({ amount: amount * unitsOf(currency), currency: currency.toLowerCase() });

/** An amount as Stripe tells it. */
export function fromStripe(amount: number, currency: string): Money {
  const code = currency.toUpperCase();
  return { amount: Math.round(amount / unitsOf(code)), currency: code };
}
