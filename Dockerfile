# The API with the built web client, and the migration entry point (docs/runbook.md). Node runs the
# TypeScript as it is.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
RUN corepack enable
WORKDIR /app

FROM base AS web
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @honestonions/web build

FROM base AS deps
COPY . .
RUN pnpm install --frozen-lockfile --prod --filter "@honestonions/api..."

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
ENV NODE_ENV=production WEB_DIST=../web/dist
COPY --from=deps /app /app
COPY --from=web /app/apps/web/dist /app/apps/web/dist
WORKDIR /app/apps/api
USER node
CMD ["node", "src/main.ts"]
