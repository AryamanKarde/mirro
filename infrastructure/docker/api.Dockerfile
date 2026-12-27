# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS builder
WORKDIR /app

# Copy workspace manifests first for deterministic dependency caching
COPY package.json package-lock.json tsconfig.base.json turbo.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/realtime/package.json ./apps/realtime/
COPY apps/ai-worker/package.json ./apps/ai-worker/
COPY apps/web/package.json ./apps/web/
COPY packages/ai/package.json ./packages/ai/
COPY packages/auth/package.json ./packages/auth/
COPY packages/canvas-engine/package.json ./packages/canvas-engine/
COPY packages/config/package.json ./packages/config/
COPY packages/crdt/package.json ./packages/crdt/
COPY packages/database/package.json ./packages/database/
COPY packages/permissions/package.json ./packages/permissions/
COPY packages/shared/package.json ./packages/shared/
COPY packages/ui/package.json ./packages/ui/

RUN npm ci

COPY packages ./packages
COPY apps/realtime ./apps/realtime
COPY apps/ai-worker ./apps/ai-worker
COPY apps/api ./apps/api

RUN npx turbo run build --filter=@mirro/api

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup -S mirro && adduser -S mirro -G mirro

COPY --from=builder --chown=mirro:mirro /app/package.json /app/package-lock.json ./
COPY --from=builder --chown=mirro:mirro /app/node_modules ./node_modules
COPY --from=builder --chown=mirro:mirro /app/packages ./packages
COPY --from=builder --chown=mirro:mirro /app/apps/realtime ./apps/realtime
COPY --from=builder --chown=mirro:mirro /app/apps/ai-worker ./apps/ai-worker
COPY --from=builder --chown=mirro:mirro /app/apps/api ./apps/api

USER mirro
EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${API_PORT:-4000}/health || exit 1

CMD ["node", "apps/api/dist/index.js"]
