import { describe, expect, it } from "vitest";
import {
  BOARD_ROLE_PERMISSIONS,
  PERMISSION_DEFINITIONS,
  ROLE_DEFINITIONS,
  ROLE_PERMISSION_DEFINITIONS,
  WORKSPACE_ROLE_PERMISSIONS,
  canAccessBoard,
  canAccessWorkspace,
  canApplyAiChanges,
  canCommentOnBoard,
  canCreateObjects,
  canDeleteBoard,
  canManageBoardMembers,
  canManageBoardSharing,
  canModifyBoard,
  canReadBoard,
  evaluateBoardAccess,
  evaluateInvitationRoleAssignment,
  evaluateOwnershipTransfer,
  evaluateWorkspaceMemberRemoval,
  evaluateWorkspaceRoleAssignment,
  getPermissionsForBoardRoles,
  getPermissionsForWorkspaceRoles,
} from "./index.js";

const inheritBoard = { id: "bd-1", workspaceId: "ws-1", accessMode: "INHERIT" as const };
const restrictedBoard = { id: "bd-2", workspaceId: "ws-1", accessMode: "RESTRICTED" as const };

describe("@mirro/permissions catalog", () => {
  it("defines the exact set of predefined system roles and permissions", () => {
    const wsRoles = ROLE_DEFINITIONS.filter((r) => r.scope === "WORKSPACE");
    const bdRoles = ROLE_DEFINITIONS.filter((r) => r.scope === "BOARD");
    const wsPerms = PERMISSION_DEFINITIONS.filter((p) => p.scope === "WORKSPACE");
    const bdPerms = PERMISSION_DEFINITIONS.filter((p) => p.scope === "BOARD");

    expect(wsRoles.map((r) => r.code)).toEqual(["OWNER", "ADMIN", "EDITOR", "COMMENTER", "VIEWER"]);
    expect(bdRoles.map((r) => r.code)).toEqual(["EDITOR", "COMMENTER", "VIEWER"]);
    expect(wsPerms).toHaveLength(7);
    expect(bdPerms).toHaveLength(19);
    expect(ROLE_DEFINITIONS.every((r) => r.isSystem)).toBe(true);
    expect(ROLE_PERMISSION_DEFINITIONS.length).toBeGreaterThan(0);

    // ADMIN has every permission except workspace.delete
    expect(WORKSPACE_ROLE_PERMISSIONS.ADMIN).not.toContain("workspace.delete");
    expect(WORKSPACE_ROLE_PERMISSIONS.OWNER).toContain("workspace.delete");

    // BOARD VIEWER is strictly read-only
    expect(BOARD_ROLE_PERMISSIONS.VIEWER).toEqual(["board.read"]);
    expect(BOARD_ROLE_PERMISSIONS.EDITOR).not.toContain("board.delete");
    expect(BOARD_ROLE_PERMISSIONS.EDITOR).not.toContain("board.share");
    expect(BOARD_ROLE_PERMISSIONS.EDITOR).not.toContain("member.assign_role");
  });
});

describe("@mirro/permissions union semantics", () => {
  it("combines multiple workspace roles via permission union", () => {
    const combined = getPermissionsForWorkspaceRoles(["COMMENTER", "EDITOR"]);
    expect(combined.has("object.create")).toBe(true);
    expect(combined.has("comment.create")).toBe(true);
    expect(combined.has("comment.resolve")).toBe(true);
    expect(combined.has("ai.apply")).toBe(true);
    expect(combined.has("workspace.delete")).toBe(false);
  });

  it("combines multiple board roles via permission union", () => {
    const combined = getPermissionsForBoardRoles(["VIEWER", "COMMENTER"]);
    expect(combined.has("board.read")).toBe(true);
    expect(combined.has("comment.create")).toBe(true);
    expect(combined.has("board.export")).toBe(true);
    expect(combined.has("object.create")).toBe(false);
  });
});

