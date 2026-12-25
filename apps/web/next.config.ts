import type { NextConfig } from 'next';

// The browser talks to the API through this app's own origin, so the session
// cookie is first-party and no CORS configuration is needed.
const API_URL = process.env.API_URL ?? 'http://localhost:4000';

// The scheme the gym's own build of the mobile app answers to.
const OPENJIM_APP_SCHEME = process.env.OPENJIM_APP_SCHEME ?? 'openjim';

const nextConfig: NextConfig = {
  // Compiled into proxy.ts and the pages, like the rewrite below.
  env: { API_URL, OPENJIM_APP_SCHEME },
  output: 'standalone',
  // The sidebar's account links sit bottom-left, where the dev indicator would cover them.
  devIndicators: { position: 'bottom-right' },
  turbopack: {
    rules: {
      '*.css': { loaders: ['@tailwindcss/turbopack'] },
    },
  },
  // These addresses carry a secret in links from email. The pages ask for no referrer too, but only
  // a header also covers the scripts and styles the browser fetches before it has read the page.
  async headers() {
    return [
      ...['/invite', '/reset-password', '/verify-email', '/forgot-password', '/join/:slug', '/booking/:token'].map((source) => ({
        source,
        headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
      })),
      { source: '/:path*', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }] },
      // No other site may show the app in a frame, where it could trick people into clicking. The one
      // exception is a gym's enquiry form, for which proxy.ts replaces the policy with the websites the gym has listed.
      { source: '/:path*', headers: [{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }] },
      { source: '/((?!join/[^/]+/enquire$).*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] },
    ];
  },
  async rewrites() {
    return [{ source: '/v1/:path*', destination: `${API_URL}/v1/:path*` }];
  },
};

export default nextConfig;
