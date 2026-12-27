# Mirro Architecture

**Mirro** is a real-time collaborative infinite whiteboard built as a strict TypeScript monorepo (`npm` workspaces + Turborepo, ESM, Node.js `>= 22`). It combines a **CRDT-first document model** (Yjs) with **PostgreSQL** durable persistence, **server-side live RBAC**, a **single-port HTTP/WebSocket server**, and an **asynchronous BullMQ AI pipeline**.

Related deep-dive documents:

- [AGENTS.md](./AGENTS.md) — engineering rules, golden invariants, and conventions
- [docs/architecture/authorization.md](./docs/architecture/authorization.md) — full role × permission matrix and access evaluation rules
- [docs/architecture/database-schema.md](./docs/architecture/database-schema.md) — initial relational schema design notes
- [docs/architecture/technical-report.md](./docs/architecture/technical-report.md) — production readiness report and benchmark results

> **Note:** This file reflects the current codebase directly. Older notes in `README.md` and `docs/architecture/` occasionally lag behind recent migrations and realtime/AI implementations.

---

## 1. Core Architectural Invariants

1. **Yjs is the single source of truth for board contents.** Board objects are never duplicated into relational SQL rows; PostgreSQL stores opaque Yjs binary snapshots and incremental updates.
2. **One CRDT mutation pathway.** Browser interactions, REST API mutations, template inserts, JSON imports, and approved AI proposals all flow through `@mirro/crdt`.
3. **Server-side live authorization.** Client checks are strictly UX hints. Every REST request and WebSocket upgrade/mutation evaluates live PostgreSQL sessions, memberships, grants, and board `accessMode` via `@mirro/permissions`.
4. **Single HTTP server and port.** `apps/api` serves REST (`/api`), liveness (`/health`), readiness (`/ready`), Prometheus metrics (`/metrics`), and WebSocket collaboration (`/ws`) on one `http.Server` (`API_PORT`, default `4000`). `@mirro/realtime` is an importable module attached via `WebSocketServer({ noServer: true })` with no standalone listener.
5. **Strict monorepo dependency direction.** Applications (`apps/*`) may depend on shared packages (`packages/*`); shared packages never import from `apps/*`. `@mirro/crdt` has zero React, Express, Prisma, `ws`, or browser dependencies.
6. **AI is async and proposal-based.** BullMQ jobs run outside the request path, carry identifiers only (never secrets or cached permissions), and store validated proposals (`PENDING_REVIEW`) that only mutate `board_documents` after explicit user approval and live permission/version checks.

---

## 2. System Architecture Diagrams

### 2.1 Deployment & Runtime Topology

```mermaid
flowchart TB
    Browser["Browser Client (apps/web: React 19 + Vite 8 + React Flow + Yjs)"]
    Nginx["Reverse Proxy (Nginx :80)\ninfrastructure/nginx/nginx.conf"]
    API["Single-Port Server (apps/api + @mirro/realtime :4000)\nREST /api · /health · /ready · /metrics · WS /ws"]
    PG[("PostgreSQL 16\nAuth, RBAC, Metadata, Yjs Snapshots & Updates")]
    Redis[("Redis 7\nBullMQ Queue + Pub/Sub Coordination")]
    Worker["AI Worker (apps/ai-worker)\nStandalone or EMBED_AI_WORKER=true"]
    LLM["OpenAI-Compatible LLM API\n(OPENAI_API_KEY / OPENAI_BASE_URL)"]

    Browser -->|"HTTPS REST + WSS /ws"| Nginx
    Nginx -->|"http://api:4000 (/api, /health, /ready, /ws)"| API
    Nginx -.->|"blocks /metrics (404)"| Browser
    API -->|"Prisma 7 (@prisma/adapter-pg)"| PG
    API -->|"BullMQ enqueue: mirro-ai-jobs"| Redis
    API <-->|"Pub/Sub: mirro:board-events,\nmirro:access-revocations,\nmirro:notifications"| Redis
    API -->|"Publish: mirro:ai-cancel"| Redis
    Worker -->|"Consume: mirro-ai-jobs"| Redis
    Worker -->|"Subscribe: mirro:ai-cancel"| Redis
    Worker -->|"Load board state & persist proposals"| PG
    Worker -->|"Structured JSON generation"| LLM
```

