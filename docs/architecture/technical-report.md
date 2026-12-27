# Mirro — Final Technical Report & Production Readiness Assessment

> **Generated:** 2026-12-25  
> **Repository:** `mirro` (npm workspaces + Turborepo, TypeScript strict mode, ESM)

---

## 1. System Architecture

Mirro is a real-time collaborative infinite whiteboard built around a **CRDT-first, single-port server** architecture.

```mermaid
flowchart TB
  Browser["Browser Clients (apps/web: React + Vite + Yjs)"]
  Nginx["Reverse Proxy (infrastructure/nginx/nginx.conf :80)"]
  API["Single-Port Server (apps/api + @mirro/realtime :4000)\nREST /api · Liveness /health · Readiness /ready · WS /ws"]
  PG["PostgreSQL 16\n(Relational Auth/RBAC + Opaque Yjs Snapshots & Updates)"]
  Redis["Redis 7\n(BullMQ Queue + Optional Pub/Sub Coordination)"]
  Worker["AI Worker (apps/ai-worker: BullMQ + @mirro/ai)"]

  Browser -->|"HTTPS REST + WSS /ws"| Nginx
  Nginx -->|"http://api:4000 (/api, /health, /ready, /ws)"| API
  API --> PG
  API --> Redis
  Worker --> Redis
  Worker --> PG
```

### Key Architectural Invariants
- **Single source of truth:** Yjs (`@mirro/crdt`) stores authoritative collaborative board state using nested `Y.Map` + `Y.Text` entries (schema v2 with transparent v1 fallback). Browser edits, REST API mutations, templates, imports, and approved AI proposals all flow through the shared CRDT mutation layer.
- **Single HTTP server & port:** `apps/api/src/server.ts` creates exactly one `http.Server` on `API_PORT` (`4000` default) and attaches `@mirro/realtime` via `WebSocketServer({ noServer: true })` on `/ws`. There is no separate WebSocket listener or port.
- **Reverse proxy single upstream:** `infrastructure/nginx/nginx.conf` proxies `/api/`, `/health`, `/ready`, and `/ws` (with `Upgrade` / `Connection "upgrade"`) to the exact same `api:4000` upstream.
- **Strict monorepo boundaries:** Shared packages (`@mirro/shared`, `@mirro/canvas-engine`, `@mirro/crdt`, `@mirro/permissions`, `@mirro/auth`, `@mirro/database`, `@mirro/ai`, `@mirro/ui`) never import from `apps/*`.

### Product Capabilities Added / Completed
- **Templates (Part 1):** 6 editable templates (`retrospective`, `brainstorming`, `mind_map`, `user_journey`, `system_design`, `kanban`) defined once in `@mirro/canvas-engine/src/templates.ts`, validated against `BoardObjectSchema`, exposed via `GET /api/templates`, `POST /api/workspaces/:workspaceId/boards` (`templateId`), `POST /api/boards/:boardId/template`, and `TemplatePickerModal`.
- **Exports & Validated Import (Part 2):** PNG, SVG, PDF (zero-dependency PDF 1.4 writer), and JSON exports supporting entire board or selected objects, preserving positions, dimensions, rotations, text formatting (`fontSize`, `fontWeight`, `fontStyle`, `underline`, `strikethrough`, `align`), and routed connectors. Strict XML escaping prevents SVG/XSS injection. Hardened JSON import enforces byte/object limits, rejects prototype-pollution keys, validates schema/version migrations, and reports dangling reference diagnostics.
- **Board & Workspace Organization (Part 3):** Board duplication (independent CRDT snapshot copy), archival/restoration (with live WS permission updates), case-insensitive search (`title` + `description`), per-user Favorites and Recent visits (`UserBoardState`), cross-workspace move (`POST /api/boards/:boardId/move`), workspace rename/create, and DB-level RBAC filtering and pagination.
- **History, Online/Offline Flag & Comments Threads (Part 3.5):**
  - `HistoryPanel` — Versions tab (immutable checkpoints + live-broadcast restore) and filterable Activity tab (chronological `ActivityEvent` audit log) with local undo/redo fallback.
  - `useNetworkStatus` + `OfflineBanner` + top-bar `Online` / `Reconnecting…` / `Offline` pill tracking browser connectivity + realtime WebSocket status across both local and server boards.
  - `CommentsPanel` + `CommentPinsOverlay` + `useBoardComments` + Comment tool (`C`) supporting canvas-pinned and object-anchored threads, replies, `@mention` autocomplete, inline edit/delete, resolve/reopen, and jump-to-pin panning.

