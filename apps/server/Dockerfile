# Build from the repository root:  docker build -f apps/server/Dockerfile .
FROM node:26-slim AS build
# Node.js no longer brings corepack, which installs the pnpm that package.json names.
RUN npm install --global corepack && corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/checkin-code packages/checkin-code
COPY packages/provider-kit packages/provider-kit
COPY packages/training packages/training
COPY providers providers
COPY apps/server apps/server
RUN pnpm install --frozen-lockfile --filter "@openjim/server..."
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
