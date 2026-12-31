import { defineWranglerConfig } from 'wrangler/experimental-config';

/** How `cf` bundles the Worker. */
export default defineWranglerConfig({ minify: true, assetsDirectory: '../web/.open-next/assets' });
