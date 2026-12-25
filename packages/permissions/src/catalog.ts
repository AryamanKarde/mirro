import type {
  BoardPermission,
  BoardRole,
  PermissionCode,
  RoleScope,
  WorkspaceRole,
} from "@mirro/shared";
import { BOARD_PERMISSIONS, WORKSPACE_PERMISSIONS } from "@mirro/shared";

export interface PermissionDefinition {
  readonly code: PermissionCode;
  readonly scope: RoleScope;
  readonly description: string;
}

export interface RoleDefinition {
  readonly scope: RoleScope;
  readonly code: WorkspaceRole | BoardRole;
  readonly name: string;
  readonly description: string;
  readonly isSystem: true;
}

export interface RolePermissionDefinition {
  readonly scope: RoleScope;
  readonly roleCode: WorkspaceRole | BoardRole;
  readonly permissionCode: PermissionCode;
}

export const PERMISSION_DEFINITIONS: readonly PermissionDefinition[] = [
  // Workspace permissions
  {
    code: "workspace.read",
    scope: "WORKSPACE",
    description: "View workspace metadata and member directory",
  },
  {
    code: "workspace.update",
    scope: "WORKSPACE",
    description: "Update workspace metadata such as name",
  },
  {
    code: "workspace.delete",
    scope: "WORKSPACE",
    description: "Delete (soft-delete) the workspace",
  },
  {
    code: "workspace.manage_members",
    scope: "WORKSPACE",
    description: "Add, remove, and update workspace member roles (subject to hierarchy)",
  },
  {
    code: "workspace.invite_members",
    scope: "WORKSPACE",
    description: "Send invitations to join the workspace",
  },
  {
    code: "workspace.manage_boards",
    scope: "WORKSPACE",
    description: "Create and administer boards within the workspace",
  },
  {
    code: "workspace.manage_sharing",
    scope: "WORKSPACE",
    description: "Manage workspace-level sharing policies and board access modes",
  },

  // Board permissions
  { code: "board.read", scope: "BOARD", description: "View board metadata and contents" },
  { code: "board.update", scope: "BOARD", description: "Update board metadata" },
  { code: "board.delete", scope: "BOARD", description: "Delete (soft-delete) the board" },
  { code: "board.duplicate", scope: "BOARD", description: "Duplicate the board" },
  {
    code: "board.share",
    scope: "BOARD",
    description: "Manage board access mode and share links",
  },
  { code: "board.export", scope: "BOARD", description: "Export the board (PNG/SVG/PDF/JSON)" },
  { code: "object.create", scope: "BOARD", description: "Create objects on the board" },
  { code: "object.update", scope: "BOARD", description: "Modify objects on the board" },
  { code: "object.delete", scope: "BOARD", description: "Delete objects from the board" },
  { code: "object.reorder", scope: "BOARD", description: "Reorder object z-index layers" },
  { code: "comment.create", scope: "BOARD", description: "Create comments on the board" },
  { code: "comment.update", scope: "BOARD", description: "Edit comments on the board" },
  { code: "comment.delete", scope: "BOARD", description: "Delete comments on the board" },
  { code: "comment.resolve", scope: "BOARD", description: "Resolve or reopen comment threads" },
  { code: "member.invite", scope: "BOARD", description: "Grant or invite users to a board" },
  { code: "member.remove", scope: "BOARD", description: "Revoke explicit board access grants" },
  {
    code: "member.assign_role",
    scope: "BOARD",
    description: "Assign or update roles on explicit board access grants",
  },
  { code: "ai.generate", scope: "BOARD", description: "Trigger AI generation jobs for a board" },
  {
    code: "ai.apply",
    scope: "BOARD",
    description: "Apply AI-generated mutations to a board",
  },
] as const;

