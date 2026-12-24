import { randomBytes, scryptSync } from 'node:crypto';
import { vi } from 'vitest';

/**
 * Most tests need an account and few are about its password, yet a password
 * hash takes a twentieth of a second of a processor by design. The ones made in
 * tests are cheaper. They are checked like any other, because a stored hash
 * says what it cost; crypto.test.ts looks at the real ones.
 */
vi.mock('../lib/crypto.js', async (original) => ({
  ...(await original<typeof import('../lib/crypto.js')>()),
  hashPassword: async (password: string) => {
    const [n, r, p, salt] = [2 ** 8, 8, 1, randomBytes(16)];
    return ['scrypt', n, r, p, salt.toString('base64'), scryptSync(password.normalize('NFKC'), salt, 64, { N: n, r, p }).toString('base64')].join(':');
  },
}));
