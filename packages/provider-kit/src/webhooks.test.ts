import { describe, expect, it } from 'vitest';
import { headerOf, sameSignature } from './webhooks.js';

describe('a header of a webhook', () => {
  it('is found whatever its case, and counts as missing when it is empty or there more than once', () => {
    expect(headerOf({ 'X-Signature': 'abc' }, 'x-signature')).toBe('abc');
    expect(headerOf({ 'x-signature': '' }, 'x-signature')).toBeUndefined();
    expect(headerOf({ 'x-signature': ['abc', 'abc'] }, 'x-signature')).toBeUndefined();
    expect(headerOf({ other: 'abc' }, 'x-signature')).toBeUndefined();
  });
});

describe('a signature', () => {
  it('must be the expected one in full', () => {
    expect(sameSignature('abcd', 'abcd')).toBe(true);
    for (const given of ['', 'abc', 'abcde', 'abcx', 'abc\u00e9']) expect(sameSignature(given, 'abcd')).toBe(false);
  });
});
