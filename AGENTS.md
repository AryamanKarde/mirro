# AGENTS.md — Mirro

## 1. Project Overview

**Mirro** is a real-time collaborative infinite whiteboard application designed for brainstorming, retrospectives, system design, user journey mapping, and team collaboration.

The platform supports multiple users working simultaneously on shared boards, with real-time synchronization, persistent storage, role-based access control, and AI-powered assistance.

### Core Product Capabilities

- Infinite canvas with pan and zoom.
- Sticky notes, shapes, text, connectors, and frames.
- Real-time multi-user collaboration.
- Live cursors and user presence.
- Comments, mentions, and notifications.
- Version history and restoration.
- AI-assisted clustering, diagram generation, and summarization.
- PNG, SVG, and PDF exports.

Always consider these requirements when making architectural or implementation decisions.

---

## 2. Technology Stack

Use the following technologies consistently:

| Area                | Technology                    |
| ------------------- | ----------------------------- |
| Monorepo            | npm workspaces                |
| Build orchestration | Turborepo                     |
| Language            | TypeScript                    |
| Frontend            | React + Vite                  |
| Backend API         | Node.js + Express             |
| Realtime            | Yjs + y-protocols + ws        |
| Database            | PostgreSQL                    |
| ORM                 | Prisma                        |
| Authentication      | JWT                           |
| Background jobs     | BullMQ                        |
| Queue / Pub-sub     | Redis                         |
| AI                  | OpenAI API                    |
| Infrastructure      | Docker Compose                |

**Package manager policy:** Use npm exclusively. Never introduce pnpm or Yarn. Maintain a single root `package-lock.json`.

Do not introduce alternative frameworks or major dependencies without a clear technical justification.

---

## 3. Monorepo Architecture

The repository follows a modular monorepo architecture.

### Applications

- `apps/web`: Frontend, canvas UI, user interactions, and collaboration client.
- `apps/api`: REST APIs, authentication, workspaces, boards, business authorization, and single-port HTTP/WebSocket server lifecycle (`/api`, `/health`, `/ws`).
- `apps/realtime`: Importable Yjs WebSocket collaboration module (`ws` + `y-protocols`, no standalone HTTP listener or `listen()` call), presence/awareness, and optional Redis pub/sub coordination.
- `apps/ai-worker`: Asynchronous AI processing and background jobs.

Each application must remain independently runnable and deployable.

### Shared Packages

- `packages/database`: Prisma schema, migrations, and database access.
- `packages/auth`: Authentication utilities and token validation.
- `packages/permissions`: Shared authorization policies and role definitions.
- `packages/shared`: Common types, schemas, constants, and API contracts.
- `packages/crdt`: Yjs document management and mutation operations.
- `packages/canvas-engine`: Canvas geometry, coordinate transformations, and interaction logic.
- `packages/ai`: AI contracts, prompts, and response validation.
- `packages/config`: Shared development and tooling configurations.
- `packages/ui`: Reusable frontend components.

### Dependency Rules

1. Applications may depend on shared packages.
2. Shared packages may depend on other shared packages.
3. Shared packages must never import from applications.
4. Avoid circular dependencies.
5. Keep framework-independent business logic in shared packages.
6. Do not duplicate domain logic across applications.

Use consistent package naming with the `@mirro/` scope.

---

## 4. Critical Architectural Principles

### 4.1 CRDT-first architecture

Yjs is the source of truth for collaborative board state.

All board mutations must eventually pass through a common CRDT mutation layer, regardless of their origin:

- Browser clients.
- REST API.
- AI worker.
- Future integrations.

Do not maintain separate authoritative board representations in the frontend, API, and realtime service.

The frontend may maintain derived rendering state, but it must not become an independent source of truth.

Keep `packages/crdt` independent of React, Express, and browser-specific APIs.

### 4.2 Authorization and security

Authorization must always be enforced server-side.

Support these roles:

| Role      | Permissions                              |
| --------- | ---------------------------------------- |
| Owner     | Full board and workspace control         |
| Editor    | Create, modify, and delete board objects |
| Commenter | View boards and create comments          |
| Viewer    | Read-only access                         |

Important rules:

- Reuse authorization policies across API and realtime services.
- Validate permissions before accepting document updates.
- Never trust client-provided roles or permissions.
- Validate all incoming API requests and WebSocket messages.
- Protect private boards and resources.
- Keep secrets in environment variables.
- Never expose internal credentials to frontend applications.

A permission check in the frontend is only a UI convenience, never a security boundary.

### 4.3 Persistence

PostgreSQL is the durable storage layer.

Persist application entities and Yjs document updates appropriately.

Use incremental CRDT updates and snapshots rather than rewriting the entire document after every mutation.

Design persistence to support:

- Snapshot creation.
- Update compaction.
- Version history.
- Board restoration.
- Reliable recovery after service restarts.

Keep persistence concerns separate from CRDT mutation logic.

### 4.4 Realtime architecture

The realtime service must support:

- Multiple connected users.
- Concurrent editing.
- Reconnection.
- Offline update merging.
- Presence and live cursors.
- Permission validation.
- Multiple server instances in the future.

Use Redis for cross-instance communication where necessary.

Avoid introducing distributed-system complexity before it is needed, but do not make architectural decisions that prevent horizontal scaling.

### 4.5 AI architecture

AI operations must execute asynchronously through BullMQ.

Supported operations include:

1. Clustering selected sticky notes into labelled themes.
2. Converting text descriptions into editable diagrams.
3. Summarizing boards and extracting action items.
4. Providing design critique and suggestions.

