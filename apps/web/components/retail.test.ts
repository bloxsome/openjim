import { describe, expect, it } from 'vitest';
import { byCode, parseDiscount } from './retail';

describe('byCode', () => {
  const item = (barcode: string | null, sku: string | null) => ({ barcode, sku });

  it('knows a 12-digit code with or without the zero that makes it 13', () => {
    const [short, long] = [item('036000291452', null), item('0036000291469', null)];
    expect(byCode([short, long], '0036000291452')).toBe(short);
    expect(byCode([short, long], '036000291469')).toBe(long);
    expect(byCode([short, long], '36000291452')).toBeUndefined();
  });

  it('prefers a barcode to an SKU, and ignores the case of either', () => {
    const [bySku, byBarcode] = [item(null, 'AB-1'), item('ab-1', null)];
    expect(byCode([bySku, byBarcode], ' AB-1 ')).toBe(byBarcode);
    expect(byCode([bySku], 'ab-1')).toBe(bySku);
    expect(byCode([bySku, byBarcode], '')).toBeUndefined();
  });
});

describe('parseDiscount', () => {
  it('takes an amount or a share', () => {
    expect(parseDiscount('5', 2000, 'USD')).toBe(500);
    expect(parseDiscount('10%', 1999, 'USD')).toBe(200);
    expect(parseDiscount('12.5 %', 1000, 'USD')).toBe(125);
    expect(parseDiscount('100%', 1000, 'USD')).toBe(1000);
  });

  it('refuses nothing, too much and nonsense', () => {
    for (const typed of ['0', '0%', '20.01', '101%', '-5', 'ten', '%']) expect(parseDiscount(typed, 2000, 'USD')).toBeNull();
  });
});
