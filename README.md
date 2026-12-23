# Mirro

Real-time collaborative infinite whiteboard monorepo foundation.

> **Status:** Initial monorepo scaffolding only. Core product features (whiteboard canvas interactions, authentication flows, CRDT persistence, and AI workflows) are intentionally not implemented yet.

## Tech Stack

- **Monorepo:** npm workspaces + Turborepo
- **Language:** TypeScript (strict mode, ESM)
- **Frontend:** React + Vite (`apps/web`)
- **Backend API:** Node.js + Express (`apps/api`)
- **Realtime:** Yjs + Hocuspocus (`apps/realtime`)
- **Database:** PostgreSQL + Prisma (`packages/database`)
- **Background Jobs:** Redis + BullMQ (`apps/ai-worker`)
- **AI Integration:** OpenAI SDK (`packages/ai`)
- **Infrastructure:** Docker Compose

## Repository Structure

```text
mirro/
├── apps/
│   ├── web/                 # React + Vite frontend
│   ├── api/                 # Express REST API (health check)
│   ├── realtime/            # Hocuspocus + Yjs WebSocket server
│   └── ai-worker/           # BullMQ background AI worker
├── packages/
│   ├── database/            # Prisma schema and shared client
│   ├── auth/                # Auth contracts and token helpers
│   ├── permissions/         # Shared RBAC policies (API & realtime)
│   ├── shared/              # Shared types and Zod schemas
│   ├── crdt/                # Yjs document factory & root keys (framework-free)
│   ├── canvas-engine/       # Pure 2D geometry & viewport math
│   ├── ai/                  # AI job schemas & OpenAI client factory
│   ├── config/              # Shared TS, ESLint, and Prettier configs
│   └── ui/                  # Reusable React UI components
├── tests/
│   ├── integration/
│   ├── e2e/
│   └── load/
├── infrastructure/
│   ├── docker/
│   ├── nginx/
│   └── scripts/
├── docker-compose.yml       # PostgreSQL & Redis for local development
├── turbo.json
├── tsconfig.base.json
└── .env.example
```

## Architectural Principles

- **CRDT-first:** Yjs is the future authoritative source of truth for collaborative board state. `@mirro/crdt` has zero React or Express dependencies so browser, REST API, and AI worker mutations can share one mutation layer.
- **Shared authorization:** `@mirro/permissions` centralizes board role policies (`OWNER`, `EDITOR`, `COMMENTER`, `VIEWER`) for reuse by both `apps/api` and `apps/realtime`.
- **Independent apps:** Each app under `apps/` has its own `package.json`, `build`, `dev`, `lint`, `typecheck`, and `test` scripts.
- **Strict dependency direction:** Shared packages never import from `apps/*`.

## Prerequisites

- Node.js `>= 22`
- npm `>= 10` (do **not** use pnpm, Yarn, or Nx)
- Docker & Docker Compose (for local PostgreSQL and Redis)

## Getting Started

1. **Install dependencies:**

   ```bash
   npm install
   ```

2. **Configure environment variables:**

   ```bash
   cp .env.example .env
   ```

   On PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

3. **Start PostgreSQL and Redis:**

   ```bash
   npm run infra:up
   ```

4. **Generate Prisma client and push the initial schema:**

   ```bash
   npm run db:generate
   npm run db:push
   ```

5. **Run all apps in development mode:**

   ```bash
   npm run dev
   ```

Default local endpoints:

- Web frontend: `http://localhost:5173`
- API health check: `http://localhost:4000/health`
- Realtime WebSocket server: `ws://localhost:4001`
- PostgreSQL: `localhost:5432`
- Redis: `localhost:6379`

## Root Commands

| Command                | Description                                        |
| ---------------------- | -------------------------------------------------- |
| `npm run dev`          | Run all apps and package watchers via Turborepo    |
| `npm run build`        | Build all packages and apps in dependency order    |
| `npm run lint`         | Run ESLint across all workspaces                   |
| `npm run test`         | Run Vitest suites across all workspaces            |
| `npm run typecheck`    | Run strict TypeScript checks across all workspaces |
| `npm run format`       | Format repository files with Prettier              |
| `npm run format:check` | Check Prettier formatting without modifying files  |
| `npm run db:generate`  | Generate the Prisma client in `@mirro/database`    |
| `npm run db:validate`  | Validate `packages/database/prisma/schema.prisma`  |
| `npm run db:push`      | Push Prisma schema directly to local PostgreSQL    |
| `npm run db:migrate`   | Create and apply a Prisma development migration    |
| `npm run infra:up`     | Start PostgreSQL and Redis via Docker Compose      |
| `npm run infra:down`   | Stop PostgreSQL and Redis containers               |

## Running Applications Independently

```bash
npm run dev --workspace=@mirro/web
npm run dev --workspace=@mirro/api
npm run dev --workspace=@mirro/realtime
npm run dev --workspace=@mirro/ai-worker
```

To verify the AI worker handles a test job when Redis is running:

```powershell
$env:AI_ENQUEUE_STARTUP_PING="true"; npm run dev --workspace=@mirro/ai-worker
```

```bash
AI_ENQUEUE_STARTUP_PING=true npm run dev --workspace=@mirro/ai-worker
```
