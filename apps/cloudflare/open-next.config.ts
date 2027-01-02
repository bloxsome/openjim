import { defineCloudflareConfig } from '@opennextjs/cloudflare';

const config = defineCloudflareConfig();

export default {
  ...config,
  buildCommand: 'pnpm --filter "@openjim/web..." build',
  // As in Next itself: proxy.ts says which websites may show a gym's enquiry form, where next.config.ts refuses them all.
  dangerous: { ...config.dangerous, middlewareHeadersOverrideNextConfigHeaders: true },
};
