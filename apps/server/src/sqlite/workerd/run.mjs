/**
 * Runs the server's tests in workerd, Cloudflare's own runtime, on the SQLite of a Durable Object:
 *   node src/sqlite/workerd/run.mjs src/modules/attendance.test.ts …
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

const here = dirname(fileURLToPath(import.meta.url));
const server = resolve(here, '../../..');

/** The same swaps as in vitest.sqlite.config.ts, and those that only this runtime needs. */
const onSqlite = (testFile) => ({
  name: 'on-sqlite',
  setup(b) {
    const to = (name) => ({ path: resolve(here, name) });
    b.onResolve({ filter: /^the-test-file$/ }, () => ({ path: resolve(server, testFile) }));
    b.onResolve({ filter: /^vitest$/ }, () => to('vitest.ts'));
    b.onResolve({ filter: /^drizzle-orm\/pg-core$/ }, (args) => (args.importer.includes('/src/') && !args.importer.includes('/src/sqlite/') ? to('../core.ts') : undefined));
    b.onResolve({ filter: /\/db\/client\.js$/ }, (args) => (args.importer.includes('/src/sqlite/') ? undefined : to('databases.ts')));
    b.onResolve({ filter: /^\.\/databases\.js$/ }, (args) => (/\/src\/test\//.test(args.importer) ? to('databases.ts') : undefined));
    b.onResolve({ filter: /\/app\.js$/ }, (args) => (/\/src\/test\/harness/.test(args.importer) ? to('app.ts') : undefined));
  },
});

// find-my-way, Fastify's router, writes functions as text and compiles them, which Cloudflare does not allow.
const swap = (code, from, to) => {
  if (!code.includes(from)) throw new Error(`find-my-way has changed: ${from}`);
  return code.replace(from, () => to);
};
const withoutEval = {
  name: 'without-eval',
  setup(b) {
    b.onLoad({ filter: /find-my-way\/lib\/(node|constrainer|handler-storage)\.js$/ }, ({ path }) => {
      let code = readFileSync(path, 'utf8');
      if (path.endsWith('/node.js')) code = swap(code, "return new Function('path', 'i', `'use strict'\\nreturn ${lines.join(' && ')}`)", 'return (path, i) => path.startsWith(prefix, i)');
      if (path.endsWith('/constrainer.js')) {
        code = swap(
          code,
          "new Function('req', 'ctx', lines.join('\\n')).bind(this)",
          `(req, ctx) => Object.fromEntries([...this.strategiesInUse].map((k) => [k, this.strategies[k].isCustom ? this.strategies[k].deriveConstraint(req, ctx) : k === 'version' ? req.headers['accept-version'] : (req.headers.host || req.headers[':authority'])]))`,
        );
      }
      if (path.endsWith('/handler-storage.js')) {
        code = swap(
          code,
          "return new Function('NullObject', fnBody.join('\\n'))(NullObject)",
          'return (a, b, c, d, extra) => { const o = new NullObject(); const v = [a, b, c, d]; params.forEach((p, i) => { o[p] = i < 4 ? v[i] : extra[i - 4] }); return o }',
        );
        // The server's routes have no constraints.
        code = swap(code, "new Function('derivedConstraints', lines.join('\\n'))", '() => this.handlers[this.handlers.length - 1]');
      }
      return { contents: code, loader: 'js' };
    });
  },
};

async function run(testFile) {
  const bundle = await build({
    entryPoints: [resolve(here, 'worker.ts')],
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    conditions: ['workerd', 'node'],
    external: ['cloudflare:*', 'node:*', 'pg-native', 'pg-cloudflare'],
    loader: { '.sql': 'text' },
    keepNames: true,
    logLevel: 'silent',
    plugins: [onSqlite(testFile), withoutEval],
    banner: { js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire('/');" },
  });
  const options = convertV4MiniflareOptions({
    modules: [{ type: 'ESModule', path: 'worker.mjs', contents: bundle.outputFiles[0].text }],
    name: 'openjim',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { GYM: { className: 'Gym', useSQLite: true } },
  });
  const mf = new Miniflare({
    ...options,
    handleStructuredLogs({ level, message }) {
      // The libraries' debugging notes are switched on in this runtime.
      if (process.env.SQLITE_ERRORS && level !== 'debug' && !/^AVVIO/.test(message)) console.error(message);
    },
  });
  try {
    const res = await mf.dispatchFetch('http://localhost/');
    const text = await res.text();
    try {
      return { testFile, ...JSON.parse(text) };
    } catch {
      return { testFile, results: [{ name: '(the file)', error: text.slice(0, 1500), ms: 0 }] };
    }
  } catch (err) {
    return { testFile, results: [{ name: '(the file)', error: String(err?.stack ?? err).slice(0, 1500), ms: 0 }] };
  } finally {
    await mf.dispose();
  }
}

const files = process.argv.slice(2);
const all = [];
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(files.length, Math.max(1, Math.floor(availableParallelism() / 2))) }, async () => {
    while (next < files.length) {
      const testFile = files[next++];
      const done = await run(testFile).catch((err) => ({ testFile, results: [{ name: '(the file)', error: String(err), ms: 0 }] }));
      all.push(done);
      const failed = done.results.filter((r) => r.error);
      console.log(`${failed.length ? '✗' : '✓'} ${basename(done.testFile)}: ${done.results.length - failed.length} of ${done.results.length} passed`);
      for (const f of failed) console.log(`   ✗ ${f.name}\n     ${f.error.split('\n').slice(0, process.env.SQLITE_ERRORS ? 9 : 1).join('\n     ')}`);
    }
  }),
);
if (process.env.SQLITE_RESULTS) writeFileSync(process.env.SQLITE_RESULTS, JSON.stringify(all));
const results = all.flatMap((f) => f.results);
const failed = results.filter((r) => r.error).length;
console.log(`${results.length - failed} of ${results.length} passed in workerd`);
process.exitCode = failed ? 1 : 0;
