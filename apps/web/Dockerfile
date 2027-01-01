# Build from the repository root:  docker build -f apps/web/Dockerfile .
# What the packages depend on, without their code, so that a change to the code does not install them again.
FROM node:26-slim AS manifests
WORKDIR /repo
COPY . .
RUN find . -type f ! -name package.json ! -name 'pnpm-*.yaml' -delete && find . -type d -empty -delete

FROM node:26-slim AS build
# Node.js no longer brings corepack, which installs the pnpm that package.json names.
RUN npm install --global corepack && corepack enable
WORKDIR /repo
COPY --from=manifests /repo ./
RUN pnpm install --frozen-lockfile --filter "@openjim/web..."
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
# The API address is compiled into the proxy rule and the app's scheme into its links, so they are build arguments.
ARG API_URL=http://server:4000
ARG OPENJIM_APP_SCHEME=openjim
ENV API_URL=$API_URL OPENJIM_APP_SCHEME=$OPENJIM_APP_SCHEME NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter "@openjim/web..." build

FROM node:26-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
