import type Stripe from 'stripe';
import type { Money, PaymentMethod } from '@openjim/provider-kit';

/**
 * Bank-debit payment method types the adapter can list and charge.
 */
const BANK_DEBIT_TYPES = ['us_bank_account', 'sepa_debit', 'bacs_debit', 'au_becs_debit', 'acss_debit'] as const;

/**
 * Bank-debit types offered when collecting a new method. Checkout treats this
 * list as a filter over the methods the account is eligible for, so the
 * adapter does not need to know the gym's country or currency: a US account
 * sees ACH, a euro account SEPA, and so on. `acss_debit` (Canada) is left out
 * because in setup mode it needs a currency and mandate terms up front.
 */
export const BANK_DEBIT_SETUP_TYPES = ['us_bank_account', 'sepa_debit', 'bacs_debit', 'au_becs_debit'] as const;

const BANK_DEBIT_LABELS: Record<(typeof BANK_DEBIT_TYPES)[number], string> = {
  us_bank_account: 'Bank account',
  sepa_debit: 'SEPA Direct Debit',
  bacs_debit: 'Bacs Direct Debit',
  au_becs_debit: 'BECS Direct Debit',
  acss_debit: 'Pre-authorized debit',
};

const CARD_BRANDS: Record<string, string> = {
  amex: 'American Express',
  cartes_bancaires: 'Cartes Bancaires',
  diners: 'Diners Club',
  discover: 'Discover',
  eftpos_au: 'eftpos',
  jcb: 'JCB',
  mastercard: 'Mastercard',
  unionpay: 'UnionPay',
  visa: 'Visa',
};

export function money(amount: number, currency: string): Money {
  return { amount, currency: currency.toUpperCase() };
}

export function idOf(value: string | { id: string } | null | undefined): string | undefined {
  if (!value) return undefined;
  return typeof value === 'string' ? value : value.id;
}

export function toPaymentMethod(method: Stripe.PaymentMethod): PaymentMethod | undefined {
  if (method.type === 'card' && method.card) {
    const brand = method.card.display_brand ?? method.card.brand;
    return {
      providerMethodId: method.id,
      kind: 'card',
      brand: CARD_BRANDS[brand] ?? CARD_BRANDS[method.card.brand] ?? 'Card',
      last4: method.card.last4,
      expMonth: method.card.exp_month,
      expYear: method.card.exp_year,
    };
  }
  for (const type of BANK_DEBIT_TYPES) {
    if (method.type !== type) continue;
    const details = method[type];
    if (!details) return undefined;
    const bankName = 'bank_name' in details ? details.bank_name : null;
    const result: PaymentMethod = { providerMethodId: method.id, kind: 'bank_debit', brand: bankName || BANK_DEBIT_LABELS[type] };
    if (details.last4) result.last4 = details.last4;
    return result;
  }
  return undefined;
}
