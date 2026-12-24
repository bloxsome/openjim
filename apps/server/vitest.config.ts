import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['src/**/*.test.ts'], globalSetup: 'src/test/databases.ts', setupFiles: 'src/test/passwords.ts' } });
