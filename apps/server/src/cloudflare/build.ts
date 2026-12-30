/** Bundles the server for Cloudflare into dist-cloudflare/: pnpm --filter @openjim/server build:cloudflare */
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { readMigrations } from '../db/migrate.js';

const root = join(import.meta.dirname, '../..');
const socket = join(import.meta.dirname, 'socket.ts');

const builtInMigrations: Plugin = {
  name: 'migrations',
  setup(b) {
    b.onResolve({ filter: /^openjim:migrations$/ }, ({ path }) => ({ path, namespace: 'migrations' }));
    b.onLoad({ filter: /.*/, namespace: 'migrations' }, async () => ({ contents: JSON.stringify(await readMigrations()), loader: 'json' }));
  },
};

/** Workspace packages from their sources, so that nothing has to be built first and no old build gets in. */
const sources: Plugin = {
  name: 'sources',
  setup(b) {
    b.onResolve({ filter: /^@openjim\// }, ({ path, resolveDir }) => {
      const [scope, name, ...rest] = path.split('/');
      const dir = realpathSync(findPackage(`${scope}/${name}`, resolveDir));
      const { exports } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { exports: Record<string, { default: string }> };
      const entry = exports[['.', ...rest].join('/')];
      if (!entry) return { errors: [{ text: `${path} is not exported` }] };
      return { path: join(dir, entry.default.replace('./dist/', './src/').replace(/\.js$/, '.ts')) };
    });
  },
};
function findPackage(name: string, from: string): string {
  for (const place of createRequire(join(from, 'index.js')).resolve.paths(name) ?? []) {
    try {
      return realpathSync(join(place, name));
    } catch {
      // Not here; one further up.
    }
  }
  throw new Error(`${name} is not installed`);
}

/** pg takes its sockets from pg-cloudflare, which shows an empty file to everyone not on Cloudflare. socket.ts stands before it. */
const sockets: Plugin = {
  name: 'sockets',
  setup(b) {
    b.onResolve({ filter: /^pg-cloudflare$/ }, ({ importer }) => ({
      path: importer === socket ? join(findPackage('pg-cloudflare', findPackage('pg', root)), 'dist/index.js') : socket,
    }));
  },
};

/**
 * Fastify's router writes functions as text and compiles them, which Cloudflare
 * does not allow. These do the same without. If an update of the router changes
 * the text, the build stops here instead of the server later.
 */
const ROUTER: Record<string, Array<[from: string, to: string]>> = {
  'node.js': [["return new Function('path', 'i', `'use strict'\\nreturn ${lines.join(' && ')}`)", 'return (path, i) => path.startsWith(prefix, i)']],
  'constrainer.js': [["new Function('req', 'ctx', lines.join('\\n')).bind(this)", "() => { throw new Error('Routes with constraints do not work on Cloudflare') }"]],
  'handler-storage.js': [
    [
      "return new Function('NullObject', fnBody.join('\\n'))(NullObject)",
      'return (...values) => { const all = values.slice(0, 4).concat(values[4] ?? []); const o = new NullObject(); params.forEach((p, i) => { o[p] = all[i] }); return o }',
    ],
    ["new Function('derivedConstraints', lines.join('\\n'))", "() => { throw new Error('Routes with constraints do not work on Cloudflare') }"],
  ],
};
export function withoutCompiling(file: string, code: string): string {
  return ROUTER[file]!.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`find-my-way/lib/${file} has changed: look at ROUTER in build.ts`);
    return text.replace(from, () => to);
  }, code);
}
const router: Plugin = {
  name: 'router',
  setup(b) {
    b.onLoad({ filter: /find-my-way\/lib\/(node|constrainer|handler-storage)\.js$/ }, ({ path }) => ({
      contents: withoutCompiling(path.split('/').at(-1)!, readFileSync(path, 'utf8')),
      loader: 'js',
    }));
  },
};

export async function buildForCloudflare(outfile: string): Promise<void> {
  await build({
    entryPoints: [join(root, 'src/cloudflare/worker.ts')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    conditions: ['workerd'],
    external: ['cloudflare:*', 'node:*', 'pg-native'],
    keepNames: true,
    logLevel: 'warning',
    plugins: [builtInMigrations, sources, sockets, router],
    banner: { js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire('/');" },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await buildForCloudflare(join(root, 'dist-cloudflare/worker.mjs'));