describe("@mirro/permissions workspace access", () => {
  it("denies non-members and unauthenticated requests", () => {
    expect(
      canAccessWorkspace({
        userId: null,
        workspaceMembership: { roleCodes: ["OWNER"] },
        requiredPermission: "workspace.read",
      }),
    ).toBe(false);

    expect(
      canAccessWorkspace({
        userId: "u-1",
        workspaceMembership: null,
        requiredPermission: "workspace.read",
      }),
    ).toBe(false);
  });

  it("enforces workspace-level permissions by role", () => {
    expect(
      canAccessWorkspace({
        userId: "u-owner",
        workspaceMembership: { roleCodes: ["OWNER"] },
        requiredPermission: "workspace.delete",
      }),
    ).toBe(true);

    expect(
      canAccessWorkspace({
        userId: "u-admin",
        workspaceMembership: { roleCodes: ["ADMIN"] },
        requiredPermission: "workspace.delete",
      }),
    ).toBe(false);

    expect(
      canAccessWorkspace({
        userId: "u-admin",
        workspaceMembership: { roleCodes: ["ADMIN"] },
        requiredPermission: "workspace.manage_members",
      }),
    ).toBe(true);

    expect(
      canAccessWorkspace({
        userId: "u-editor",
        workspaceMembership: { roleCodes: ["EDITOR"] },
        requiredPermission: "workspace.manage_boards",
      }),
    ).toBe(false);
  });
});

describe("@mirro/permissions board access evaluation", () => {
  it("inherits permissions from workspace membership on INHERIT boards", () => {
    const viewerCtx = {
      userId: "u-1",
      board: inheritBoard,
      workspaceMembership: { roleCodes: ["VIEWER" as const] },
      boardGrant: null,
    };
    expect(canReadBoard(viewerCtx)).toBe(true);
    expect(canCommentOnBoard(viewerCtx)).toBe(false);
    expect(canCreateObjects(viewerCtx)).toBe(false);
    expect(canApplyAiChanges(viewerCtx)).toBe(false);

    const editorCtx = {
      ...viewerCtx,
      workspaceMembership: { roleCodes: ["EDITOR" as const] },
    };
    expect(canModifyBoard(editorCtx)).toBe(true);
    expect(canCreateObjects(editorCtx)).toBe(true);
    expect(canApplyAiChanges(editorCtx)).toBe(true);
    expect(canDeleteBoard(editorCtx)).toBe(false);
    expect(canManageBoardSharing(editorCtx)).toBe(false);
    expect(canManageBoardMembers(editorCtx)).toBe(false);
  });

  it("unions explicit board grant with workspace membership on INHERIT boards", () => {
    const ctx = {
      userId: "u-1",
      board: inheritBoard,
      workspaceMembership: { roleCodes: ["VIEWER" as const] },
      boardGrant: { roleCodes: ["COMMENTER" as const] },
    };
    expect(canReadBoard(ctx)).toBe(true);
    expect(canCommentOnBoard(ctx)).toBe(true);
    expect(canCreateObjects(ctx)).toBe(false);
  });

  it("denies external users on INHERIT boards unless grant or valid share link exists", () => {
    const noAccess = evaluateBoardAccess({
      userId: "ext-1",
      board: inheritBoard,
      workspaceMembership: null,
      boardGrant: null,
      requiredPermission: "board.read",
    });
    expect(noAccess.allowed).toBe(false);
    expect(noAccess.reason).toBe("NO_BOARD_ACCESS");

    const viaShareLink = evaluateBoardAccess({
      userId: "ext-1",
      board: inheritBoard,
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "VIEWER", isValid: true },
      requiredPermission: "board.read",
    });
    expect(viaShareLink.allowed).toBe(true);
    expect(viaShareLink.matchedSources).toEqual(["share_link"]);

    const invalidLink = evaluateBoardAccess({
      userId: "ext-1",
      board: inheritBoard,
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "EDITOR", isValid: false },
      requiredPermission: "board.read",
    });
    expect(invalidLink.allowed).toBe(false);
  });

  it("restricts RESTRICTED boards to OWNER/ADMIN and explicit grants", () => {
    // Non-admin workspace editor denied without explicit grant
    const wsEditor = evaluateBoardAccess({
      userId: "u-editor",
      board: restrictedBoard,
      workspaceMembership: { roleCodes: ["EDITOR"] },
      boardGrant: null,
      requiredPermission: "board.read",
    });
    expect(wsEditor.allowed).toBe(false);
    expect(wsEditor.reason).toBe("RESTRICTED_BOARD_NO_GRANT");

    // Share link does NOT bypass RESTRICTED mode
    const shareBypass = evaluateBoardAccess({
      userId: "ext-1",
      board: restrictedBoard,
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "EDITOR", isValid: true },
      requiredPermission: "board.read",
    });
    expect(shareBypass.allowed).toBe(false);
    expect(shareBypass.reason).toBe("RESTRICTED_BOARD_NO_GRANT");

    // OWNER and ADMIN retain full administrative access
    for (const role of ["OWNER", "ADMIN"] as const) {
      const decision = evaluateBoardAccess({
        userId: `u-${role}`,
        board: restrictedBoard,
        workspaceMembership: { roleCodes: [role] },
        boardGrant: null,
        requiredPermission: "board.delete",
      });
      expect(decision.allowed).toBe(true);
      expect(decision.matchedSources).toEqual(["workspace_admin_override"]);
    }

    // External user with explicit grant is allowed strictly according to board roles
    const extEditor = {
      userId: "ext-1",
      board: restrictedBoard,
      workspaceMembership: null,
      boardGrant: { roleCodes: ["EDITOR" as const] },
    };
    expect(canAccessBoard({ ...extEditor, requiredPermission: "object.create" })).toBe(true);
    expect(canAccessBoard({ ...extEditor, requiredPermission: "board.share" })).toBe(false);
  });

  it("denies access to soft-deleted boards", () => {
    const decision = evaluateBoardAccess({
      userId: "u-owner",
      board: { ...inheritBoard, isDeleted: true },
      workspaceMembership: { roleCodes: ["OWNER"] },
      boardGrant: { roleCodes: ["EDITOR"] },
      requiredPermission: "board.read",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("BOARD_DELETED");
  });
});