Validate AI-generated output before applying it.

AI-generated board modifications must use the same CRDT mutation pathway as normal user edits.

AI must never directly bypass board permissions or write an independent board state.

---

## 5. Coding Standards

### TypeScript

- Enable strict TypeScript mode.
- Prefer explicit types and interfaces.
- Avoid `any`.
- Use discriminated unions for domain entities where appropriate.
- Avoid unnecessary type assertions.
- Validate external data at runtime.

### Code Organization

- Keep files focused on a single responsibility.
- Separate controllers, services, repositories, and domain logic where appropriate.
- Keep business logic out of Express route handlers.
- Avoid excessively large React components.
- Extract reusable hooks and utilities.
- Avoid unnecessary abstractions and premature generalization.

### Error Handling

- Use centralized error handling.
- Return consistent API error structures.
- Handle asynchronous failures explicitly.
- Never silently swallow errors.
- Log useful diagnostic information without exposing secrets or sensitive data.

### Naming Conventions

- Components and types: `PascalCase`.
- Variables and functions: `camelCase`.
- Constants: `UPPER_SNAKE_CASE` where appropriate.
- Files: Follow the established convention within each package.
- Packages: `@mirro/package-name`.

Follow existing conventions rather than introducing inconsistent naming styles.

---

## 6. Frontend Guidelines

- Use React functional components and hooks.
- Keep components focused and reusable.
- Separate UI state from collaborative document state.
- Avoid unnecessary global state.
- Keep Yjs internals behind appropriate collaboration abstractions.
- Avoid excessive component re-renders.
- Keep canvas rendering independent from document mutation logic.
- Optimize for smooth interaction with large boards.

The canvas implementation should support future renderer optimization without requiring changes to the underlying board data model.

---

## 7. API Guidelines

- Use REST conventions consistently.
- Validate request parameters, bodies, and query strings.
- Authenticate protected endpoints.
- Enforce authorization before performing mutations.
- Use appropriate HTTP status codes.
- Keep controllers thin.
- Centralize business logic in services or domain packages.
- Document important API contracts.

The automated evaluation API is a required integration contract.

It must remain compatible with:

- `POST /api/eval/session`
- `GET /api/boards/:board_id/objects`
- `POST /api/boards/:board_id/objects`
- `PATCH /api/boards/:board_id/objects/:id`

Evaluation endpoints must only be enabled through an explicit environment flag and disabled by default in production.

These endpoints must use the same authorization and CRDT mutation pathways as the regular application.

Do not implement evaluation-only shortcuts.

---

## 8. Testing Requirements

Testing is part of implementation, not an optional final step.

Prioritize:

- Unit tests for shared packages.
- Permission and authorization tests.
- API integration tests.
- CRDT concurrency tests.
- Realtime synchronization tests.
- Browser end-to-end tests.
- Performance and load tests.

Important scenarios include:

- Concurrent edits from multiple users.
- Unauthorized modification attempts.
- Reconnection and offline merging.
- HTTP changes propagating to browser clients.
- Browser changes being reflected in API reads.
- AI-generated changes synchronizing with collaborators.

Never claim tests pass unless they have actually been executed.

---

## 9. Development Workflow

Before implementing a task:

1. Inspect the existing repository structure.
2. Understand the relevant packages and dependencies.
3. Identify existing functionality that can be reused.
4. Follow established architectural boundaries.
5. Consider security and collaboration implications.

While implementing:

1. Make focused changes.
2. Avoid unrelated refactoring.
3. Update relevant tests.
4. Keep TypeScript types accurate.
5. Update documentation when architecture or public contracts change.

After implementing:

1. Run relevant tests.
2. Run TypeScript checks.
3. Run linting.
4. Fix introduced errors.
5. Summarize changes and outstanding issues.

Never overwrite existing work without understanding its purpose.

---

## 10. Performance and Scalability

Mirro should eventually support:

- At least 10 concurrent editors.
- Boards containing 2,000 objects.
- Smooth canvas interactions.
- Efficient synchronization.
- Reliable persistence and recovery.
- Horizontal scaling of realtime services.

Avoid expensive operations in rendering and synchronization paths.

Use profiling and measurements before introducing performance optimizations.

Do not prematurely optimize without evidence.

---

## 11. Engineering Decision Policy

When choosing between implementation approaches:

1. Prefer correctness over shortcuts.
2. Prefer maintainability over unnecessary cleverness.
3. Prefer established, well-supported libraries.
4. Minimize unnecessary dependencies.
5. Preserve clear service boundaries.
6. Consider concurrent editing and authorization in every board mutation.
7. Avoid overengineering.
8. Document important architectural trade-offs.

When a requirement is ambiguous, inspect existing code and documentation first. If a significant architectural decision remains unclear, explain the alternatives before committing to one.

---

## 12. Golden Rules

These rules take priority over convenience:

1. Yjs is the authoritative collaborative board state.
2. All board mutations must follow the common CRDT mutation pathway.
3. Authorization is always enforced server-side.
4. API, browser, and AI operations must follow consistent business rules.
5. Applications must remain independently deployable.
6. Shared packages must not depend on application code.
7. PostgreSQL is responsible for durable persistence.
8. AI processing must be asynchronous.
9. npm is the only package manager.
10. Never introduce fake functionality or claim unimplemented features are complete.

**Overall objective:** Build Mirro as a maintainable, secure, scalable collaborative SaaS platform. Every implementation decision should preserve the integrity of its real-time collaboration architecture while keeping the codebase simple and understandable.
