import type {
  BoardAccessMode,
  BoardPermission,
  BoardRole,
  PermissionCode,
  WorkspacePermission,
  WorkspaceRole,
} from "@mirro/shared";
import {
  BOARD_ROLE_PERMISSIONS,
  RESTRICTED_BOARD_ADMIN_ROLES,
  WORKSPACE_ROLE_PERMISSIONS,
} from "./catalog.js";

export type AuthorizationReason =
  | "ALLOWED"
  | "UNAUTHENTICATED"
  | "NO_WORKSPACE_MEMBERSHIP"
  | "NO_BOARD_ACCESS"
  | "RESTRICTED_BOARD_NO_GRANT"
  | "BOARD_DELETED"
  | "MISSING_PERMISSION"
  | "CANNOT_ASSIGN_OWNER"
  | "CANNOT_REVOKE_OWNER"
  | "CANNOT_MODIFY_OWNER"
  | "INSUFFICIENT_ROLE_HIERARCHY"
  | "INVALID_ROLE_SCOPE"
  | "INVALID_TRANSFER_TARGET";

export type PermissionSource =
  | "workspace_membership"
  | "workspace_admin_override"
  | "board_grant"
  | "share_link";

export interface AuthorizationDecision {
  readonly allowed: boolean;
  readonly reason: AuthorizationReason;
  readonly effectivePermissions: ReadonlySet<PermissionCode>;
  readonly matchedSources: readonly PermissionSource[];
}

export interface PolicyGuardDecision {
  readonly allowed: boolean;
  readonly reason: AuthorizationReason;
}

export interface WorkspaceMembershipContext {
  readonly roleCodes: readonly WorkspaceRole[];
}

export interface BoardGrantContext {
  readonly roleCodes: readonly BoardRole[];
}

export interface ShareLinkContext {
  readonly roleCode: BoardRole;
  readonly isValid: boolean;
}

export interface BoardResourceContext {
  readonly id: string;
  readonly workspaceId: string;
  readonly accessMode: BoardAccessMode;
  readonly isDeleted?: boolean;
}

export interface ResourceContext {
  readonly ownerId?: string;
}

export interface WorkspaceAccessInput {
  readonly userId: string | null;
  readonly workspaceMembership: WorkspaceMembershipContext | null;
  readonly requiredPermission: WorkspacePermission;
}

export interface BoardAccessInput {
  readonly userId: string | null;
  readonly board: BoardResourceContext;
  readonly workspaceMembership: WorkspaceMembershipContext | null;
  readonly boardGrant: BoardGrantContext | null;
  readonly shareLink?: ShareLinkContext | null;
  readonly requiredPermission: BoardPermission;
  readonly resourceContext?: ResourceContext;
}

const RESTRICTED_ADMIN_ROLE_SET: ReadonlySet<WorkspaceRole> = new Set(RESTRICTED_BOARD_ADMIN_ROLES);

export function unionPermissionSets(
  ...sets: ReadonlyArray<Iterable<PermissionCode>>
): Set<PermissionCode> {
  const result = new Set<PermissionCode>();
  for (const iterable of sets) {
    for (const permission of iterable) {
      result.add(permission);
    }
  }
  return result;
}

export function getPermissionsForWorkspaceRoles(
  roles: readonly WorkspaceRole[],
): Set<PermissionCode> {
  const result = new Set<PermissionCode>();
  for (const role of roles) {
    const permissions = WORKSPACE_ROLE_PERMISSIONS[role];
    if (!permissions) {
      continue;
    }
    for (const permission of permissions) {
      result.add(permission);
    }
  }
  return result;
}

export function getPermissionsForBoardRoles(roles: readonly BoardRole[]): Set<BoardPermission> {
  const result = new Set<BoardPermission>();
  for (const role of roles) {
    const permissions = BOARD_ROLE_PERMISSIONS[role];
    if (!permissions) {
      continue;
    }
    for (const permission of permissions) {
      result.add(permission);
    }
  }
  return result;
}

export function computeEffectiveWorkspacePermissions(
  workspaceMembership: WorkspaceMembershipContext | null,
): Set<PermissionCode> {
  if (!workspaceMembership || workspaceMembership.roleCodes.length === 0) {
    return new Set();
  }
  return getPermissionsForWorkspaceRoles(workspaceMembership.roleCodes);
}

