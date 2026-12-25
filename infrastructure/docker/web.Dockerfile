# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS builder
WORKDIR /app

ARG VITE_API_URL=""
ENV VITE_API_URL=${VITE_API_URL}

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

COPY packages/config ./packages/config
COPY packages/shared ./packages/shared
COPY packages/canvas-engine ./packages/canvas-engine
COPY packages/crdt ./packages/crdt
COPY packages/ui ./packages/ui
COPY apps/web ./apps/web

RUN npm run build --workspace=@mirro/web

FROM nginx:1.27-alpine AS runner
COPY infrastructure/nginx/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/health || exit 1