### 2.2 Monorepo Workspace Dependency Graph

Edges match each workspace's `package.json` dependencies (`@mirro/config` dev tooling omitted for clarity).

```mermaid
flowchart LR
    subgraph Apps["Applications (apps/*)"]
        Web["apps/web (@mirro/web)"]
        Api["apps/api (@mirro/api)"]
        Realtime["apps/realtime (@mirro/realtime)"]
        AiWorker["apps/ai-worker (@mirro/ai-worker)"]
    end

    subgraph Packages["Shared Packages (packages/*)"]
        Shared["@mirro/shared"]
        Canvas["@mirro/canvas-engine"]
        Crdt["@mirro/crdt"]
        Auth["@mirro/auth"]
        Perms["@mirro/permissions"]
        Db["@mirro/database"]
        Ai["@mirro/ai"]
        Ui["@mirro/ui"]
    end

    Web --> Canvas
    Web --> Crdt
    Web --> Shared
    Web --> Ui

    Api --> Ai
    Api --> AiWorker
    Api --> Auth
    Api --> Canvas
    Api --> Crdt
    Api --> Db
    Api --> Perms
    Api --> Realtime
    Api --> Shared

    Realtime --> Auth
    Realtime --> Crdt
    Realtime --> Perms
    Realtime --> Shared

    AiWorker --> Ai
    AiWorker --> Crdt
    AiWorker --> Db
    AiWorker --> Perms
    AiWorker --> Shared

    Ai --> Canvas
    Ai --> Crdt
    Ai --> Shared
    Crdt --> Canvas
    Crdt --> Shared
    Canvas --> Shared
    Auth --> Shared
    Perms --> Shared
    Db --> Perms
```

### 2.3 Realtime Collaboration, Persistence & Revocation Flow

All WebSocket traffic uses binary framing prefixed by `WS_MESSAGE_TYPE` (`SYNC = 0`, `AWARENESS = 1`, `META = 2`) over `ws(s)://<host>:<API_PORT>/ws?boardId=<id>&ticket=<opaque>`.

```mermaid
sequenceDiagram
    participant C as Browser (apps/web)
    participant A as API (apps/api)
    participant R as Realtime Room (@mirro/realtime)
    participant DB as PostgreSQL
    participant Red as Redis Pub/Sub

    C->>A: POST /api/boards/:boardId/ws-ticket
    A->>DB: Check live auth & store SHA-256 hashed single-use ticket
    A-->>C: { ticket, expiresAt, wsPath: "/ws", canEdit }

    C->>R: HTTP Upgrade /ws?boardId=...&ticket=... (Origin checked)
    R->>DB: Atomic consume ticket + live session/board RBAC check
    R-->>C: 101 Switching Protocols + META connection_ready + SYNC Step 1/2

    C->>R: Binary SYNC update (Yjs delta)
    R->>DB: Live RBAC check + SELECT ... FOR UPDATE + insert update + bump version
    R-->>C: META sync_ack (version, savedAt)
    R-->>C: Broadcast delta to other sockets in room
    R->>Red: Publish mirro:board-events (peer instances)

    Note over A,R: On role change, grant removal, archive, delete, or logout
    A->>Red: Publish mirro:access-revocations (and notify in-process room)
    R-->>C: META permission_changed OR close (4401 session / 4403 permission)
```

### 2.4 Asynchronous AI Job Lifecycle