export const ROLE_DEFINITIONS: readonly RoleDefinition[] = [
  // Workspace-scoped predefined system roles
  {
    scope: "WORKSPACE",
    code: "OWNER",
    name: "Workspace Owner",
    description: "Full administrative and ownership control over the workspace and its boards",
    isSystem: true,
  },
  {
    scope: "WORKSPACE",
    code: "ADMIN",
    name: "Workspace Admin",
    description: "Manages workspace members, boards, and sharing without ownership transfer/delete",
    isSystem: true,
  },
  {
    scope: "WORKSPACE",
    code: "EDITOR",
    name: "Workspace Editor",
    description: "Views workspace and inherits editor access on INHERIT boards",
    isSystem: true,
  },
  {
    scope: "WORKSPACE",
    code: "COMMENTER",
    name: "Workspace Commenter",
    description: "Views workspace and inherits commenter access on INHERIT boards",
    isSystem: true,
  },
  {
    scope: "WORKSPACE",
    code: "VIEWER",
    name: "Workspace Viewer",
    description: "Views workspace and inherits read-only access on INHERIT boards",
    isSystem: true,
  },

  // Board-scoped predefined system roles
  {
    scope: "BOARD",
    code: "EDITOR",
    name: "Board Editor",
    description: "Edit board metadata, objects, comments, exports, and AI operations",
    isSystem: true,
  },
  {
    scope: "BOARD",
    code: "COMMENTER",
    name: "Board Commenter",
    description: "View, export, and comment on the board without editing canvas objects",
    isSystem: true,
  },
  {
    scope: "BOARD",
    code: "VIEWER",
    name: "Board Viewer",
    description: "Read-only access to the board",
    isSystem: true,
  },
] as const;

const BOARD_VIEWER_PERMS: readonly BoardPermission[] = ["board.read"];

const BOARD_COMMENTER_PERMS: readonly BoardPermission[] = [
  "board.read",
  "board.export",
  "comment.create",
  "comment.update",
  "comment.delete",
];

const BOARD_EDITOR_PERMS: readonly BoardPermission[] = [
  "board.read",
  "board.update",
  "board.duplicate",
  "board.export",
  "object.create",
  "object.update",
  "object.delete",
  "object.reorder",
  "comment.create",
  "comment.update",
  "comment.delete",
  "comment.resolve",
  "ai.generate",
  "ai.apply",
];

export const BOARD_ROLE_PERMISSIONS: Readonly<Record<BoardRole, readonly BoardPermission[]>> = {
  EDITOR: BOARD_EDITOR_PERMS,
  COMMENTER: BOARD_COMMENTER_PERMS,
  VIEWER: BOARD_VIEWER_PERMS,
};

export const WORKSPACE_ROLE_PERMISSIONS: Readonly<
  Record<WorkspaceRole, readonly PermissionCode[]>
> = {
  OWNER: [...WORKSPACE_PERMISSIONS, ...BOARD_PERMISSIONS],
  ADMIN: [
    ...WORKSPACE_PERMISSIONS.filter((permission) => permission !== "workspace.delete"),
    ...BOARD_PERMISSIONS,
  ],
  EDITOR: ["workspace.read", ...BOARD_EDITOR_PERMS],
  COMMENTER: ["workspace.read", ...BOARD_COMMENTER_PERMS],
  VIEWER: ["workspace.read", ...BOARD_VIEWER_PERMS],
};

/**
 * Administrative workspace roles that retain access on RESTRICTED boards.
 */
export const RESTRICTED_BOARD_ADMIN_ROLES: readonly WorkspaceRole[] = ["OWNER", "ADMIN"];

export const ROLE_PERMISSION_DEFINITIONS: readonly RolePermissionDefinition[] = [
  ...(Object.entries(WORKSPACE_ROLE_PERMISSIONS) as [WorkspaceRole, readonly PermissionCode[]][]).flatMap(
    ([roleCode, permissions]) =>
      permissions.map((permissionCode) => ({
        scope: "WORKSPACE" as const,
        roleCode,
        permissionCode,
      })),
  ),
  ...(Object.entries(BOARD_ROLE_PERMISSIONS) as [BoardRole, readonly BoardPermission[]][]).flatMap(
    ([roleCode, permissions]) =>
      permissions.map((permissionCode) => ({
        scope: "BOARD" as const,
        roleCode,
        permissionCode,
      })),
  ),
];
