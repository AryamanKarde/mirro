import type { BoardPrincipal } from "@mirro/auth";
import type { PrismaClient } from "@mirro/database";
import {
  RESTRICTED_BOARD_ADMIN_ROLES,
  evaluateBoardAccess,
  evaluateWorkspaceAccess,
  unionPermissionSets,
  type AuthorizationDecision,
  type PermissionSource,
} from "@mirro/permissions";
import type {
  BoardAccessMode,
  BoardEffectiveAccess,
  BoardPermission,
  BoardRole,
  PermissionCatalogEntry,
  PermissionCode,
  RoleCatalogEntry,
  WorkspacePermission,
  WorkspaceRole,
} from "@mirro/shared";
import {
  BoardRoleSchema,
  PermissionCodeSchema,
  WorkspaceRoleSchema,
} from "@mirro/shared";
import { ForbiddenError, NotFoundError } from "../lib/errors.js";

const RESTRICTED_ADMIN_SET = new Set<WorkspaceRole>(RESTRICTED_BOARD_ADMIN_ROLES);

export interface LoadedWorkspaceMembership {
  id: string;
  roleCodes: WorkspaceRole[];
  permissionCodes: Set<PermissionCode>;
}

export interface LoadedBoardAccessContext {
  board: {
    id: string;
    workspaceId: string;
    title: string;
    description: string | null;
    accessMode: BoardAccessMode;
    archivedAt: Date | null;
    deletedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  };
  workspaceMembership: LoadedWorkspaceMembership | null;
  boardGrant: {
    id: string;
    roleCodes: BoardRole[];
    permissionCodes: Set<PermissionCode>;
  } | null;
}

export interface LoadedShareLinkAccessContext {
  board: LoadedBoardAccessContext["board"];
  shareLink: {
    id: string;
    roleCode: BoardRole;
    isValid: boolean;
    revokedAt: Date | null;
    expiresAt: Date | null;
    permissionCodes: Set<PermissionCode>;
  };
}

/**
 * Live PostgreSQL-backed authorization service.
 * Loads current memberships, grants, roles, and DB RolePermission mappings on
 * every check and delegates policy decisions to `@mirro/permissions`.
 */
export class AuthorizationService {
  constructor(private readonly prisma: PrismaClient) {}

