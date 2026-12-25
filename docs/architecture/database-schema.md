# Mirro Database Relationship Architecture

This document describes Mirro's normalized PostgreSQL relational schema managed via Prisma 7 (`packages/database/prisma/schema.prisma`).

> Scope note: Yjs CRDT snapshots/updates and board object persistence are intentionally deferred to a subsequent phase.

## Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ user_sessions : "owns"
    users ||--o{ workspace_memberships : "joins"
    users ||--o{ board_access_grants : "receives"
    users ||--o{ workspaces : "createdBy (SetNull)"
    users ||--o{ boards : "createdBy (SetNull)"
    users ||--o{ invitations : "invitedBy (SetNull)"
    users ||--o{ share_links : "createdBy (SetNull)"

    workspaces ||--o{ workspace_memberships : "has"
    workspaces ||--o{ boards : "contains"
    workspaces ||--o{ invitations : "targets"

    boards ||--o{ board_access_grants : "has"
    boards ||--o{ invitations : "targets"
    boards ||--o{ share_links : "exposes"

    workspace_memberships ||--o{ workspace_membership_roles : "assigned"
    board_access_grants ||--o{ board_access_grant_roles : "assigned"

    roles ||--o{ workspace_membership_roles : "WORKSPACE scope"
    roles ||--o{ board_access_grant_roles : "BOARD scope"
    roles ||--o{ role_permissions : "grants"
    roles ||--o{ invitations : "grants"
    roles ||--o{ share_links : "BOARD scope"
    permissions ||--o{ role_permissions : "mapped in"

    user_sessions ||--o| user_sessions : "replacedBy (SetNull)"
```

## Tables and Constraints

| Table | Purpose | Key Unique Constraints | Key Indexes | Delete / Lifecycle Policy |
| --- | --- | --- | --- | --- |
| `users` | Account identity and Argon2id `passwordHash` | `email` (lowercase normalized) | `email` unique | Hard delete cascades memberships/grants/sessions; audit FKs use `SetNull` |
| `user_sessions` | Server-side session and rotating refresh token tracking | `tokenHash`, `replacedBySessionId` | `(userId, revokedAt)`, `(familyId)`, `(expiresAt)` | `revokedAt` + `expiresAt`; `Cascade` on user delete |
| `workspaces` | Collaboration tenant container | `slug` | `(deletedAt)` | Soft delete via `deletedAt` for recovery |
| `workspace_memberships` | User membership within a workspace | `(workspaceId, userId)` | `(userId)` | Hard delete (`Cascade` from workspace/user) |
| `boards` | Board metadata and `accessMode` (`INHERIT` \| `RESTRICTED`) | PK `id` | `(workspaceId, deletedAt)`, `(workspaceId, accessMode)` | Soft delete via `deletedAt`; `Cascade` from workspace |
| `board_access_grants` | Explicit user access to a board (works with or without workspace membership) | `(boardId, userId)` | `(userId)` | Hard delete (`Cascade` from board/user) |
| `roles` | Fixed predefined system roles (`isSystem = true`) | `(scope, code)`, `(id, scope)` | unique indexes | Seed-owned; `Restrict` prevents deleting assigned roles |
| `permissions` | Fixed atomic capability definitions | `code` | `(scope)` | Seed-owned |
| `role_permissions` | Normalized Role → Permission mapping | `(roleId, permissionId)` | `(permissionId)` | `Cascade` from role/permission |
| `workspace_membership_roles` | Multi-role assignment on workspace membership | `(workspaceMembershipId, roleId)` | `(roleId)` | `Cascade` from membership; composite FK `(roleId, roleScope)` → `roles(id, scope)` |
| `board_access_grant_roles` | Multi-role assignment on board access grant | `(boardAccessGrantId, roleId)` | `(roleId)` | `Cascade` from grant; composite FK `(roleId, roleScope)` → `roles(id, scope)` |
| `invitations` | Pending/historical workspace or board invitations | `tokenHash` | `(workspaceId, email, status)`, `(boardId, email, status)`, `(expiresAt)` | `status` enum + `acceptedAt`/`revokedAt`/`expiresAt`; `Cascade` from target |
| `share_links` | Tokenized board-sharing links (for `INHERIT` fallback policy) | `tokenHash` | `(boardId, revokedAt)`, `(expiresAt)` | `revokedAt` + `expiresAt`; `Cascade` from board |

## Database-Level Integrity Rules

In addition to Prisma foreign keys and unique constraints, the initial SQL migration enforces PostgreSQL `CHECK` constraints:

1. `workspace_membership_roles`: `"roleScope" = 'WORKSPACE'`
2. `board_access_grant_roles`: `"roleScope" = 'BOARD'`
3. `share_links`: `"roleScope" = 'BOARD'`, `"maxUses" IS NULL OR "maxUses" >= 1`, `"useCount" >= 0`
4. `invitations`: target-scope XOR rule:
   - `targetType = 'WORKSPACE'` → `workspaceId IS NOT NULL`, `boardId IS NULL`, `roleScope = 'WORKSPACE'`
   - `targetType = 'BOARD'` → `boardId IS NOT NULL`, `workspaceId IS NULL`, `roleScope = 'BOARD'`

Combined with the composite unique key `roles(id, scope)`, it is impossible—even with raw SQL—to attach a `BOARD`-scoped role to a workspace membership or a `WORKSPACE`-scoped role to a board access grant or share link.

## Soft Deletion Justification

- **`workspaces` and `boards`** include `deletedAt` so accidental deletions can be recovered and referencing contexts remain unambiguous prior to retention purge.
- **`workspace_memberships`, `board_access_grants`, and join tables** use hard deletion so revoking access immediately and cleanly removes authorization state with zero stale flags.
- **`user_sessions` and `share_links`** use `revokedAt` / `expiresAt` for lifecycle enforcement, rotation tracking, and replay/reuse detection.
- **`users`** do not use soft deletion so email uniqueness stays clean; nullable audit columns (`createdById`, `invitedById`, `grantedById`, `assignedById`) use `ON DELETE SET NULL`.

## Seeding Workflow

System roles (5 `WORKSPACE` + 3 `BOARD`) and atomic permissions (7 workspace + 19 board) are defined once in `@mirro/permissions` (`src/catalog.ts`). `packages/database/prisma/seed.ts` imports those definitions and synchronizes `permissions`, `roles`, and `role_permissions` inside a single transaction. Running `npm run db:seed` multiple times is completely idempotent.
