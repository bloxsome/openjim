/** As much of vitest as the server's tests use, for a runtime it does not run in. The matchers are vitest's own. */
import { chai, GLOBAL_EXPECT, JestAsymmetricMatchers, JestChaiExpect, JestExtend, setState, getState, customMatchers } from '@vitest/expect';
import { fn, restoreAllMocks, spyOn } from '@vitest/spy';

chai.use(JestExtend);
chai.use(JestChaiExpect);
chai.use(JestAsymmetricMatchers);

type Run = () => unknown;
interface Test {
  name: string;
  run: Run;
  hooks: Array<{ before: Run[]; after: Run[] }>;
}
const file = { before: [] as Run[], after: [] as Run[], tests: [] as Test[] };
let names: string[] = [];
let hooks: Test['hooks'] = [{ before: [], after: [] }];

const expectation = ((value: unknown, message?: string) => {
  setState({ assertionCalls: getState(expectation).assertionCalls + 1 }, expectation);
  return chai.expect(value, message);
}) as unknown as Parameters<typeof setState>[1] & ((value: unknown, message?: string) => any);
Object.assign(expectation, chai.expect, {
  extend: (matchers: object) => (chai.expect as any).extend(expectation, matchers),
  fail: (message: string) => {
    throw new Error(message);
  },
  /** Tries again until the matcher agrees. */
  poll: (read: () => unknown, { timeout = 1000, interval = 50 } = {}) => {
    const chain = (path: string[]): unknown =>
      new Proxy(() => {}, {
        get: (_, name) => chain([...path, String(name)]),
        async apply(_, _this, args) {
          for (const end = Date.now() + timeout; ; await new Promise((resolve) => setTimeout(resolve, interval))) {
            try {
              const value = await read();
              const before = path.slice(0, -1).reduce((on: any, name) => on[name], expectation(value));
              return before[path.at(-1)!](...args);
            } catch (err) {
              if (Date.now() > end) throw err;
            }
          }
        },
      });
    return chain([]);
  },
});
Object.defineProperty(globalThis, GLOBAL_EXPECT, { value: expectation, writable: true, configurable: true });
setState({ assertionCalls: 0, isExpectingAssertions: false, isExpectingAssertionsError: null, expectedAssertionsNumber: null, expectedAssertionsNumberErrorGen: null }, expectation);
(chai.expect as any).extend(expectation, customMatchers);
export const expect = expectation;

const each = (register: (name: string, run: Run) => void) => (rows: unknown[]) => (name: string, run: (...args: unknown[]) => unknown) => {
  for (const row of rows) register(`${name} (${JSON.stringify(row)})`, () => (Array.isArray(row) ? run(...row) : run(row)));
};
const group = (name: string, define: Run) => {
  const [outerNames, outerHooks] = [names, hooks];
  names = [...names, name];
  hooks = [...hooks, { before: [], after: [] }];
  define();
  [names, hooks] = [outerNames, outerHooks];
};
const test = (name: string, ...rest: unknown[]) => void file.tests.push({ name: [...names, name].join(' > '), run: rest.find((r) => typeof r === 'function') as Run, hooks });
export const describe = Object.assign(group, { each: each(group) });
export const it = Object.assign(test, { each: each(test) });
export { it as test };
export const beforeAll = (run: Run) => void file.before.push(run);
export const afterAll = (run: Run) => void file.after.unshift(run);
export const beforeEach = (run: Run) => void hooks.at(-1)!.before.push(run);
export const afterEach = (run: Run) => void hooks.at(-1)!.after.unshift(run);
export const vi = { fn, spyOn, restoreAllMocks };

export interface Result {
  name: string;
  error?: string;
  ms: number;
}
/** Run everything the test file has registered, one after the other. */
export async function runTests(): Promise<Result[]> {
  const results: Result[] = [];
  const attempt = async (name: string, run: Run) => {
    const start = Date.now();
    let late: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([run(), new Promise((_, reject) => (late = setTimeout(() => reject(new Error('Timed out')), 10_000)))]);
      results.push({ name, ms: Date.now() - start });
      return true;
    } catch (err) {
      results.push({ name, ms: Date.now() - start, error: err instanceof Error ? `${err.message}\n${err.stack?.split('\n').slice(1, 6).join('\n')}` : String(err) });
      return false;
    } finally {
      clearTimeout(late);
    }
  };
  const start = results.length;
  for (const run of file.before) {
    if (!(await attempt('(before all)', run))) return results;
  }
  results.length = start;
  for (const t of file.tests) {
    await attempt(t.name, async () => {
      for (const h of t.hooks) for (const run of h.before) await run();
      try {
        await t.run();
      } finally {
        for (const h of t.hooks.toReversed()) for (const run of h.after) await run();
      }
    });
  }
  for (const run of file.after) await run();
  return results;
}