```mermaid
sequenceDiagram
    participant C as Browser
    participant A as API (apps/api)
    participant DB as PostgreSQL
    participant Q as Redis / BullMQ
    participant W as AI Worker (apps/ai-worker)
    participant LLM as OpenAI-Compatible API

    C->>A: POST /api/boards/:boardId/ai/jobs
    A->>DB: Verify ai.generate + create AiJob (QUEUED, baseBoardVersion)
    A->>Q: Enqueue minimal payload { aiJobId, boardId, requestedById, type }
    A-->>C: 202 Accepted (AiJob)

    W->>Q: Dequeue job (concurrency configurable, default 2)
    W->>DB: Mark PROCESSING + load board state
    W->>LLM: Generate structured output (abortable via mirro:ai-cancel)
    LLM-->>W: Structured JSON response
    W->>W: Validate & compile proposal via @mirro/ai
    W->>DB: Save result + proposedOperations (COMPLETED, PENDING_REVIEW)

    opt User cancels while running
        C->>A: POST /api/boards/:boardId/ai/jobs/:jobId/cancel
        A->>Q: Publish mirro:ai-cancel { jobId, requestedAt }
        W->>W: AbortController.abort()
    end

    C->>A: POST /api/boards/:boardId/ai/jobs/:jobId/apply
    A->>DB: Re-check ai.apply + live permissions + apply via @mirro/crdt transaction
    A->>Q: Broadcast update via realtime / mirro:board-events
    A-->>C: 200 OK (appliedVersion, appliedObjectIds)
```

---

## 3. Data Model

### 3.1 Storage Separation

Mirro intentionally separates data across four tiers so each store handles what it is best at:

| Store                               | What Lives Here                                                                                                                                                                                                                               | Authoritative?                              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **PostgreSQL (relational tables)**  | Users, sessions, workspaces, boards, RBAC roles/permissions/grants, invitations, share links, per-user board state (`favorites`/`recent`), single-use WS tickets, comments & mentions, notifications, activity audit log, AI jobs & proposals | Yes (metadata, authz, comments, history)    |
| **PostgreSQL (opaque binary CRDT)** | `board_documents` (current Yjs snapshot + state vector), `board_document_updates` (append-only deltas), `board_document_snapshots` (immutable checkpoints)                                                                                    | Yes (board canvas contents)                 |
| **Redis**                           | BullMQ job queue (`mirro-ai-jobs`), transient pub/sub coordination (`mirro:board-events`, `mirro:access-revocations`, `mirro:notifications`, `mirro:ai-cancel`)                                                                               | No (never stores board state or WS tickets) |
| **Browser memory / awareness**      | Live cursors, active selection IDs (max 500), active tool, viewport pan/zoom, local undo/redo stack (`Y.UndoManager`)                                                                                                                         | No (ephemeral UI & presence)                |

### 3.2 Relational Entity-Relationship Diagram (23 Prisma Models)

Schema source: `packages/database/prisma/schema.prisma` (7 migrations through `20261227000000_ai_job_undo`).

```mermaid
erDiagram
    %% Identity & Sessions
    users ||--o{ user_sessions : "owns"
    user_sessions ||--o| user_sessions : "replacedBy"
    users ||--o{ ws_tickets : "requests"
    user_sessions ||--o{ ws_tickets : "binds"
    share_links ||--o{ ws_tickets : "binds (alt)"

    %% Tenancy & RBAC
    users ||--o{ workspace_memberships : "joins"
    workspaces ||--o{ workspace_memberships : "has"
    workspaces ||--o{ boards : "contains"
    users ||--o{ board_access_grants : "receives"
    boards ||--o{ board_access_grants : "grants"
    workspace_memberships ||--o{ workspace_membership_roles : "assigned"
    board_access_grants ||--o{ board_access_grant_roles : "assigned"
    roles ||--o{ workspace_membership_roles : "WORKSPACE scope"
    roles ||--o{ board_access_grant_roles : "BOARD scope"
    roles ||--o{ role_permissions : "includes"
    permissions ||--o{ role_permissions : "mapped"

    %% Sharing & Organization
    workspaces ||--o{ invitations : "targets"
    boards ||--o{ invitations : "targets"
    roles ||--o{ invitations : "grants"
    boards ||--o{ share_links : "exposes"
    roles ||--o{ share_links : "BOARD scope"
    users ||--o{ user_board_states : "tracks"
    boards ||--o{ user_board_states : "favorite/recent"

    %% CRDT Persistence
    boards ||--o| board_documents : "current state"
    boards ||--o{ board_document_updates : "append-only deltas"
    boards ||--o{ board_document_snapshots : "checkpoints"
    boards ||--o{ ws_tickets : "scopes"

    %% Collaboration, Audit & AI
    boards ||--o{ comments : "threads"
    comments ||--o{ comments : "replies"
    comments ||--o{ comment_mentions : "mentions"
    users ||--o{ comment_mentions : "mentioned"
    users ||--o{ notifications : "receives"
    workspaces ||--o{ notifications : "context"
    boards ||--o{ notifications : "context"
    comments ||--o{ notifications : "context"
    invitations ||--o{ notifications : "context"
    workspaces ||--o{ activity_events : "audit"
    boards ||--o{ activity_events : "audit"
    boards ||--o{ ai_jobs : "processes"
    users ||--o{ ai_jobs : "requests/decides"
```

