#!/bin/sh
# Builds what wrangler deploys: the server's bundle, and the web app made for Cloudflare by OpenNext.
set -e
cd "$(dirname "$0")"
pnpm --filter @openjim/server build:cloudflare
bin="$PWD/node_modules/.bin"
cd ../web
API_URL=http://openjim.internal NEXT_TELEMETRY_DISABLED=1 "$bin/opennextjs-cloudflare" build --openNextConfigPath ../cloudflare/open-next.config.ts --config ../cloudflare/wrangler.jsonc
cp ../cloudflare/_headers .open-next/assets/_headers
