import { describe, expect, it } from 'vitest';
import { taxInRefund, taxOn, toPercentage, toRatePpm, totalOf } from './tax.js';

const added = (percentage: number) => ({ ratePpm: toRatePpm(percentage), inclusive: false });
const included = (percentage: number) => ({ ratePpm: toRatePpm(percentage), inclusive: true });

describe('tax on a line', () => {
  it('is added to the price or found inside it', () => {
    expect(taxOn(10_000, added(20))).toBe(2_000);
    expect(totalOf(10_000, added(20))).toBe(12_000);
    expect(taxOn(12_000, included(20))).toBe(2_000);
    expect(totalOf(12_000, included(20))).toBe(12_000);
    expect(taxOn(10_000, null)).toBe(0);
    expect(totalOf(10_000, null)).toBe(10_000);
  });

  it('keeps rates of four decimals exact', () => {
    for (const p of [8.875, 9.975, 14.975, 0.0001, 100, 0, 33.3333]) expect(toPercentage(toRatePpm(p))).toBe(p);
    expect(taxOn(15_000, added(8.875))).toBe(1_331); // 1331.25
    expect(taxOn(100_000_000, added(9.975))).toBe(9_975_000);
  });

  it('rounds halves up, and negative amounts as the mirror image', () => {
    expect(taxOn(10, added(5))).toBe(1); // 0.5
    expect(taxOn(9, added(5))).toBe(0); // 0.45
    expect(taxOn(30, added(5))).toBe(2); // 1.5
    expect(taxOn(21, included(5))).toBe(1); // exactly 1
    expect(taxOn(3, included(20))).toBe(1); // 0.5
    for (const tax of [added(8.875), included(19), added(5)]) {
      for (let amount = 1; amount < 400; amount++) expect(taxOn(-amount, tax)).toBe(0 - taxOn(amount, tax));
    }
    expect(Object.is(taxOn(-1, added(5)), 0)).toBe(true);
  });

  it('is exact where floating point would not be', () => {
    // 2^31-1 at 99.9999%: the product passes 2^53 once doubled for rounding.
    expect(taxOn(2_147_483_647, added(99.9999))).toBe(2_147_481_500);
  });
});

describe('tax in a refund', () => {
  /** Refund in the given parts; returns the tax in each. */
  function refund(invoice: { amount: number; taxAmount: number }, parts: number[]): number[] {
    const before = { amount: 0, taxAmount: 0 };
    return parts.map((amount) => {
      const tax = taxInRefund(invoice, before, amount);
      before.amount += amount;
      before.taxAmount += tax;
      return tax;
    });
  }

  it('is proportional, and all of it once everything is refunded', () => {
    expect(refund({ amount: 16_331, taxAmount: 1_331 }, [16_331])).toEqual([1_331]);
    expect(refund({ amount: 12_000, taxAmount: 2_000 }, [6_000, 3_000, 3_000])).toEqual([1_000, 500, 500]);
    expect(refund({ amount: 5_000, taxAmount: 0 }, [2_000, 3_000])).toEqual([0, 0]);
    expect(refund({ amount: 0, taxAmount: 0 }, [0])).toEqual([0]);
  });

  it('never exceeds the invoice tax or the refund, however many parts there are', () => {
    for (const [amount, taxAmount] of [[100, 7], [107, 7], [3, 1], [997, 133], [50, 25]] as const) {
      for (const size of [1, 2, 3, 7]) {
        const parts = Array.from({ length: Math.ceil(amount / size) }, (_, i) => Math.min(size, amount - i * size));
        const taxes = refund({ amount, taxAmount }, parts);
        expect(taxes.reduce((a, b) => a + b, 0)).toBe(taxAmount);
        taxes.forEach((tax, i) => expect(tax >= 0 && tax <= parts[i]!).toBe(true));
      }
    }
  });

  it('stays in range after a refund in the middle was rejected', () => {
    // Three refunds of 1 on 4 with 2 tax carry 1, 0, 1. Without the first and third, one unit with no tax in it stands.
    expect(taxInRefund({ amount: 4, taxAmount: 2 }, { amount: 1, taxAmount: 0 }, 3)).toBe(2);
    // The one that stands carries more than its share: the next gives back none, never a negative amount.
    expect(taxInRefund({ amount: 100, taxAmount: 1 }, { amount: 1, taxAmount: 1 }, 1)).toBe(0);
  });
});