### 3.3 Domain Summary & Database-Level Constraints

| Domain                       | Tables                                                                                                                                                                       | Key Constraints & Lifecycle Rules                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Identity & Sessions**      | `users`, `user_sessions`, `ws_tickets`                                                                                                                                       | Lowercase unique `users.email` (Argon2id `passwordHash`). `user_sessions` stores SHA-256 `tokenHash`, `familyId`, and `replacedBySessionId` for rotation & reuse revocation. `ws_tickets` stores hashed single-use tickets; SQL `CHECK` enforces principal XOR: either `(userId, sessionId)` **or** `shareLinkId`.                  |
| **Tenancy & RBAC**           | `workspaces`, `boards`, `workspace_memberships`, `board_access_grants`, `roles`, `permissions`, `role_permissions`, `workspace_membership_roles`, `board_access_grant_roles` | Soft delete (`deletedAt`) on `workspaces` and `boards`; hard delete on memberships/grants for immediate revocation. Composite FK `(roleId, roleScope) -> roles(id, scope)` plus SQL `CHECK` constraints prevent assigning a `BOARD` role to a workspace membership or vice versa.                                                   |
| **Sharing & Per-User State** | `invitations`, `share_links`, `user_board_states`                                                                                                                            | `invitations` SQL `CHECK` enforces target-scope XOR (`WORKSPACE` + `workspaceId` vs. `BOARD` + `boardId`). `share_links` enforces `roleScope = 'BOARD'`, `maxUses IS NULL OR maxUses >= 1`, `useCount >= 0`. `user_board_states` is unique on `(userId, boardId)` for favorites and recent visits.                                  |
| **CRDT Persistence**         | `board_documents`, `board_document_updates`, `board_document_snapshots`                                                                                                      | `board_documents` holds one row per board with monotonic `version` and `compactedVersion`. `board_document_updates` and `board_document_snapshots` are uniquely indexed on `(boardId, version)`.                                                                                                                                    |
| **Collaboration & Audit**    | `comments`, `comment_mentions`, `notifications`, `activity_events`                                                                                                           | `comments` SQL `CHECK` enforces coordinate-pair consistency: `("positionX" IS NULL) = ("positionY" IS NULL)`. `comments` can anchor to canvas coordinates or an `objectId` without mutating the Yjs document. `activity_events` captures workspace/board mutations including `BOARD_MOVED` and `BOARD_VERSION_RESTORED`.            |
| **AI Pipeline**              | `ai_jobs`                                                                                                                                                                    | Tracks `status` (`QUEUED`, `PROCESSING`, `COMPLETED`, `FAILED`, `CANCELLED`), `decision` (`NONE`, `PENDING_REVIEW`, `APPLIED`, `REJECTED`, `REVERTED`), `baseBoardVersion`, optional `baseStateVector`, `appliedUndoData`, revert metadata, token counts, and idempotency keys (`unique [boardId, requestedById, idempotencyKey]`). |