---

## 2. Database Schema & Indexes

Managed via Prisma 7 (`packages/database/prisma/schema.prisma`) and PostgreSQL 16. Six additive migrations exist under `packages/database/prisma/migrations/`, ending with `20261225050000_board_org_user_state`.

Core models:
- **Identity & Sessions:** `User`, `UserSession` (SHA-256 hashed refresh tokens, rotation family IDs, reuse revocation).
- **RBAC:** `Role`, `Permission`, `RolePermission`, `WorkspaceMembership`, `WorkspaceMembershipRole`, `BoardAccessGrant`, `BoardAccessGrantRole`.
- **Organization & Collaboration:** `Workspace`, `Board` (`accessMode: INHERIT | RESTRICTED`, `archivedAt`, `deletedAt`), `UserBoardState` (`favoritedAt`, `lastOpenedAt`, unique `[userId, boardId]`), `Invitation`, `ShareLink`, `Comment`, `CommentMention`, `Notification`, `ActivityEvent` (including `BOARD_MOVED` and `BOARD_VERSION_RESTORED`).
- **CRDT Persistence (no relational board-object tables):**
  - `BoardDocument` — opaque binary Yjs snapshot, state vector, monotonic `version` / `compactedVersion`.
  - `BoardDocumentUpdate` — append-only incremental binary updates (`version > compactedVersion`).
  - `BoardDocumentSnapshot` — immutable labeled snapshots for version history & restore.
- **Realtime Tickets & AI Jobs:** `WebSocketTicket` (SHA-256 hash, single-use, DB `CHECK` constraint binding strictly to user session OR share link), `AiJob`.

Performance indexes added in `20261225050000_board_org_user_state`:
- `boards (workspaceId, deletedAt, archivedAt, updatedAt)`
- `boards (deletedAt, archivedAt, updatedAt)`
- `user_board_states (userId, favoritedAt)`
- `user_board_states (userId, lastOpenedAt)`
- `user_board_states (boardId)`

---

## 3. Authorization Model

All authorization is enforced **server-side** via `@mirro/permissions` and `AuthorizationService` (frontend checks are UI conveniences only).

| Role | Scope | Key Permissions |
| --- | --- | --- |
| `OWNER` | Workspace | Full workspace & board control, delete workspace, ownership transfer |
| `ADMIN` | Workspace | Manage members, boards, sharing (overrides `RESTRICTED` boards), cannot delete workspace |
| `EDITOR` | Workspace / Board | Read, update, duplicate, export, CRUD/reorder objects, comments & resolve, AI generate & apply |
| `COMMENTER` | Workspace / Board | Read, export, create/update/delete own comments |
| `VIEWER` | Workspace / Board | Read-only access (no export, no mutation, no comments) |

Key security guarantees:
- **RESTRICTED boards** block workspace `EDITOR`/`COMMENTER`/`VIEWER` members and anonymous share links unless an explicit `BoardAccessGrant` exists (`OWNER`/`ADMIN` retain override).
- **Live enforcement:** WebSocket mutations re-verify live DB authorization before accepting updates and immediately disconnect or downgrade on `AccessRevocationEvent` (`board_deleted`, `share_link_revoked`, `session_revoked`, `board_access_mode_changed`, `board_archive_changed`, `board_moved`, role/grant changes).
- **Evaluation API:** `POST /api/eval/session`, `GET/POST /api/boards/:boardId/objects`, and `PATCH /api/boards/:boardId/objects/:id` are mounted only when `ENABLE_EVAL_API=true`, and `apps/api/src/config/env.ts` refuses to start if `ENABLE_EVAL_API=true` in `NODE_ENV=production`.

