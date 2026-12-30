import { globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vitest/config';

const at = (path: string) => join(import.meta.dirname, path);

/**
 * The tests of every package that has a `test` script, in one run, for `pnpm coverage` and CI. Workspace packages are read from their
 * sources, so that nothing has to be built first and no old build is measured.
 */
const packages = globSync('{apps,packages,providers}/*/package.json', { cwd: import.meta.dirname })
  .filter((file) => JSON.parse(readFileSync(at(file), 'utf8')).scripts?.test)
  .map((file) => dirname(file))
  .sort();

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: at('apps/web/') },
      { find: /^@openjim\/provider-kit\/testing$/, replacement: at('packages/provider-kit/src/testing.ts') },
      { find: /^@openjim\/((?:payments|email|sms|push)-[a-z]+)\/testing$/, replacement: at('providers/$1/src/testing/index.ts') },
      { find: /^@openjim\/(contracts|provider-kit|api-client|ui|training|checkin-code)$/, replacement: at('packages/$1/src/index.ts') },
      { find: /^@openjim\/contracts\/(deletion|memberships|messages|money|plans|push|reports|zones)$/, replacement: at('packages/contracts/src/$1.ts') },
      { find: /^@openjim\/checkin-code\/(qr|scan|reading|camera)$/, replacement: at('packages/checkin-code/src/$1.ts') },
      { find: /^@openjim\/((?:payments|email|sms|push)-[a-z]+)$/, replacement: at('providers/$1/src/index.ts') },
    ],
  },
  test: {
    projects: packages.map((path) => ({
      extends: true,
      root: at(path),
      test: { name: path, include: ['{src,lib,components}/**/*.test.ts'], ...(path === 'apps/server' && { globalSetup: 'src/test/databases.ts', setupFiles: 'src/test/passwords.ts' }) },
    })),
    coverage: {
      provider: 'v8',
      // Screens and components are covered by the browser tests in e2e/, which are not measured here.
      include: ['apps/server/src/**', 'apps/web/lib/{api,format}.ts', 'apps/mobile/src/lib/{api,checkin,format,gymCode,hostedSetup,mode,notificationLink,refusals,staffClasses}.ts', 'packages/{api-client,checkin-code,contracts,provider-kit,training}/src/**', 'providers/*/src/**'],
      exclude: [
        '**/*.test.ts',
        '**/testing/**',
        '**/*testing.ts',
        '**/test/**',
        '**/*.d.ts',
        '**/*.sql',
        // The process itself (run by the browser tests), the script that writes openapi.json and the command that prints a reset link.
        'apps/server/src/{main,openapi,reset-link}.ts',
        // An experiment the server does not use, with tests of its own that this run does not include. See its README.
        'apps/server/src/sqlite/**',
        // Needs a browser with a camera: run by the browser tests.
        'packages/checkin-code/src/camera.ts',
      ],
      reporter: ['text', 'html'],
      // A little below what the tests reach. Raise them when coverage has grown; do not lower them to get a change in.
      thresholds: { statements: 95, branches: 89, functions: 95, lines: 97.5 },
    },
  },
});