export function computeEffectiveBoardPermissions(
  board: BoardResourceContext,
  workspaceMembership: WorkspaceMembershipContext | null,
  boardGrant: BoardGrantContext | null,
  shareLink?: ShareLinkContext | null,
): { effectivePermissions: Set<PermissionCode>; matchedSources: PermissionSource[] } {
  const effectivePermissions = new Set<PermissionCode>();
  const matchedSources: PermissionSource[] = [];

  if (board.isDeleted) {
    return { effectivePermissions, matchedSources };
  }

  if (board.accessMode === "INHERIT") {
    if (workspaceMembership && workspaceMembership.roleCodes.length > 0) {
      const wsPerms = getPermissionsForWorkspaceRoles(workspaceMembership.roleCodes);
      for (const p of wsPerms) {
        effectivePermissions.add(p);
      }
      matchedSources.push("workspace_membership");
    }

    if (boardGrant && boardGrant.roleCodes.length > 0) {
      const grantPerms = getPermissionsForBoardRoles(boardGrant.roleCodes);
      for (const p of grantPerms) {
        effectivePermissions.add(p);
      }
      matchedSources.push("board_grant");
    }

    // Share links only act as an explicit fallback policy for users with no
    // workspace membership and no explicit board grant on INHERIT boards.
    if (matchedSources.length === 0 && shareLink?.isValid) {
      const linkPerms = getPermissionsForBoardRoles([shareLink.roleCode]);
      for (const p of linkPerms) {
        effectivePermissions.add(p);
      }
      matchedSources.push("share_link");
    }
  } else {
    // RESTRICTED mode: only workspace OWNER/ADMIN retain administrative access;
    // all other workspace members and external users require an explicit BoardAccessGrant.
    if (workspaceMembership && workspaceMembership.roleCodes.length > 0) {
      const adminRoles = workspaceMembership.roleCodes.filter((role) =>
        RESTRICTED_ADMIN_ROLE_SET.has(role),
      );
      if (adminRoles.length > 0) {
        const adminPerms = getPermissionsForWorkspaceRoles(adminRoles);
        for (const p of adminPerms) {
          effectivePermissions.add(p);
        }
        matchedSources.push("workspace_admin_override");
      }
    }

    if (boardGrant && boardGrant.roleCodes.length > 0) {
      const grantPerms = getPermissionsForBoardRoles(boardGrant.roleCodes);
      for (const p of grantPerms) {
        effectivePermissions.add(p);
      }
      matchedSources.push("board_grant");
    }
  }

  return { effectivePermissions, matchedSources };
}

export function evaluateWorkspaceAccess(input: WorkspaceAccessInput): AuthorizationDecision {
  if (!input.userId) {
    return {
      allowed: false,
      reason: "UNAUTHENTICATED",
      effectivePermissions: new Set(),
      matchedSources: [],
    };
  }

  if (!input.workspaceMembership || input.workspaceMembership.roleCodes.length === 0) {
    return {
      allowed: false,
      reason: "NO_WORKSPACE_MEMBERSHIP",
      effectivePermissions: new Set(),
      matchedSources: [],
    };
  }

  const effectivePermissions = computeEffectiveWorkspacePermissions(input.workspaceMembership);
  const allowed = effectivePermissions.has(input.requiredPermission);

  return {
    allowed,
    reason: allowed ? "ALLOWED" : "MISSING_PERMISSION",
    effectivePermissions,
    matchedSources: ["workspace_membership"],
  };
}

export function canAccessWorkspace(input: WorkspaceAccessInput): boolean {
  return evaluateWorkspaceAccess(input).allowed;
}