---

## 4. API Documentation Summary

All error responses use `{ error: { code, message, details? } }`. Responses include `X-Request-Id`.

- **Health & Monitoring:** `GET /health` (liveness), `GET /ready` (DB + drain readiness), `GET /metrics` (Prometheus exposition format; requires `METRICS_TOKEN` Bearer header in production, blocked at Nginx).
- **Auth:** `/api/auth/register`, `/login`, `/refresh`, `/logout`, `/logout-all`, `/me`, `/sessions`.
- **Templates:** `GET /api/templates`, `POST /api/boards/:boardId/template` (`{ templateId, mode: "append"|"replace", offsetX, offsetY }`).
- **Workspaces & Boards:** `GET/POST /api/workspaces`, `PATCH/DELETE /api/workspaces/:workspaceId`, `GET/POST /api/workspaces/:workspaceId/boards` (accepts `templateId`, `search`, `archived`, `favorite`, `recent`, `sort`), `GET /api/boards`, `POST /api/boards/:boardId/duplicate`, `/archive`, `/restore`, `/move`, `/visit`, `PUT/DELETE /api/boards/:boardId/favorite`.
- **Documents, Versions & Exports:** `GET/PUT /api/boards/:boardId/document`, `GET/POST /api/boards/:boardId/versions`, `POST /api/boards/:boardId/versions/:versionId/restore`, `GET /api/boards/:boardId/export?format=svg|json&selectedIds=...`.
- **Evaluation / Simple Object REST Contract:** `POST /api/eval/session`, `GET/POST /api/boards/:boardId/objects`, `PATCH /api/boards/:boardId/objects/:id` (flag-gated behind `ENABLE_EVAL_API=true`, CRDT-backed, disabled in production).
- **Collaboration & AI:** `/api/boards/:boardId/ws-ticket`, `/access`, `/collaborators`, `/grants`, `/invitations`, `/share-links`, `/comments`, `/activity`, `/ai/jobs`, `/api/notifications`.

---

## 5. WebSocket Architecture & Multi-Instance Coordination

- **Endpoint:** `ws(s)://<host>:<API_PORT>/ws?boardId=<id>&ticket=<opaque>`.
- **Auth & Handshake:** Rejects unknown paths (`404`), rejects JWTs in query parameters (`400`), enforces strict `Origin` allowlist (`403`), atomically consumes single-use hashed ticket in PostgreSQL (`401`), enforces live board access (`401`/`403`), and enforces per-board / per-user connection limits (`429`).
- **Hardening:**
  - Heartbeat `ping`/`pong` cleans up dead sockets and stale presence.
  - Per-connection token-bucket rate limiting (`WS_MAX_MESSAGES_PER_SECOND`, `WS_MAX_AWARENESS_PER_SECOND`; closes abusive sync spammers with `4429`).
  - Backpressure guard (`WS_MAX_BUFFERED_BYTES`): drops non-critical awareness frames when congested and terminates stalled sockets.
  - Non-binary frame spam rejected with `1003 Unsupported Data`.
  - Graceful shutdown sends WebSocket close frame `1001 Going Away` to all active clients, flushes pending writes, drains HTTP connections, closes AI queue, and disconnects Prisma.
- **Multi-Instance Coordination Strategy:**
  - `apps/realtime/src/redis-coordination.ts` provides Redis pub/sub fan-out across two channels: `mirro:board-events` (incremental updates & version restores) and `mirro:access-revocations`.
  - PostgreSQL remains the durable authority (row-locked `SELECT ... FOR UPDATE` on `board_documents`, version-monotonic update reads).
  - **Routing guidance:** Single instance handles small-to-medium deployments cleanly with zero Redis pub/sub overhead. When horizontally scaling beyond one `api` container, enable `REDIS_URL`, run `prisma migrate deploy` before rolling out, and use **board-id sticky routing** (e.g., Nginx `hash $arg_boardId consistent;`) where feasible to minimize cross-instance room fan-out while still relying on Redis pub/sub for REST/AI/revocation propagation.