describe("@mirro/permissions privilege escalation guards", () => {
  it("blocks assigning or revoking OWNER through regular role management", () => {
    expect(
      evaluateWorkspaceRoleAssignment({
        actorRoles: ["OWNER"],
        targetCurrentRoles: ["ADMIN"],
        nextRoles: ["OWNER"],
      }),
    ).toEqual({ allowed: false, reason: "CANNOT_ASSIGN_OWNER" });

    expect(
      evaluateWorkspaceRoleAssignment({
        actorRoles: ["ADMIN"],
        targetCurrentRoles: ["EDITOR"],
        nextRoles: ["OWNER"],
      }),
    ).toEqual({ allowed: false, reason: "CANNOT_ASSIGN_OWNER" });

    expect(
      evaluateWorkspaceRoleAssignment({
        actorRoles: ["OWNER"],
        targetCurrentRoles: ["OWNER"],
        nextRoles: ["ADMIN"],
      }),
    ).toEqual({ allowed: false, reason: "CANNOT_REVOKE_OWNER" });
  });

  it("prevents ADMIN from modifying or removing OWNER or peer ADMINs", () => {
    expect(
      evaluateWorkspaceRoleAssignment({
        actorRoles: ["ADMIN"],
        targetCurrentRoles: ["EDITOR"],
        nextRoles: ["ADMIN"],
      }),
    ).toEqual({ allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" });

    expect(
      evaluateWorkspaceRoleAssignment({
        actorRoles: ["ADMIN"],
        targetCurrentRoles: ["ADMIN"],
        nextRoles: ["VIEWER"],
      }),
    ).toEqual({ allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" });

    expect(
      evaluateWorkspaceMemberRemoval({
        actorRoles: ["ADMIN"],
        targetCurrentRoles: ["ADMIN"],
      }),
    ).toEqual({ allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" });

    expect(
      evaluateWorkspaceMemberRemoval({
        actorRoles: ["ADMIN"],
        targetCurrentRoles: ["OWNER"],
      }),
    ).toEqual({ allowed: false, reason: "CANNOT_MODIFY_OWNER" });

    // ADMIN can manage non-admin roles
    expect(
      evaluateWorkspaceRoleAssignment({
        actorRoles: ["ADMIN"],
        targetCurrentRoles: ["VIEWER"],
        nextRoles: ["EDITOR", "COMMENTER"],
      }),
    ).toEqual({ allowed: true, reason: "ALLOWED" });

    // OWNER can promote/demote ADMIN
    expect(
      evaluateWorkspaceRoleAssignment({
        actorRoles: ["OWNER"],
        targetCurrentRoles: ["EDITOR"],
        nextRoles: ["ADMIN"],
      }),
    ).toEqual({ allowed: true, reason: "ALLOWED" });
  });

  it("validates controlled ownership transfer", () => {
    expect(
      evaluateOwnershipTransfer({
        actorUserId: "u-admin",
        actorRoles: ["ADMIN"],
        targetUserId: "u-2",
        targetIsWorkspaceMember: true,
      }),
    ).toEqual({ allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" });

    expect(
      evaluateOwnershipTransfer({
        actorUserId: "u-owner",
        actorRoles: ["OWNER"],
        targetUserId: "u-owner",
        targetIsWorkspaceMember: true,
      }),
    ).toEqual({ allowed: false, reason: "INVALID_TRANSFER_TARGET" });

    expect(
      evaluateOwnershipTransfer({
        actorUserId: "u-owner",
        actorRoles: ["OWNER"],
        targetUserId: "u-ext",
        targetIsWorkspaceMember: false,
      }),
    ).toEqual({ allowed: false, reason: "INVALID_TRANSFER_TARGET" });

    expect(
      evaluateOwnershipTransfer({
        actorUserId: "u-owner",
        actorRoles: ["OWNER"],
        targetUserId: "u-admin",
        targetIsWorkspaceMember: true,
      }),
    ).toEqual({ allowed: true, reason: "ALLOWED" });
  });

  it("handles anonymous share-link evaluation strictly on INHERIT boards", () => {
    const allowedAnon = evaluateBoardAccess({
      userId: null,
      board: inheritBoard,
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "VIEWER", isValid: true },
      requiredPermission: "board.read",
    });
    expect(allowedAnon.allowed).toBe(true);
    expect(allowedAnon.matchedSources).toEqual(["share_link"]);

    const deniedAnonWrite = evaluateBoardAccess({
      userId: null,
      board: inheritBoard,
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "VIEWER", isValid: true },
      requiredPermission: "object.create",
    });
    expect(deniedAnonWrite.allowed).toBe(false);
    expect(deniedAnonWrite.reason).toBe("MISSING_PERMISSION");

    const deniedAnonCommenterEdit = evaluateBoardAccess({
      userId: null,
      board: inheritBoard,
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "COMMENTER", isValid: true },
      requiredPermission: "object.update",
    });
    expect(deniedAnonCommenterEdit.allowed).toBe(false);
    expect(deniedAnonCommenterEdit.reason).toBe("MISSING_PERMISSION");

    const deniedAnonRestricted = evaluateBoardAccess({
      userId: null,
      board: restrictedBoard,
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "EDITOR", isValid: true },
      requiredPermission: "board.read",
    });
    expect(deniedAnonRestricted.allowed).toBe(false);
    expect(deniedAnonRestricted.reason).toBe("RESTRICTED_BOARD_NO_GRANT");

    const deniedAnonExpired = evaluateBoardAccess({
      userId: null,
      board: inheritBoard,
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "VIEWER", isValid: false },
      requiredPermission: "board.read",
    });
    expect(deniedAnonExpired.allowed).toBe(false);
    expect(deniedAnonExpired.reason).toBe("UNAUTHENTICATED");

    const deniedAnonDeleted = evaluateBoardAccess({
      userId: null,
      board: { ...inheritBoard, isDeleted: true },
      workspaceMembership: null,
      boardGrant: null,
      shareLink: { roleCode: "VIEWER", isValid: true },
      requiredPermission: "board.read",
    });
    expect(deniedAnonDeleted.allowed).toBe(false);
    expect(deniedAnonDeleted.reason).toBe("BOARD_DELETED");
  });

  it("enforces hierarchy on workspace invitation role assignment", () => {
    expect(
      evaluateInvitationRoleAssignment({
        actorRoles: ["OWNER"],
        targetRole: "OWNER",
      }),
    ).toEqual({ allowed: false, reason: "CANNOT_ASSIGN_OWNER" });

    expect(
      evaluateInvitationRoleAssignment({
        actorRoles: ["ADMIN"],
        targetRole: "ADMIN",
      }),
    ).toEqual({ allowed: false, reason: "INSUFFICIENT_ROLE_HIERARCHY" });

    expect(
      evaluateInvitationRoleAssignment({
        actorRoles: ["EDITOR"],
        targetRole: "VIEWER",
      }),
    ).toEqual({ allowed: false, reason: "MISSING_PERMISSION" });

    expect(
      evaluateInvitationRoleAssignment({
        actorRoles: ["ADMIN"],
        targetRole: "EDITOR",
      }),
    ).toEqual({ allowed: true, reason: "ALLOWED" });

    expect(
      evaluateInvitationRoleAssignment({
        actorRoles: ["OWNER"],
        targetRole: "ADMIN",
      }),
    ).toEqual({ allowed: true, reason: "ALLOWED" });
  });
});
