import { bindings, defineConfig, exports } from 'cf/config';

/** What `cf` deploys. wrangler.jsonc says the same to OpenNext and to the browser tests, which cannot read this file yet: change both. */
export default defineConfig(({ mode }) => {
  // A trial has a name of its own: see TRIAL.md.
  const name = mode === 'trial' ? 'openjim-trial' : 'openjim';
  return {
    worker: {
      name,
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'],
      entrypoint: 'src/worker.ts',
      observability: { enabled: true },
      env: {
        SERVER: bindings.durableObject({ worker: name, exportName: 'Server' }),
        ASSETS: bindings.assets(),
      },
      exports: { Server: exports.durableObject({ storage: 'sqlite' }) },
    },
  };
});
