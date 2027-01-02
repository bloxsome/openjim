# Build from the repository root:  docker build -f apps/server/Dockerfile .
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
RUN pnpm install --frozen-lockfile --filter "@openjim/server..."
COPY tsconfig.base.json ./
COPY packages packages
COPY providers providers
COPY apps/server apps/server
RUN pnpm --filter "@openjim/server..." build
RUN pnpm --filter @openjim/server deploy --prod --legacy /out

FROM node:26-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/node_modules node_modules
COPY --from=build /out/dist dist
COPY --from=build /out/package.json package.json
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
