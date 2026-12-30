import { appendFileSync } from 'node:fs';
import { afterAll } from 'vitest';
import { used } from '../dialect.js';

// Which rules of the dialect the tests of a file relied on, one JSON line each.
afterAll(() => {
  if (process.env.SQLITE_RULES) appendFileSync(process.env.SQLITE_RULES, `${JSON.stringify(Object.fromEntries(used))}\n`);
});