---

## 6. Deployment Instructions (Production)

1. Copy `.env.example` and configure strong production values for `POSTGRES_USER`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `AUTH_TOKEN_SECRET` (≥ 32 chars), `CORS_ORIGIN` (no `*`), `PUBLIC_ORIGIN`, and optionally `OPENAI_API_KEY` and `METRICS_TOKEN`. Keep `ENABLE_EVAL_API=false`.
2. Validate Compose configuration:
   ```bash
   docker compose -f docker-compose.prod.yml config
   ```
3. Build and start services:
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```
4. Apply database migrations and seed roles/permissions:
   ```bash
   npx --workspace=@mirro/database prisma migrate deploy
   npm run db:seed
   ```
5. Verify `/health` and `/ready` return `200`, and terminate TLS at your edge load balancer / ingress in front of port `80`.

---

## 7. Backup & Recovery

Scripts are provided in `infrastructure/scripts/`:
- `backup-postgres.sh` / `backup-postgres.ps1`: creates timestamped custom-format `pg_dump` backups with SHA-256 checksums.
- `restore-postgres.sh`: verifies checksum before running `pg_restore --clean --if-exists`.
- **Snapshot restoration:** Board-level rollback is built into `BoardDocumentPersistence.replaceWithSnapshot`, creating a new monotonic version and broadcasting CRDT convergence deltas to all connected collaborators without dropping connections.
- **Recommended RPO/RTO practice:** Schedule nightly full dumps + continuous WAL archiving in production, and run periodic restore drills into an isolated staging database verifying `SELECT count(*) FROM board_documents` and hydrating a sample board.

---

## 8. Security Considerations & Audit Findings

Controls in place:
- Argon2id password hashing, HttpOnly rotating refresh cookies, live `UserSession` revocation checks, JWT issuer/audience verification.
- Helmet security headers, `x-powered-by` disabled, explicit `CORS_ORIGIN` validation (wildcard refused in production), `TRUST_PROXY` support, `X-Request-Id` correlation.
- Global API, Auth, AI, and WS-ticket rate limiters (`express-rate-limit` v8 named import).
- Strict Zod runtime validation on all routes, SVG XML escaping & CSS color sanitization, hardened JSON import limits & prototype-key rejection.
- Structured JSON logging with automatic secret redaction (`password`, `token`, `secret`, `authorization`, `cookie`, `ticket`, `apiKey`).
- `ENABLE_EVAL_API=true` hard-refused in production.

**`npm audit` Results (2026-12-25):**
- **Production/runtime dependencies:** `0` vulnerabilities.
- **Dev/CLI dependencies:** `4` `high` advisories (`prisma`, `@prisma/config`, `effect`, `mysql2`), all rooted in `prisma@7.10.1` CLI and requiring a semver-major upgrade to `prisma@8.0.1`. Left unupgraded intentionally to avoid breaking Prisma 7 client/adapter compatibility; track for the planned Prisma 8 migration.

---

## 9. Performance Findings (Measured)

Benchmarked with `npx tsx tests/load/realtime-load.ts` against local Node `v24.21.0`, PostgreSQL 16, and the real single-port Mirro HTTP/WS server:

| Metric | Measured Value | Notes |
| --- | --- | --- |
| 2,000-object Yjs doc build & encode | `304.8 ms` | Snapshot size: `794.2 KB` |
| Avg incremental Yjs update (on 2k doc) | `2.22 ms` | Field-level nested `Y.Map` / `Y.Text` |
| Compaction (50 pending updates) | `273.3 ms` | Compacted size: `794.8 KB` |
| 2,000-object SVG export | `104.6–108.0 ms` | Output size: `1,211.7 KB` |
| 2,000-object JSON export | `70.6–73.5 ms` | Output size: `538.2 KB` |
| DB persist 2k snapshot (solo run) | `110.0 ms` | `222.1 ms` under concurrent test load |
| DB snapshot create (solo run) | `542.9 ms` | Full compaction + row insert |
| DB reload & hydrate 2k objects (solo run) | `189.9 ms` | `2000/2000` objects intact |
| 10 concurrent WS editors (50 updates) | `50/50 converged` | Client send p50 `0.64 ms`, p95 `3.66 ms`, max `9.07 ms` |
| Reconnection & offline merge | `52/52 merged` | Zero lost writes across WS offline + REST edit |

**Observed bottleneck & scaling note:** `BoardRoom.enqueueClientUpdate` executes serial PostgreSQL transactions (live auth check + `FOR UPDATE` row lock + insert update + update doc) per incoming WS message (~45 ms/op on local Postgres, ≈ 22 persisted ops/sec per board). This comfortably handles 10+ concurrent human collaborators, and horizontal scaling is not yet required for single-board throughput. For high-frequency burst workloads (e.g., 50+ simultaneous editors dragging continuously), consider micro-batching queued updates inside a single DB transaction (25–50 ms window) before adding multi-node complexity.

---

## 10. Known Limitations & Test Status

- **Live OpenAI API calls:** AI integration tests run with a mocked structured provider; live `OPENAI_API_KEY` quality/latency was not exercised in automated runs.
- **PDF export:** Uses a zero-dependency single-page PDF 1.4 writer embedding a high-resolution JPEG (capped at `4096px` max edge / `16M px` area to prevent browser OOM). Extremely large boards downscale cleanly while preserving aspect ratio; selectable vector text inside PDF is not yet supported.
- **Prisma CLI devDependency audit:** 4 high transitive advisories in `prisma@7.10.1` require major upgrade to Prisma 8.
- **Rate limiter store:** `express-rate-limit` currently uses the default in-memory store per Node instance; for multi-instance production deployments, attach a Redis store (`rate-limit-redis`).
- **Verification status (all actually executed on 2026-12-25):**
  - `npm run build` — **13/13 packages passed** (after fixing weak-type annotation on `BoardEntityLike.workspace`).
  - `npm run typecheck` — **13/13 packages passed** (after adding `mentionedUserIds: undefined` in `useBoardComments.ts`).
  - `npm run lint` — **13/13 packages passed** (0 errors, 0 warnings).
  - `npm test` (unit/package suites) — **12/12 non-API packages passed** (`@mirro/canvas-engine`: 88/88 tests across 14 files, plus `@mirro/shared`, `@mirro/auth`, `@mirro/permissions`, `@mirro/crdt`, `@mirro/ai`, `@mirro/realtime`, `@mirro/ai-worker`, `@mirro/web`).
  - `@mirro/api` integration tests (run sequentially with `--no-file-parallelism`) — **31/31 tests passed** across 7 files (`realtime`, `ai`, `boards-api`, `api`, `authorization-workflows`, `product-features`, `board-object-mapper`). Note: when executed in parallel against a single PostgreSQL instance, Vitest's default 5s timeout triggers contention timeouts.
  - Playwright E2E (`apps/web`) — **3 passed, 1 skipped** (`perf-2k.spec.ts` + `whiteboard.spec.ts` passed; `collaboration.spec.ts` skipped without external live server).
  - Browser 2,000-object perf highlights (`perf-2k.spec.ts`): initial JS heap `38.3 MB`, `pan_hand_drag` median `33.4 ms` (0 long tasks), `drag_single_object` median `33.4 ms` (0 long tasks), `pan_with_2000_selected` median `33.4 ms` (0 long tasks); zoomed-out worst case rendering all 2,000 DOM nodes simultaneously hits `283.4 ms` median (expected React Flow DOM ceiling).
  - Load test (`npx tsx tests/load/realtime-load.ts`) — **50/50 concurrent editor ops converged**, **52/52 merged after offline reconnect**, `2000/2000` objects reloaded from PostgreSQL.
  - `docker compose -f docker-compose.prod.yml config` — **exit 0** (valid).
  - `prisma validate` & `prisma migrate deploy` (`20261225050000_board_org_user_state`) — **applied cleanly**.
  - `npm audit` — **0 runtime vulnerabilities**; 4 high transitive advisories in `prisma@7.10.1` devDependency.
