import { expect, it, vi } from 'vitest';

const { hashPassword, idFrom, verifyPassword } = await vi.importActual<typeof import('./crypto.js')>('./crypto.js');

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

it('an id made from a name is a UUID, and the same for the same name only', () => {
  // Written out, because a server that made another one would not recognize what it did before.
  expect(idFrom('renewal:1')).toBe('750d400b-f45c-8707-8f19-cc2c75882716');
  expect(idFrom('renewal:2')).not.toBe(idFrom('renewal:1'));
});