  async loadWorkspaceMembership(
    userId: string,
    workspaceId: string,
  ): Promise<LoadedWorkspaceMembership | null> {
    const membership = await this.prisma.workspaceMembership.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId },
      },
      select: {
        id: true,
        roles: {
          select: {
            role: {
              select: {
                code: true,
                rolePermissions: {
                  select: {
                    permission: {
                      select: { code: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!membership) {
      return null;
    }

    const roleCodes: WorkspaceRole[] = [];
    const permissionCodes = new Set<PermissionCode>();

    for (const assignment of membership.roles) {
      const parsedRole = WorkspaceRoleSchema.safeParse(assignment.role.code);
      if (parsedRole.success) {
        roleCodes.push(parsedRole.data);
      }
      for (const rp of assignment.role.rolePermissions) {
        const parsedPerm = PermissionCodeSchema.safeParse(rp.permission.code);
        if (parsedPerm.success) {
          permissionCodes.add(parsedPerm.data);
        }
      }
    }

    return { id: membership.id, roleCodes, permissionCodes };
  }

  async requireWorkspaceExists(workspaceId: string) {
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, deletedAt: null },
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!workspace) {
      throw new NotFoundError("Workspace not found", "WORKSPACE_NOT_FOUND");
    }
    return workspace;
  }

  async requireWorkspacePermission(
    userId: string,
    workspaceId: string,
    requiredPermission: WorkspacePermission,
  ): Promise<{ membership: LoadedWorkspaceMembership; decision: AuthorizationDecision }> {
    await this.requireWorkspaceExists(workspaceId);
    const membership = await this.loadWorkspaceMembership(userId, workspaceId);

    const decision = evaluateWorkspaceAccess({
      userId,
      workspaceMembership: membership ? { roleCodes: membership.roleCodes } : null,
      requiredPermission,
    });

    // Cross-check against DB RolePermission union so database permissions remain authoritative.
    const dbHasPermission = membership?.permissionCodes.has(requiredPermission) ?? false;
    if (!decision.allowed || !dbHasPermission || !membership) {
      throw new ForbiddenError(
        `Missing required workspace permission: ${requiredPermission}`,
        decision.reason === "ALLOWED" ? "MISSING_PERMISSION" : decision.reason,
      );
    }

    return { membership, decision };
  }

  async loadBoardAccessContext(
    userId: string,
    boardId: string,
  ): Promise<LoadedBoardAccessContext> {
    const board = await this.prisma.board.findFirst({
      where: {
        id: boardId,
        deletedAt: null,
        workspace: { deletedAt: null },
      },
      select: {
        id: true,
        workspaceId: true,
        title: true,
        description: true,
        accessMode: true,
        archivedAt: true,
        deletedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!board) {
      throw new NotFoundError("Board not found", "BOARD_NOT_FOUND");
    }

    const [workspaceMembership, grantRecord] = await Promise.all([
      this.loadWorkspaceMembership(userId, board.workspaceId),
      this.prisma.boardAccessGrant.findUnique({
        where: {
          boardId_userId: { boardId: board.id, userId },
        },
        select: {
          id: true,
          roles: {
            select: {
              role: {
                select: {
                  code: true,
                  rolePermissions: {
                    select: {
                      permission: {
                        select: { code: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    ]);

    let boardGrant: LoadedBoardAccessContext["boardGrant"] = null;
    if (grantRecord) {
      const roleCodes: BoardRole[] = [];
      const permissionCodes = new Set<PermissionCode>();
      for (const assignment of grantRecord.roles) {
        const parsedRole = BoardRoleSchema.safeParse(assignment.role.code);
        if (parsedRole.success) {
          roleCodes.push(parsedRole.data);
        }
        for (const rp of assignment.role.rolePermissions) {
          const parsedPerm = PermissionCodeSchema.safeParse(rp.permission.code);
          if (parsedPerm.success) {
            permissionCodes.add(parsedPerm.data);
          }
        }
      }
      boardGrant = { id: grantRecord.id, roleCodes, permissionCodes };
    }

    return { board, workspaceMembership, boardGrant };
  }

  evaluateBoardFromContext(
    userId: string,
    context: LoadedBoardAccessContext,
    requiredPermission: BoardPermission,
  ): AuthorizationDecision {
    const policyDecision = evaluateBoardAccess({
      userId,
      board: {
        id: context.board.id,
        workspaceId: context.board.workspaceId,
        accessMode: context.board.accessMode,
        isDeleted: context.board.deletedAt !== null,
      },
      workspaceMembership: context.workspaceMembership
        ? { roleCodes: context.workspaceMembership.roleCodes }
        : null,
      boardGrant: context.boardGrant ? { roleCodes: context.boardGrant.roleCodes } : null,
      requiredPermission,
    });

    // Intersect effective policy permissions with live DB-backed RolePermission union.
    const dbSets: Iterable<PermissionCode>[] = [];
    if (context.board.accessMode === "INHERIT" && context.workspaceMembership) {
      dbSets.push(context.workspaceMembership.permissionCodes);
    } else if (
      context.board.accessMode === "RESTRICTED" &&
      context.workspaceMembership?.roleCodes.some((role) => RESTRICTED_ADMIN_SET.has(role))
    ) {
      dbSets.push(context.workspaceMembership.permissionCodes);
    }
    if (context.boardGrant) {
      dbSets.push(context.boardGrant.permissionCodes);
    }

    const dbEffective = unionPermissionSets(...dbSets);
    const effectivePermissions = new Set<PermissionCode>();
    for (const perm of policyDecision.effectivePermissions) {
      if (dbEffective.has(perm)) {
        effectivePermissions.add(perm);
      }
    }

    const allowed = policyDecision.allowed && effectivePermissions.has(requiredPermission);
    return {
      allowed,
      reason: allowed
        ? "ALLOWED"
        : policyDecision.reason === "ALLOWED"
          ? "MISSING_PERMISSION"
          : policyDecision.reason,
      effectivePermissions,
      matchedSources: policyDecision.matchedSources as readonly PermissionSource[],
    };
  }

  async requireBoardPermission(
    userId: string,
    boardId: string,
    requiredPermission: BoardPermission,
  ): Promise<{ context: LoadedBoardAccessContext; decision: AuthorizationDecision }> {
    const context = await this.loadBoardAccessContext(userId, boardId);
    const decision = this.evaluateBoardFromContext(userId, context, requiredPermission);

    if (!decision.allowed) {
      throw new ForbiddenError(
        `Missing required board permission: ${requiredPermission}`,
        decision.reason,
      );
    }

    return { context, decision };
  }

  async loadShareLinkAccessContext(
    shareLinkId: string,
    boardId: string,
  ): Promise<LoadedShareLinkAccessContext | null> {
    const shareLink = await this.prisma.shareLink.findFirst({
      where: {
        id: shareLinkId,
        boardId,
        board: {
          deletedAt: null,
          workspace: { deletedAt: null },
        },
      },
      select: {
        id: true,
        revokedAt: true,
        expiresAt: true,
        role: {
          select: {
            code: true,
            rolePermissions: {
              select: {
                permission: { select: { code: true } },
              },
            },
          },
        },
        board: {
          select: {
            id: true,
            workspaceId: true,
            title: true,
            description: true,
            accessMode: true,
            archivedAt: true,
            deletedAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!shareLink) {
      return null;
    }

    const parsedRole = BoardRoleSchema.safeParse(shareLink.role.code);
    if (!parsedRole.success) {
      return null;
    }

    const permissionCodes = new Set<PermissionCode>();
    for (const rp of shareLink.role.rolePermissions) {
      const parsedPerm = PermissionCodeSchema.safeParse(rp.permission.code);
      if (parsedPerm.success) {
        permissionCodes.add(parsedPerm.data);
      }
    }

    const now = Date.now();
    const isValid =
      shareLink.revokedAt === null &&
      (!shareLink.expiresAt || shareLink.expiresAt.getTime() > now);

    return {
      board: shareLink.board,
      shareLink: {
        id: shareLink.id,
        roleCode: parsedRole.data,
        isValid,
        revokedAt: shareLink.revokedAt,
        expiresAt: shareLink.expiresAt,
        permissionCodes,
      },
    };
  }

  evaluateShareLinkAccess(
    context: LoadedShareLinkAccessContext,
    requiredPermission: BoardPermission,
  ): AuthorizationDecision {
    const policyDecision = evaluateBoardAccess({
      userId: null,
      board: {
        id: context.board.id,
        workspaceId: context.board.workspaceId,
        accessMode: context.board.accessMode,
        isDeleted: context.board.deletedAt !== null,
      },
      workspaceMembership: null,
      boardGrant: null,
      shareLink: {
        roleCode: context.shareLink.roleCode,
        isValid: context.shareLink.isValid,
      },
      requiredPermission,
    });

    const effectivePermissions = new Set<PermissionCode>();
    for (const perm of policyDecision.effectivePermissions) {
      if (context.shareLink.permissionCodes.has(perm)) {
        effectivePermissions.add(perm);
      }
    }

    const allowed = policyDecision.allowed && effectivePermissions.has(requiredPermission);
    return {
      allowed,
      reason: allowed
        ? "ALLOWED"
        : policyDecision.reason === "ALLOWED"
          ? "MISSING_PERMISSION"
          : policyDecision.reason,
      effectivePermissions,
      matchedSources: policyDecision.matchedSources as readonly PermissionSource[],
    };
  }

  async requireBoardPrincipalPermission(
    principal: BoardPrincipal,
    boardId: string,
    requiredPermission: BoardPermission,
  ): Promise<{
    board: LoadedBoardAccessContext["board"];
    decision: AuthorizationDecision;
    context: LoadedBoardAccessContext | null;
    shareLinkContext: LoadedShareLinkAccessContext | null;
  }> {
    if (principal.kind === "user") {
      const { context, decision } = await this.requireBoardPermission(
        principal.user.id,
        boardId,
        requiredPermission,
      );
      return { board: context.board, decision, context, shareLinkContext: null };
    }

    if (principal.boardId !== boardId) {
      throw new ForbiddenError(
        "Share link token is not valid for this board",
        "SHARE_LINK_SCOPE_MISMATCH",
      );
    }

    const shareLinkContext = await this.loadShareLinkAccessContext(principal.shareLinkId, boardId);
    if (!shareLinkContext) {
      throw new ForbiddenError("Share link is no longer valid", "SHARE_LINK_INVALID");
    }

    const decision = this.evaluateShareLinkAccess(shareLinkContext, requiredPermission);
    if (!decision.allowed) {
      throw new ForbiddenError(
        `Missing required board permission: ${requiredPermission}`,
        decision.reason,
      );
    }

    return {
      board: shareLinkContext.board,
      decision,
      context: null,
      shareLinkContext,
    };
  }

  async getEffectiveBoardAccess(
    principalOrUserId: string | BoardPrincipal,
    boardId: string,
  ): Promise<BoardEffectiveAccess> {
    if (typeof principalOrUserId !== "string" && principalOrUserId.kind === "share_link") {
      if (principalOrUserId.boardId !== boardId) {
        throw new ForbiddenError(
          "Share link token is not valid for this board",
          "SHARE_LINK_SCOPE_MISMATCH",
        );
      }
      const shareCtx = await this.loadShareLinkAccessContext(principalOrUserId.shareLinkId, boardId);
      if (!shareCtx) {
        throw new ForbiddenError("Share link is no longer valid", "SHARE_LINK_INVALID");
      }
      const decision = this.evaluateShareLinkAccess(shareCtx, "board.read");
      const isArchived = shareCtx.board.archivedAt !== null;
      return {
        boardId: shareCtx.board.id,
        workspaceId: shareCtx.board.workspaceId,
        accessMode: shareCtx.board.accessMode,
        canRead: decision.allowed,
        canEdit:
          !isArchived &&
          (decision.effectivePermissions.has("object.create") ||
            decision.effectivePermissions.has("object.update") ||
            decision.effectivePermissions.has("object.delete") ||
            decision.effectivePermissions.has("object.reorder")),
        canComment: false, // Anonymous share-link guests cannot author attributed comments.
        isArchived,
        isShareLink: true,
        shareLinkId: shareCtx.shareLink.id,
        matchedSources: [...decision.matchedSources],
        workspaceRoles: [],
        boardGrantRoles: [shareCtx.shareLink.roleCode],
        effectivePermissions: Array.from(decision.effectivePermissions).sort(),
      };
    }

    const userId =
      typeof principalOrUserId === "string" ? principalOrUserId : principalOrUserId.user.id;
    const context = await this.loadBoardAccessContext(userId, boardId);
    const decision = this.evaluateBoardFromContext(userId, context, "board.read");
    const isArchived = context.board.archivedAt !== null;
    return {
      boardId: context.board.id,
      workspaceId: context.board.workspaceId,
      accessMode: context.board.accessMode,
      canRead: decision.allowed,
      canEdit:
        !isArchived &&
        (decision.effectivePermissions.has("object.create") ||
          decision.effectivePermissions.has("object.update") ||
          decision.effectivePermissions.has("object.delete") ||
          decision.effectivePermissions.has("object.reorder")),
      canComment: !isArchived && decision.effectivePermissions.has("comment.create"),
      isArchived,
      isShareLink: false,
      shareLinkId: null,
      matchedSources: [...decision.matchedSources],
      workspaceRoles: context.workspaceMembership ? [...context.workspaceMembership.roleCodes] : [],
      boardGrantRoles: context.boardGrant ? [...context.boardGrant.roleCodes] : [],
      effectivePermissions: Array.from(decision.effectivePermissions).sort(),
    };
  }

  async listSystemRoles(): Promise<RoleCatalogEntry[]> {
    const roles = await this.prisma.role.findMany({
      orderBy: [{ scope: "asc" }, { code: "asc" }],
      select: {
        id: true,
        scope: true,
        code: true,
        name: true,
        description: true,
        isSystem: true,
        rolePermissions: {
          select: {
            permission: {
              select: { code: true },
            },
          },
        },
      },
    });

    return roles.map((role) => ({
      id: role.id,
      scope: role.scope,
      code: role.code,
      name: role.name,
      description: role.description,
      isSystem: role.isSystem,
      permissions: role.rolePermissions
        .map((rp) => PermissionCodeSchema.parse(rp.permission.code))
        .sort(),
    }));
  }

  async listSystemPermissions(): Promise<PermissionCatalogEntry[]> {
    const permissions = await this.prisma.permission.findMany({
      orderBy: [{ scope: "asc" }, { code: "asc" }],
      select: {
        id: true,
        code: true,
        scope: true,
        description: true,
      },
    });

    return permissions.map((permission) => ({
      id: permission.id,
      code: PermissionCodeSchema.parse(permission.code),
      scope: permission.scope,
      description: permission.description,
    }));
  }
}