Key read-path indexes added for dashboard & org queries:

- `boards (workspaceId, deletedAt, archivedAt, updatedAt)`
- `boards (deletedAt, archivedAt, updatedAt)`
- `user_board_states (userId, favoritedAt)` and `(userId, lastOpenedAt)`
- `comments (boardId, parentId, createdAt)`, `(boardId, objectId)`, `(boardId, resolvedAt)`
- `notifications (userId, readAt, createdAt)` and `activity_events (boardId, createdAt)`

### 3.4 Yjs CRDT Document Model (Schema v2)

Canonical definition: `packages/crdt/src/object-encoding.ts` and `packages/shared/src/board.ts`.

```text
Y.Doc (per board)
├── objects: Y.Map<Y.Map<unknown> | BoardObject>   # keyed by object.id
│   ├── "<id>" -> Y.Map (v2, field-level CRDT)
│   │   ├── id, type, x, y, width, height, zIndex, parentId?, locked?, updatedAt, updatedBy
│   │   ├── text / title -> Y.Text   (collaborative text fields)
│   │   └── type-specific properties (colors, font*, rotation, connector anchors/points, etc.)
│   └── "<legacy-id>" -> plain BoardObject (v1 read fallback; lazily upgraded to Y.Map on write)
└── meta: Y.Map<unknown>
    ├── title: string
    └── schemaVersion: 2
```

**Board object discriminated union (5 types):**

| Type          | Collaborative `Y.Text` Field | Notable Fields                                                                                                                            |
| ------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `sticky_note` | `text`                       | `backgroundColor`, `textColor`, `rotation`, font styling, `align`                                                                         |
| `shape`       | `text`                       | `shapeKind` (`rectangle`, `rounded_rectangle`, `ellipse`, `diamond`), fill/stroke, font styling                                           |
| `text`        | `text`                       | `fontSize`, `color`, `align`, font styling, `rotation`                                                                                    |
| `connector`   | —                            | `start`/`end` points, `sourceId`/`targetId`, `startAnchor`/`endAnchor`, `routeType` (`straight`, `orthogonal`, `curved`), arrows, `label` |
| `frame`       | `title`                      | `backgroundColor`, `borderColor`                                                                                                          |

**Text merging:** `applyMinimalTextDiff()` computes the minimal prefix/suffix diff and applies `delete` + `insert` on `Y.Text` inside the caller's transaction so concurrent edits to disjoint parts of the same note merge cleanly.

**Transaction origins (`packages/crdt/src/origins.ts`):** Every mutation tags its Yjs transaction origin (`local-user`, `remote-sync`, `api`, `ai-worker`, `system`, `hydrate`, `undo-manager`, `browser`). `Y.UndoManager` tracks **only** `local-user` transactions so remote collaborator edits, hydration, and AI applies never pollute local undo/redo stacks.

**Persistence & compaction (`apps/api/src/services/board-document.persistence.ts`):**

- Every write, compaction, snapshot, and restore acquires a PostgreSQL row lock (`SELECT ... FOR UPDATE`) on `board_documents`.
- Pending incremental updates are queried strictly by `version > compactedVersion` (never wall-clock timestamps), preventing missed updates during concurrent compaction.
- Automatic compaction runs at `COMPACTION_UPDATE_THRESHOLD = 50` updates (and on `WS_COMPACTION_INTERVAL_MS` when active).
- Restoring a snapshot (`replaceWithSnapshot`) writes a new monotonic version and broadcasts CRDT convergence deltas (`META version_restored`) so connected collaborators stay online.

---

## 4. Architectural Trade-offs

