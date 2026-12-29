import { expect, it } from 'vitest';
import { CURRENCIES, currencyDigits, formatMoney, minorToDecimal } from './money.js';

it('fixes the decimals of a currency, whatever this version of Intl says', () => {
  const digits = (codes: string) => codes.split(' ').map(currencyDigits);
  expect(digits('USD EUR HUF RSD')).toEqual([2, 2, 2, 2]);
  expect(digits('JPY ISK UGX IDR')).toEqual([0, 0, 0, 0]);
  expect(digits('KWD BHD')).toEqual([3, 3]);
  // One that is stored from before currencies were checked.
  expect(currencyDigits('XYZ')).toBe(2);
});

it('writes amounts with those decimals', () => {
  const plain = (minor: number, currency: string) => formatMoney(minor, currency, 'en-US').replace(/\s/g, ' ');
  expect(plain(1_500_000, 'HUF')).toBe('HUF 15,000.00');
  expect(plain(150_000, 'IDR')).toBe('IDR 150,000');
  expect([plain(4900, 'USD'), plain(4900, 'JPY'), plain(1234, 'KWD')]).toEqual(['$49.00', '¥4,900', 'KWD 1.234']);
  expect(plain(4900, 'not a code')).toBe('49.00 not a code');
  expect([minorToDecimal(5, 'USD'), minorToDecimal(-5, 'USD'), minorToDecimal(700, 'JPY'), minorToDecimal(1_500_000, 'HUF')]).toEqual(['0.05', '-0.05', '700', '15000.00']);
});

it('lists each currency once', () => {
  expect(new Set(CURRENCIES).size).toBe(CURRENCIES.length);
  for (const code of CURRENCIES) expect(code).toMatch(/^[A-Z]{3}$/);
});