export function evaluateBoardAccess(input: BoardAccessInput): AuthorizationDecision {
  if (input.board.isDeleted) {
    return {
      allowed: false,
      reason: "BOARD_DELETED",
      effectivePermissions: new Set(),
      matchedSources: [],
    };
  }

  // Anonymous access is strictly permitted ONLY through a valid share link on an INHERIT board.
  if (!input.userId) {
    if (input.board.accessMode === "RESTRICTED") {
      return {
        allowed: false,
        reason: "RESTRICTED_BOARD_NO_GRANT",
        effectivePermissions: new Set(),
        matchedSources: [],
      };
    }

    if (input.shareLink?.isValid) {
      const effectivePermissions = new Set<PermissionCode>(
        getPermissionsForBoardRoles([input.shareLink.roleCode]),
      );
      const allowed = effectivePermissions.has(input.requiredPermission);
      return {
        allowed,
        reason: allowed ? "ALLOWED" : "MISSING_PERMISSION",
        effectivePermissions,
        matchedSources: ["share_link"],
      };
    }

    return {
      allowed: false,
      reason: "UNAUTHENTICATED",
      effectivePermissions: new Set(),
      matchedSources: [],
    };
  }

  const { effectivePermissions, matchedSources } = computeEffectiveBoardPermissions(
    input.board,
    input.workspaceMembership,
    input.boardGrant,
    input.shareLink,
  );

  if (matchedSources.length === 0) {
    return {
      allowed: false,
      reason:
        input.board.accessMode === "RESTRICTED"
          ? "RESTRICTED_BOARD_NO_GRANT"
          : "NO_BOARD_ACCESS",
      effectivePermissions,
      matchedSources,
    };
  }

  const allowed = effectivePermissions.has(input.requiredPermission);
  return {
    allowed,
    reason: allowed ? "ALLOWED" : "MISSING_PERMISSION",
    effectivePermissions,
    matchedSources,
  };
}

export function canAccessBoard(input: BoardAccessInput): boolean {
  return evaluateBoardAccess(input).allowed;
}

// Convenience semantic helpers built on top of evaluateBoardAccess
type SemanticBoardInput = Omit<BoardAccessInput, "requiredPermission">;

export const canReadBoard = (input: SemanticBoardInput): boolean =>
  canAccessBoard({ ...input, requiredPermission: "board.read" });

export const canModifyBoard = (input: SemanticBoardInput): boolean =>
  canAccessBoard({ ...input, requiredPermission: "board.update" });

export const canDeleteBoard = (input: SemanticBoardInput): boolean =>
  canAccessBoard({ ...input, requiredPermission: "board.delete" });

export const canCreateObjects = (input: SemanticBoardInput): boolean =>
  canAccessBoard({ ...input, requiredPermission: "object.create" });

export const canCommentOnBoard = (input: SemanticBoardInput): boolean =>
  canAccessBoard({ ...input, requiredPermission: "comment.create" });

export const canManageBoardSharing = (input: SemanticBoardInput): boolean =>
  canAccessBoard({ ...input, requiredPermission: "board.share" });

export const canManageBoardMembers = (input: SemanticBoardInput): boolean =>
  canAccessBoard({ ...input, requiredPermission: "member.invite" }) ||
  canAccessBoard({ ...input, requiredPermission: "member.remove" }) ||
  canAccessBoard({ ...input, requiredPermission: "member.assign_role" });

export const canApplyAiChanges = (input: SemanticBoardInput): boolean =>
  canAccessBoard({ ...input, requiredPermission: "ai.apply" });

/**
 * Privilege escalation guard for assigning/updating workspace membership roles.
 *
 * Rules:
 * - Actor must hold `workspace.manage_members`.
 * - OWNER cannot be assigned or revoked via standard role assignment.
 * - Non-owners cannot modify an existing OWNER's roles.
 * - Only OWNER can assign or revoke ADMIN (prevents peer-admin escalation).
 */