| Decision                                                                                           | Benefit                                                                                                                               | Cost / Limitation                                                                                                                                | Revisit Trigger                                                                                                                                  |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Opaque Yjs binary state vs. relational object tables**                                        | Zero dual-source-of-truth drift; conflict-free concurrent & offline merge; clean snapshot/restore model                               | Cannot query, index, or filter individual canvas objects in SQL; backups are opaque binary blobs                                                 | Need for cross-board full-text search or SQL analytics over object contents (add an async read-only projection, never a second write authority)  |
| **2. Nested `Y.Map` + `Y.Text` (v2) vs. flat object-per-key (v1)**                                 | Concurrent disjoint field edits and character-level text merges; measured `~2.22 ms` avg incremental update on a 2,000-object doc     | More encoding complexity; requires lazy v1 upgrade path on reads/writes; larger initial snapshot (`~794 KB` for 2k objects)                      | If snapshot sizes dominate cold-load latency on very large boards (> 10k objects), add delta caching or board partitioning                       |
| **3. Single-port server (`apps/api` + `@mirro/realtime`) vs. separate WS service**                 | Single deployable process and Nginx upstream; in-process notification hooks; no internal RPC auth hop; zero CORS/port mismatch issues | REST spikes and long-lived WS connections share event loop, memory, and restart blast radius                                                     | Sustained WS connection counts or CPU-bound API traffic where independent autoscaling becomes necessary                                          |
| **4. Optional embedded AI worker (`EMBED_AI_WORKER=true`) vs. standalone worker**                  | Simplifies single-container deployments while preserving clean queue decoupling                                                       | Embedding mixes LLM I/O, retries, and BullMQ polling inside the API process                                                                      | Keep `EMBED_AI_WORKER=false` in multi-instance production (default in `docker-compose.prod.yml`)                                                 |
| **5. Serial per-update Postgres transactions (`SELECT ... FOR UPDATE`) vs. write-behind batching** | Strong durability, strict monotonic versioning, crash safety, zero lost writes                                                        | `~45 ms/op` (`~22` persisted ops/sec per board) on local Postgres; high-frequency drag storms serialize on the row lock                          | 50+ simultaneous editors dragging continuously -> add a 25–50 ms micro-batching window inside one DB transaction                                 |
| **6. Live Postgres RBAC + single-use WS tickets vs. stateless role-bearing JWTs**                  | Immediate revocation; no stale role claims; JWTs never appear in WS URLs/logs                                                         | Extra DB lookup per request/mutation and an extra HTTP ticket round-trip before WebSocket upgrade                                                | If DB read latency dominates high-QPS boards, add short-TTL event-invalidated caching backed by `mirro:access-revocations`                       |
| **7. Redis pub/sub + sticky routing vs. stateful cluster coordinator**                             | Redis holds zero authoritative data; single-instance mode works without Redis; clean horizontal fan-out across 3 channels             | Cross-instance fan-out adds slight latency; requires sticky `boardId` routing (`hash $arg_boardId consistent;`) to minimize duplicate rooms      | Beyond a handful of API replicas or multi-region collaboration                                                                                   |
| **8. Async AI proposal-then-apply (`PENDING_REVIEW`) vs. direct auto-mutation**                    | Prevents bad/hallucinated LLM output from corrupting boards; re-verifies live permissions; enables cancellation via `mirro:ai-cancel` | Extra user review step; proposals can become stale relative to `baseBoardVersion`                                                                | Trusted low-risk actions (e.g., opt-in auto-tagging) — still routed through `@mirro/crdt`                                                        |
| **9. React Flow (`@xyflow/react`) DOM renderer behind `canvas-adapter.ts` vs. Canvas/WebGL**       | Fast development, native accessibility, crisp rich-text editing and selection UI                                                      | DOM ceiling when zoomed all the way out with 2,000 visible nodes (`283.4 ms` median vs. `33.4 ms` for pan/single-drag in `perf-2k.spec.ts`)      | Boards routinely displaying > 1,500–2,000 simultaneous nodes on screen (swap renderer behind `canvas-adapter.ts` without changing `@mirro/crdt`) |
| **10. Minimal-dep defaults (in-memory rate limiter, rasterized JPEG PDF export)**                  | Fewer runtime dependencies, straightforward local setup, zero-dependency PDF 1.4 writer                                               | `express-rate-limit` is per-instance (not shared across replicas); PDF export embeds a JPEG capped at `4096 px` edge (no selectable vector text) | Multi-instance prod -> attach `rate-limit-redis`; selectable vector PDF -> adopt a vector PDF renderer                                           |

