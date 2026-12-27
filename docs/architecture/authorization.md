# Mirro Authorization Evaluation Architecture

Authorization is implemented as a pure, framework-free policy engine in `@mirro/permissions` and enforced server-side in `apps/api` (`AuthorizationService`) using live PostgreSQL records.

> Client-side permission checks are strictly UX conveniences, never security boundaries.

## Predefined Roles and Permissions

System roles are fixed seed data (`isSystem = true`). Application APIs expose only read-only catalog endpoints (`GET /api/roles`, `GET /api/permissions`).

### Role × Permission Matrix

| Permission | Scope | WS:OWNER | WS:ADMIN | WS:EDITOR | WS:COMMENTER | WS:VIEWER | BD:EDITOR | BD:COMMENTER | BD:VIEWER |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `workspace.read` | WORKSPACE | Yes | Yes | Yes | Yes | Yes | — | — | — |
| `workspace.update` | WORKSPACE | Yes | Yes | — | — | — | — | — | — |
| `workspace.delete` | WORKSPACE | Yes | — | — | — | — | — | — | — |
| `workspace.manage_members` | WORKSPACE | Yes | Yes | — | — | — | — | — | — |
| `workspace.invite_members` | WORKSPACE | Yes | Yes | — | — | — | — | — | — |
| `workspace.manage_boards` | WORKSPACE | Yes | Yes | — | — | — | — | — | — |
| `workspace.manage_sharing` | WORKSPACE | Yes | Yes | — | — | — | — | — | — |
| `board.read` | BOARD | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| `board.update` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |
| `board.delete` | BOARD | Yes | Yes | — | — | — | — | — | — |
| `board.duplicate` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |
| `board.share` | BOARD | Yes | Yes | — | — | — | — | — | — |
| `board.export` | BOARD | Yes | Yes | Yes | Yes | — | Yes | Yes | — |
| `object.create` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |
| `object.update` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |
| `object.delete` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |
| `object.reorder` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |
| `comment.create` | BOARD | Yes | Yes | Yes | Yes | — | Yes | Yes | — |
| `comment.update` | BOARD | Yes | Yes | Yes | Yes | — | Yes | Yes | — |
| `comment.delete` | BOARD | Yes | Yes | Yes | Yes | — | Yes | Yes | — |
| `comment.resolve` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |
| `member.invite` | BOARD | Yes | Yes | — | — | — | — | — | — |
| `member.remove` | BOARD | Yes | Yes | — | — | — | — | — | — |
| `member.assign_role` | BOARD | Yes | Yes | — | — | — | — | — | — |
| `ai.generate` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |
| `ai.apply` | BOARD | Yes | Yes | Yes | — | — | Yes | — | — |

## Permission Union Semantics

Multiple roles assigned to a single `WorkspaceMembership` or `BoardAccessGrant` combine via set **union**:

- Example: a membership with `EDITOR` and `COMMENTER` receives every permission granted by either role.
- Example: a workspace `VIEWER` who also holds a `BOARD:COMMENTER` grant on an `INHERIT` board receives `board.read` + `board.export` + comment capabilities without gaining object edit permissions.

## Board Access Evaluation Flow

```mermaid
flowchart TD
    Start["Request (userId, board, requiredPermission)"] --> Auth{"Authenticated?"}
    Auth -- No --> DenyAuth["DENY (UNAUTHENTICATED)"]
    Auth -- Yes --> Deleted{"board.deletedAt != null?"}
    Deleted -- Yes --> DenyDel["DENY (BOARD_DELETED)"]
    Deleted -- No --> Mode{"board.accessMode"}

    Mode -- INHERIT --> WS["Union workspace membership role permissions"]
    WS --> BG1["Union explicit board grant role permissions"]
    BG1 --> SL{"No ws membership & no grant & valid shareLink?"}
    SL -- Yes --> AddSL["Union shareLink board role permissions"]
    SL -- No --> HasSource
    AddSL --> HasSource{"Any source matched?"}
    HasSource -- No --> DenyNoAccess["DENY (NO_BOARD_ACCESS)"]
    HasSource -- Yes --> CheckPerm

    Mode -- RESTRICTED --> Admin{"ws membership has OWNER or ADMIN?"}
    Admin -- Yes --> AddAdmin["Union admin workspace role permissions"]
    Admin -- No --> BG2
    AddAdmin --> BG2["Union explicit board grant role permissions"]
    BG2 --> HasRestricted{"Any source matched?"}
    HasRestricted -- No --> DenyRes["DENY (RESTRICTED_BOARD_NO_GRANT)"]
    HasRestricted -- Yes --> CheckPerm

    CheckPerm{"effectivePermissions contains requiredPermission?"}
    CheckPerm -- Yes --> Allow["ALLOW"]
    CheckPerm -- No --> DenyPerm["DENY (MISSING_PERMISSION)"]
```

### Summary of Access Modes

- **`INHERIT`**:
  - Workspace members inherit permissions from their assigned workspace roles.
  - Explicit `BoardAccessGrant` roles union with inherited permissions (or grant access to external non-members).
  - Valid `ShareLink` tokens apply only as a fallback when no workspace membership or explicit board grant exists.
- **`RESTRICTED`**:
  - Workspace `OWNER` and `ADMIN` retain administrative access per their predefined permissions.
  - Other workspace members (`EDITOR`, `COMMENTER`, `VIEWER`) **must** have an explicit `BoardAccessGrant`.
  - External users (without workspace membership) can access the board solely through an explicit `BoardAccessGrant`.
  - Share links never bypass `RESTRICTED` mode.

## Privilege Escalation Prevention

- `OWNER` cannot be assigned or revoked via standard membership/role endpoints (`CANNOT_ASSIGN_OWNER`, `CANNOT_REVOKE_OWNER`).
- Non-owners cannot modify or remove an `OWNER` membership (`CANNOT_MODIFY_OWNER`).
- Only `OWNER` can assign/revoke `ADMIN` or remove an existing `ADMIN` (`INSUFFICIENT_ROLE_HIERARCHY`).
- Ownership transfer is isolated to `POST /api/workspaces/:workspaceId/transfer-ownership`, executable only by the current `OWNER`, targeting a different existing workspace member, and atomically demoting the prior owner to `ADMIN`.
- Board grants accept only `BOARD`-scoped roles (`EDITOR`, `COMMENTER`, `VIEWER`), enforced by Zod validation, `@mirro/permissions`, and PostgreSQL composite FKs + `CHECK` constraints.

## Revocation & Realtime Readiness

1. **No stale JWT claims**: Access tokens contain only `sub`, `sid`, `jti`, `iss`, `aud`, `iat`, and `exp`—never roles or permissions.
2. **Immediate API revocation**: Every protected API request validates the live `UserSession` (`revokedAt IS NULL AND expiresAt > now`) and loads current memberships/grants/roles from PostgreSQL, cross-checked against database `role_permissions`.
3. **WebSocket revocation contract**: `AccessRevocationEvent` (`@mirro/shared`) and `AccessRevocationNotifier` (`apps/api`) emit events for:
   - `workspace_membership_removed`
   - `board_grant_removed`
   - `role_assignment_changed`
   - `board_access_mode_changed`
   - `session_revoked`
   In the realtime collaboration phase, a Redis pub/sub implementation will broadcast these events to `apps/realtime` to disconnect affected WebSocket sessions and revoke active board subscriptions immediately.
