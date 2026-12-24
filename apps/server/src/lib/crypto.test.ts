import { expect, it, vi } from 'vitest';

const { hashPassword, verifyPassword } = await vi.importActual<typeof import('./crypto.js')>('./crypto.js');

it('a password hash is salted, costs what it should, and matches only its password', async () => {
  const [hash, again] = await Promise.all([hashPassword('correct horse battery'), hashPassword('correct horse battery')]);
  expect(hash).toMatch(/^scrypt:32768:8:1:/);
  expect(again).not.toBe(hash);
  expect(await verifyPassword('correct horse battery', hash)).toBe(true);
  expect(await verifyPassword('correct horse batterz', hash)).toBe(false);
  // The same letters, typed on a keyboard that composes them differently.
  expect(await verifyPassword('caf\u0065\u0301 au lait', await hashPassword('caf\u00e9 au lait'))).toBe(true);
  expect(await verifyPassword('anything', null)).toBe(false);
});