---

## 5. Security Boundaries & Horizontal Scaling

### Security Controls

- **Auth & sessions:** Argon2id password hashing, short-lived JWT access tokens containing **only** `sub`, `sid`, `jti`, `iss`, `aud`, `iat`, `exp` (never roles), rotating HttpOnly refresh cookies, and live `UserSession` revocation checks.
- **WebSocket hardening:** Strict `Origin` allowlist (`403`), JWTs rejected in query strings (`400`), hashed single-use tickets (`401`), per-user/per-board connection caps (`429`), token-bucket message & awareness rate limiting (`4429`), backpressure drops for congested sockets, non-binary frame rejection (`1003`), and graceful shutdown close (`1001`).
- **Restricted boards:** `accessMode = RESTRICTED` blocks workspace `EDITOR`/`COMMENTER`/`VIEWER` members and share links unless an explicit `BoardAccessGrant` exists (workspace `OWNER` and `ADMIN` retain override).
- **API safety:** Helmet headers, explicit `CORS_ORIGIN` validation (wildcard refused in production), Zod runtime validation, SVG XML escaping, hardened JSON import limits with prototype-pollution key rejection, redacted structured logs, and `ENABLE_EVAL_API=true` hard-refused when `NODE_ENV=production`.

### Scaling Checklist (Multi-Instance Production)

1. Run PostgreSQL migrations (`prisma migrate deploy`) and `npm run db:seed` before rolling out new replicas.
2. Set `REDIS_URL` on all `api` replicas to enable `mirro:board-events`, `mirro:access-revocations`, and `mirro:notifications` fan-out.
3. Keep `EMBED_AI_WORKER=false` on `api` and scale `apps/ai-worker` independently.
4. Configure sticky `boardId` routing at the load balancer/Nginx (e.g., `hash $arg_boardId consistent;`) so collaborators on the same board preferentially share one room instance.
5. Attach a shared Redis store to `express-rate-limit` (`rate-limit-redis`) so rate limits apply globally across replicas.

---

## 6. Key File Map

| Concern                                      | Canonical Location                                                                     |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| Single-port HTTP/WS lifecycle                | `apps/api/src/server.ts`, `apps/api/src/index.ts`                                      |
| Express app, routes & middleware             | `apps/api/src/app.ts`, `apps/api/src/routes/`                                          |
| Realtime WebSocket server & room engine      | `apps/realtime/src/ws-server.ts`, `apps/realtime/src/room.ts`                          |
| Redis pub/sub coordination (3 channels)      | `apps/realtime/src/redis-coordination.ts`                                              |
| Yjs schema v2 encoding, mutations & origins  | `packages/crdt/src/object-encoding.ts`, `mutations.ts`, `origins.ts`                   |
| CRDT persistence, locking & compaction       | `apps/api/src/services/board-document.persistence.ts`                                  |
| Prisma schema & SQL migrations               | `packages/database/prisma/schema.prisma`, `migrations/`                                |
| Shared RBAC catalog & policy engine          | `packages/permissions/src/catalog.ts`, `policy.ts`                                     |
| Board object Zod schemas & WS protocol       | `packages/shared/src/board.ts`, `realtime.ts`                                          |
| AI constants, validation & proposal compiler | `packages/ai/src/constants.ts`, `processor.ts`, `proposal-compiler.ts`                 |
| BullMQ AI worker                             | `apps/ai-worker/src/worker.ts`, `worker-ports.ts`                                      |
| Canvas geometry, templates & exports         | `packages/canvas-engine/src/`                                                          |
| Frontend canvas adapter & WS client          | `apps/web/src/canvas/canvas-adapter.ts`, `apps/web/src/collaboration/yjs-ws-client.ts` |
| Production Compose & Nginx proxy             | `docker-compose.prod.yml`, `infrastructure/nginx/nginx.conf`                           |