export function evaluateWorkspaceRoleAssignment(input: {
  actorRoles: readonly WorkspaceRole[];
  targetCurrentRoles: readonly WorkspaceRole[];
  nextRoles: readonly WorkspaceRole[];
}): PolicyGuardDecision {
  const actorPerms = getPermissionsForWorkspaceRoles(input.actorRoles);
  if (!actorPerms.has("workspace.manage_members")) {
    return { allowed: false, reason: "MISSING_PERMISSION" };
  }

  const actorIsOwner = input.actorRoles.includes("OWNER");
  const targetIsOwner = input.targetCurrentRoles.includes("OWNER");
  const nextHasOwner = input.nextRoles.includes("OWNER");

  if (!targetIsOwner && nextHasOwner) {
    return { allowed: false, reason: "CANNOT_ASSIGN_OWNER" };
  }

  if (targetIsOwner && !nextHasOwner) {
    return { allowed: false, reason: "CANNOT_REVOKE_OWNER" };
  }

  if (targetIsOwner) {
    return { allowed: false, reason: "CANNOT_MODIFY_OWNER" };
  }

  const targetIsAdmin = input.targetCurrentRoles.includes("ADMIN");
  const nextHasAdmin = input.nextRoles.includes("ADMIN");

  if (!actorIsOwner && (targetIsAdmin || nextHasAdmin)) {
    return { allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" };
  }

  return { allowed: true, reason: "ALLOWED" };
}

/**
 * Privilege escalation guard for removing a workspace member.
 */
export function evaluateWorkspaceMemberRemoval(input: {
  actorRoles: readonly WorkspaceRole[];
  targetCurrentRoles: readonly WorkspaceRole[];
}): PolicyGuardDecision {
  const actorPerms = getPermissionsForWorkspaceRoles(input.actorRoles);
  if (!actorPerms.has("workspace.manage_members")) {
    return { allowed: false, reason: "MISSING_PERMISSION" };
  }

  if (input.targetCurrentRoles.includes("OWNER")) {
    return { allowed: false, reason: "CANNOT_MODIFY_OWNER" };
  }

  const actorIsOwner = input.actorRoles.includes("OWNER");
  if (!actorIsOwner && input.targetCurrentRoles.includes("ADMIN")) {
    return { allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" };
  }

  return { allowed: true, reason: "ALLOWED" };
}

/**
 * Privilege escalation guard for workspace invitations.
 * Reuses the exact same hierarchy as workspace role assignment:
 * - Actor must hold `workspace.invite_members`.
 * - OWNER cannot be invited directly.
 * - Only OWNER can invite someone as ADMIN.
 */
export function evaluateInvitationRoleAssignment(input: {
  actorRoles: readonly WorkspaceRole[];
  targetRole: WorkspaceRole;
}): PolicyGuardDecision {
  const actorPerms = getPermissionsForWorkspaceRoles(input.actorRoles);
  if (!actorPerms.has("workspace.invite_members")) {
    return { allowed: false, reason: "MISSING_PERMISSION" };
  }

  if (input.targetRole === "OWNER") {
    return { allowed: false, reason: "CANNOT_ASSIGN_OWNER" };
  }

  if (input.targetRole === "ADMIN" && !input.actorRoles.includes("OWNER")) {
    return { allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" };
  }

  return { allowed: true, reason: "ALLOWED" };
}

/**
 * Controlled ownership transfer guard. Only the current OWNER may transfer
 * ownership, and only to a different existing workspace member.
 */
export function evaluateOwnershipTransfer(input: {
  actorUserId: string;
  actorRoles: readonly WorkspaceRole[];
  targetUserId: string;
  targetIsWorkspaceMember: boolean;
}): PolicyGuardDecision {
  if (!input.actorRoles.includes("OWNER")) {
    return { allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" };
  }

  if (!input.targetIsWorkspaceMember || input.actorUserId === input.targetUserId) {
    return { allowed: false, reason: "INVALID_TRANSFER_TARGET" };
  }

  return { allowed: true, reason: "ALLOWED" };
}

const VALID_BOARD_ROLES: ReadonlySet<string> = new Set(Object.keys(BOARD_ROLE_PERMISSIONS));

/**
 * Guard validating that requested roles for a board grant belong strictly to
 * BOARD scope (preventing OWNER/ADMIN or arbitrary strings).
 */
export function areValidBoardRoleCodes(roleCodes: readonly string[]): roleCodes is BoardRole[] {
  return roleCodes.length > 0 && roleCodes.every((code) => VALID_BOARD_ROLES.has(code));
}

const VALID_WORKSPACE_ROLES: ReadonlySet<string> = new Set(Object.keys(WORKSPACE_ROLE_PERMISSIONS));

export function areValidWorkspaceRoleCodes(
  roleCodes: readonly string[],
): roleCodes is WorkspaceRole[] {
  return roleCodes.length > 0 && roleCodes.every((code) => VALID_WORKSPACE_ROLES.has(code));
}
