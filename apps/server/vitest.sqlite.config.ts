import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vitest/config';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The server's own tests and modules, unchanged, on SQLite instead of PostgreSQL. See src/sqlite/README.md. */
const onSqlite: Plugin = {
  name: 'on-sqlite',
  enforce: 'pre',
  resolveId(id, from) {
    if (from?.includes('/src/sqlite/')) return;
    if (id === 'drizzle-orm/pg-core') return at('src/sqlite/core.ts');
    if (/\/db\/client\.js$/.test(id) || (/\/test\//.test(from ?? '') && id === './databases.js')) return at('src/sqlite/test/databases.ts');
    return;
  },
  // Tests run without a logger, so an unexpected answer 500 would not say why.
  transform(code, id) {
    if (process.env.SQLITE_ERRORS && id.endsWith('/src/app.ts')) return code.replace("req.log.error({ err }, 'unhandled error')", "console.log('UNHANDLED', err, err?.cause)");
    return;
  },
};

export default defineConfig({
  plugins: [onSqlite],
  test: { include: ['src/**/*.test.ts', 'src/sqlite/*.sqlite-test.ts'], setupFiles: ['src/test/passwords.ts', 'src/sqlite/test/report.ts'] },
});
