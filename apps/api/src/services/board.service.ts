import {
  generateOpaqueToken,
  hashOpaqueToken,
  signShareLinkToken,
  type BoardPrincipal,
} from "@mirro/auth";
import type { Prisma, PrismaClient } from "@mirro/database";
import { evaluateBoardAccess, unionPermissionSets } from "@mirro/permissions";
import type {
  BoardCollaboratorSummary,
  BoardGrantSummary,
  BoardListQuery,
  BoardRole,
  BoardSummary,
  CreateBoardGrantRequest,
  CreateBoardMetadataRequest,
  CreateShareLinkRequest,
  CreatedShareLinkResponse,
  DuplicateBoardRequest,
  PaginationMeta,
  PaginationQuery,
  PermissionCode,
  ResolvedShareLinkResponse,
  ShareLinkSummary,
  UpdateBoardAccessRequest,
  UpdateBoardGrantRolesRequest,
  UpdateBoardMetadataRequest,
  WorkspaceRole,
} from "@mirro/shared";
import {
  BoardRoleSchema,
  DEFAULT_PAGE,
  DEFAULT_PAGE_LIMIT,
  PermissionCodeSchema,
  WorkspaceRoleSchema,
} from "@mirro/shared";
import type { ApiConfig } from "../config/env.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../lib/errors.js";
import { buildPaginationMeta, toSkipTake } from "../lib/pagination.js";
import type { AccessRevocationNotifier } from "../lib/revocation.js";
import { toBoardSummary, toPublicUser, toShareLinkSummary } from "../lib/serializers.js";
import type { ActivityService } from "./activity.service.js";
import type { AuthorizationService } from "./authorization.service.js";
import type { BoardDocumentService } from "./board-document.service.js";
import type { NotificationService, UserNotificationNotifier } from "./notification.service.js";

export interface BoardServiceDeps {
  prisma: PrismaClient;
  authz: AuthorizationService;
  revocationNotifier: AccessRevocationNotifier;
  boardDocumentService: BoardDocumentService;
  notificationService?: NotificationService;
  notificationNotifier?: UserNotificationNotifier;
  activityService?: ActivityService;
  config?: ApiConfig;
}

const BOARD_SELECT = {
  id: true,
  workspaceId: true,
  workspace: { select: { name: true } },
  title: true,
  description: true,
  accessMode: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const DEFAULT_BOARD_LIST_QUERY: BoardListQuery = {
  page: DEFAULT_PAGE,
  limit: DEFAULT_PAGE_LIMIT,
  archived: "false",
  sort: "updated",
};

const DEFAULT_PAGINATION: PaginationQuery = {
  page: DEFAULT_PAGE,
  limit: DEFAULT_PAGE_LIMIT,
};

function buildBoardSearchWhere(search?: string): Prisma.BoardWhereInput {
  if (!search) {
    return {};
  }
  return {
    OR: [
      { title: { contains: search, mode: "insensitive" } },
      { description: { contains: search, mode: "insensitive" } },
    ],
  };
}

function buildBoardUserStateWhere(
  userId: string,
  query: BoardListQuery,
): Prisma.BoardWhereInput {
  const filters: Prisma.BoardWhereInput[] = [];
  if (query.favorite === "true") {
    filters.push({
      userBoardStates: { some: { userId, favoritedAt: { not: null } } },
    });
  } else if (query.favorite === "false") {
    filters.push({
      NOT: { userBoardStates: { some: { userId, favoritedAt: { not: null } } } },
    });
  }
  if (query.recent === "true") {
    filters.push({
      userBoardStates: { some: { userId, lastOpenedAt: { not: null } } },
    });
  }
  return filters.length > 0 ? { AND: filters } : {};
}

function sortBoardSummaries(
  boards: BoardSummary[],
  sort: BoardListQuery["sort"],
): BoardSummary[] {
  if (sort === "recent") {
    return boards.sort((a, b) => {
      const aTime = a.lastOpenedAt ? Date.parse(a.lastOpenedAt) : 0;
      const bTime = b.lastOpenedAt ? Date.parse(b.lastOpenedAt) : 0;
      if (bTime !== aTime) {
        return bTime - aTime;
      }
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }
  if (sort === "title") {
    return boards.sort((a, b) => a.title.localeCompare(b.title));
  }
  if (sort === "created") {
    return boards.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }
  return boards;
}

function buildBoardOrderBy(
  sort: BoardListQuery["sort"],
): Prisma.BoardOrderByWithRelationInput[] {
  switch (sort) {
    case "title":
      return [{ title: "asc" }, { updatedAt: "desc" }];
    case "created":
      return [{ createdAt: "desc" }, { id: "desc" }];
    default:
      return [{ updatedAt: "desc" }, { createdAt: "desc" }];
  }
}
function buildArchivedWhereClause(archived: BoardListQuery["archived"]) {
  if (archived === "true") {
    return { archivedAt: { not: null } };
  }
  if (archived === "all") {
    return {};
  }
  return { archivedAt: null };
}

/**
 * Manages board metadata, lifecycle (create, duplicate, archive, restore, delete),
 * accessMode (INHERIT | RESTRICTED), BoardAccessGrant assignments, and ShareLinks.
 * Collaborative board object state lives exclusively behind BoardDocumentService (Yjs).
 */
export class BoardService {
  private readonly prisma: PrismaClient;
  private readonly authz: AuthorizationService;
  private readonly revocationNotifier: AccessRevocationNotifier;
  private readonly boardDocumentService: BoardDocumentService;
  private readonly notificationService: NotificationService | undefined;
  private readonly notificationNotifier: UserNotificationNotifier | undefined;
  private readonly activityService: ActivityService | undefined;
  private readonly config: ApiConfig | undefined;

  constructor(deps: BoardServiceDeps) {
    this.prisma = deps.prisma;
    this.authz = deps.authz;
    this.revocationNotifier = deps.revocationNotifier;
    this.boardDocumentService = deps.boardDocumentService;
    this.notificationService = deps.notificationService;
    this.notificationNotifier = deps.notificationNotifier;
    this.activityService = deps.activityService;
    this.config = deps.config;
  }

  private async emitNotificationsChanged(userIds: readonly string[]): Promise<void> {
    if (!this.notificationNotifier || userIds.length === 0) {
      return;
    }
    try {
      await this.notificationNotifier.notifyUsers(userIds);
    } catch {
      // Realtime fan-out failures must not fail an already-committed DB write.
    }
  }

  private async resolveBoardRoleIds(roleCodes: readonly BoardRole[]) {
    const roles = await this.prisma.role.findMany({
      where: {
        scope: "BOARD",
        code: { in: [...roleCodes] },
      },
      select: { id: true, code: true },
    });

    if (roles.length !== roleCodes.length) {
      throw new BadRequestError("One or more board roles are invalid", "INVALID_ROLE");
    }

    return roles;
  }

  async createBoard(
    userId: string,
    workspaceId: string,
    input: CreateBoardMetadataRequest,
  ): Promise<BoardSummary> {
    await this.authz.requireWorkspacePermission(userId, workspaceId, "workspace.manage_boards");

    const board = await this.prisma.$transaction(async (tx) => {
      const created = await tx.board.create({
        data: {
          workspaceId,
          title: input.title,
          description: input.description ?? null,
          accessMode: input.accessMode,
          createdById: userId,
        },
        select: BOARD_SELECT,
      });

      if (input.templateId) {
        await this.boardDocumentService.initializeForBoardWithTemplate(
          created.id,
          input.templateId,
          userId,
          tx,
        );
      } else {
        await this.boardDocumentService.initializeForBoard(created.id, userId, tx);
      }
      await this.activityService?.record(
        {
          workspaceId,
          boardId: created.id,
          actorId: userId,
          type: "BOARD_CREATED",
          entityType: "board",
          entityId: created.id,
          metadata: {
            title: created.title,
            accessMode: created.accessMode,
            ...(input.templateId ? { templateId: input.templateId } : {}),
          },
        },
        tx,
      );
      return created;
    });

    return toBoardSummary(board);
  }

  async listWorkspaceBoards(
    userId: string,
    workspaceId: string,
    query: BoardListQuery = DEFAULT_BOARD_LIST_QUERY,
  ): Promise<{ boards: BoardSummary[]; pagination: PaginationMeta }> {
    await this.authz.requireWorkspaceExists(workspaceId);
    const workspaceMembership = await this.authz.loadWorkspaceMembership(userId, workspaceId);

    const isAdmin = Boolean(
      workspaceMembership?.roleCodes.some((r) => r === "OWNER" || r === "ADMIN"),
    );

    const accessFilter: Prisma.BoardWhereInput = isAdmin
      ? {}
      : workspaceMembership
        ? { OR: [{ accessMode: "INHERIT" }, { accessGrants: { some: { userId } } }] }
        : { accessGrants: { some: { userId } } };

    const where: Prisma.BoardWhereInput = {
      workspaceId,
      deletedAt: null,
      ...buildArchivedWhereClause(query.archived),
      ...accessFilter,
      AND: [buildBoardSearchWhere(query.search), buildBoardUserStateWhere(userId, query)],
    };

    if (!workspaceMembership) {
      const grantedCount = await this.prisma.board.count({
        where: { workspaceId, deletedAt: null, accessGrants: { some: { userId } } },
      });
      if (grantedCount === 0) {
        throw new ForbiddenError("No access to this workspace", "NO_WORKSPACE_MEMBERSHIP");
      }
    }

    const { skip, take } = toSkipTake(query);
    const useMemoryRecentSort = query.sort === "recent";

    const [boards, total] = await Promise.all([
      this.prisma.board.findMany({
        where,
        orderBy: buildBoardOrderBy(query.sort),
        ...(useMemoryRecentSort ? {} : { skip, take }),
        select: {
          ...BOARD_SELECT,
          userBoardStates: {
            where: { userId },
            select: { favoritedAt: true, lastOpenedAt: true },
          },
        },
      }),
      this.prisma.board.count({ where }),
    ]);

    const summaries = boards.map((board) =>
      toBoardSummary(board, board.userBoardStates[0] ?? null),
    );
    const finalBoards = useMemoryRecentSort
      ? sortBoardSummaries(summaries, "recent").slice(skip, skip + take)
      : summaries;

    return {
      boards: finalBoards,
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  /**
   * Lists every non-deleted board accessible to the authenticated user across
   * all workspaces they belong to AND external boards with explicit BoardAccessGrants,
   * using DB-level access filtering, search, favorites, recents, and pagination.
   */
  async listAccessibleBoards(
    userId: string,
    query: BoardListQuery = DEFAULT_BOARD_LIST_QUERY,
  ): Promise<{ boards: BoardSummary[]; pagination: PaginationMeta }> {
    const memberships = await this.prisma.workspaceMembership.findMany({
      where: {
        userId,
        workspace: { deletedAt: null },
        ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
      },
      select: {
        workspaceId: true,
        roles: { select: { role: { select: { code: true } } } },
      },
    });

    const adminWorkspaceIds: string[] = [];
    const memberWorkspaceIds: string[] = [];

    for (const m of memberships) {
      const roleCodes = m.roles.map((r) => r.role.code);
      memberWorkspaceIds.push(m.workspaceId);
      if (roleCodes.includes("OWNER") || roleCodes.includes("ADMIN")) {
        adminWorkspaceIds.push(m.workspaceId);
      }
    }

    const orFilters: Prisma.BoardWhereInput[] = [
      { accessGrants: { some: { userId } } },
    ];
    if (adminWorkspaceIds.length > 0) {
      orFilters.push({ workspaceId: { in: adminWorkspaceIds } });
    }
    if (memberWorkspaceIds.length > 0) {
      orFilters.push({
        workspaceId: { in: memberWorkspaceIds },
        accessMode: "INHERIT",
      });
    }

    const where: Prisma.BoardWhereInput = {
      deletedAt: null,
      workspace: { deletedAt: null },
      ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
      ...buildArchivedWhereClause(query.archived),
      OR: orFilters,
      AND: [buildBoardSearchWhere(query.search), buildBoardUserStateWhere(userId, query)],
    };

    const { skip, take } = toSkipTake(query);
    const useMemoryRecentSort = query.sort === "recent";

    const [boards, total] = await Promise.all([
      this.prisma.board.findMany({
        where,
        orderBy: buildBoardOrderBy(query.sort),
        ...(useMemoryRecentSort ? {} : { skip, take }),
        select: {
          ...BOARD_SELECT,
          userBoardStates: {
            where: { userId },
            select: { favoritedAt: true, lastOpenedAt: true },
          },
        },
      }),
      this.prisma.board.count({ where }),
    ]);

    const summaries = boards.map((board) =>
      toBoardSummary(board, board.userBoardStates[0] ?? null),
    );
    const finalBoards = useMemoryRecentSort
      ? sortBoardSummaries(summaries, "recent").slice(skip, skip + take)
      : summaries;

    return {
      boards: finalBoards,
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async getBoard(userId: string, boardId: string): Promise<BoardSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.read");
    const [boardRow, userState] = await Promise.all([
      this.prisma.board.findUnique({ where: { id: boardId }, select: BOARD_SELECT }),
      this.prisma.userBoardState.findUnique({
        where: { userId_boardId: { userId, boardId } },
        select: { favoritedAt: true, lastOpenedAt: true },
      }),
    ]);
    return toBoardSummary(boardRow ?? context.board, userState);
  }

  async recordBoardVisit(userId: string, boardId: string): Promise<{ lastOpenedAt: string }> {
    await this.authz.requireBoardPermission(userId, boardId, "board.read");
    const now = new Date();
    await this.prisma.userBoardState.upsert({
      where: { userId_boardId: { userId, boardId } },
      create: { userId, boardId, lastOpenedAt: now },
      update: { lastOpenedAt: now },
    });
    return { lastOpenedAt: now.toISOString() };
  }

  async setBoardFavorite(
    userId: string,
    boardId: string,
    favorite: boolean,
  ): Promise<{ boardId: string; isFavorite: boolean }> {
    await this.authz.requireBoardPermission(userId, boardId, "board.read");
    await this.prisma.userBoardState.upsert({
      where: { userId_boardId: { userId, boardId } },
      create: { userId, boardId, favoritedAt: favorite ? new Date() : null },
      update: { favoritedAt: favorite ? new Date() : null },
    });
    return { boardId, isFavorite: favorite };
  }

  async getBoardAccess(
    principalOrUserId: string | BoardPrincipal,
    boardId: string,
  ) {
    return this.authz.getEffectiveBoardAccess(principalOrUserId, boardId);
  }

  /**
   * Lists all board collaborators across workspace members (including OWNER/ADMIN
   * overrides on RESTRICTED boards) and explicit BoardAccessGrant holders, with
   * their computed effective permissions and access sources.
   */
  async listCollaborators(
    userId: string,
    boardId: string,
  ): Promise<{ collaborators: BoardCollaboratorSummary[] }> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.read");

    const [wsMembers, grants] = await Promise.all([
      this.prisma.workspaceMembership.findMany({
        where: { workspaceId: context.board.workspaceId },
        select: {
          userId: true,
          user: {
            select: {
              id: true,
              email: true,
              displayName: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          roles: {
            select: {
              role: {
                select: {
                  code: true,
                  rolePermissions: { select: { permission: { select: { code: true } } } },
                },
              },
            },
          },
        },
      }),
      this.prisma.boardAccessGrant.findMany({
        where: { boardId },
        select: {
          id: true,
          userId: true,
          user: {
            select: {
              id: true,
              email: true,
              displayName: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          roles: {
            select: {
              role: {
                select: {
                  code: true,
                  rolePermissions: { select: { permission: { select: { code: true } } } },
                },
              },
            },
          },
        },
      }),
    ]);

    const wsByUser = new Map(wsMembers.map((m) => [m.userId, m]));
    const grantByUser = new Map(grants.map((g) => [g.userId, g]));
    const allUserIds = new Set<string>([...wsByUser.keys(), ...grantByUser.keys()]);

    const collaborators: BoardCollaboratorSummary[] = [];
    for (const targetUserId of allUserIds) {
      const ws = wsByUser.get(targetUserId);
      const grant = grantByUser.get(targetUserId);
      const userEntity = ws?.user ?? grant?.user;
      if (!userEntity) {
        continue;
      }

      const workspaceRoles: WorkspaceRole[] = ws
        ? ws.roles.map((r) => WorkspaceRoleSchema.parse(r.role.code)).sort()
        : [];
      const wsPerms = ws
        ? new Set<PermissionCode>(
            ws.roles.flatMap((r) =>
              r.role.rolePermissions.map((rp) => PermissionCodeSchema.parse(rp.permission.code)),
            ),
          )
        : new Set<PermissionCode>();

      const boardGrantRoles: BoardRole[] = grant
        ? grant.roles.map((r) => BoardRoleSchema.parse(r.role.code)).sort()
        : [];
      const grantPerms = grant
        ? new Set<PermissionCode>(
            grant.roles.flatMap((r) =>
              r.role.rolePermissions.map((rp) => PermissionCodeSchema.parse(rp.permission.code)),
            ),
          )
        : new Set<PermissionCode>();

      const policy = evaluateBoardAccess({
        userId: targetUserId,
        board: {
          id: context.board.id,
          workspaceId: context.board.workspaceId,
          accessMode: context.board.accessMode,
          isDeleted: context.board.deletedAt !== null,
        },
        workspaceMembership: ws ? { roleCodes: workspaceRoles } : null,
        boardGrant: grant ? { roleCodes: boardGrantRoles } : null,
        requiredPermission: "board.read",
      });

      const dbEffective = unionPermissionSets(wsPerms, grantPerms);
      const effectivePermissions = Array.from(policy.effectivePermissions)
        .filter((perm) => dbEffective.has(perm))
        .sort();

      collaborators.push({
        user: toPublicUser(userEntity),
        isWorkspaceMember: Boolean(ws),
        workspaceRoles,
        boardGrantId: grant?.id ?? null,
        boardGrantRoles,
        matchedSources: [...policy.matchedSources],
        effectivePermissions,
        hasAccess: policy.allowed && effectivePermissions.includes("board.read"),
      });
    }

    collaborators.sort((a, b) => {
      if (a.hasAccess !== b.hasAccess) {
        return a.hasAccess ? -1 : 1;
      }
      return a.user.displayName.localeCompare(b.user.displayName);
    });

    return { collaborators };
  }

  async updateBoard(
    userId: string,
    boardId: string,
    input: UpdateBoardMetadataRequest,
  ): Promise<BoardSummary> {
    const context = await this.authz.loadBoardAccessContext(userId, boardId);

    if (input.title !== undefined || input.description !== undefined) {
      const decision = this.authz.evaluateBoardFromContext(userId, context, "board.update");
      if (!decision.allowed) {
        throw new ForbiddenError("Missing required permission: board.update", decision.reason);
      }
      if (context.board.archivedAt !== null) {
        throw new ConflictError(
          "Archived boards are read-only. Restore the board before updating metadata.",
          "BOARD_ARCHIVED",
        );
      }
    }

    if (input.accessMode !== undefined) {
      const decision = this.authz.evaluateBoardFromContext(userId, context, "board.share");
      if (!decision.allowed) {
        throw new ForbiddenError("Missing required permission: board.share", decision.reason);
      }
    }

    // Wrap accessMode transitions in a transaction with a row lock so share-link
    // revocation, activity logging, and notifications commit atomically.
    const result = await this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<{ id: string; accessMode: "INHERIT" | "RESTRICTED" }[]>`
        SELECT "id", "accessMode" FROM "boards" WHERE "id" = ${boardId} AND "deletedAt" IS NULL FOR UPDATE
      `;
      const lockedBoard = lockedRows[0];
      if (!lockedBoard) {
        throw new NotFoundError("Board not found", "BOARD_NOT_FOUND");
      }

      const previousMode = lockedBoard.accessMode;
      let notifiedUserIds: string[] = [];
      const updated = await tx.board.update({
        where: { id: boardId },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.accessMode !== undefined ? { accessMode: input.accessMode } : {}),
        },
        select: BOARD_SELECT,
      });

      const modeChanged =
        input.accessMode !== undefined && input.accessMode !== previousMode;
      const revokedShareLinkIds: string[] = [];

      if (modeChanged) {
        // Switching INHERIT -> RESTRICTED automatically revokes active share links
        // so links cannot silently reactivate later if switched back to INHERIT.
        if (updated.accessMode === "RESTRICTED") {
          const activeLinks = await tx.shareLink.findMany({
            where: { boardId: updated.id, revokedAt: null },
            select: { id: true },
          });
          if (activeLinks.length > 0) {
            const now = new Date();
            await tx.shareLink.updateMany({
              where: { id: { in: activeLinks.map((l) => l.id) } },
              data: { revokedAt: now },
            });
            for (const link of activeLinks) {
              revokedShareLinkIds.push(link.id);
              await this.activityService?.record(
                {
                  workspaceId: updated.workspaceId,
                  boardId: updated.id,
                  actorId: userId,
                  type: "SHARE_LINK_REVOKED",
                  entityType: "share_link",
                  entityId: link.id,
                  metadata: { reason: "board_restricted" },
                },
                tx,
              );
            }
          }
        }

        await this.activityService?.record(
          {
            workspaceId: updated.workspaceId,
            boardId: updated.id,
            actorId: userId,
            type: "BOARD_ACCESS_MODE_CHANGED",
            entityType: "board",
            entityId: updated.id,
            metadata: {
              previousAccessMode: previousMode,
              nextAccessMode: updated.accessMode,
              revokedShareLinkCount: revokedShareLinkIds.length,
            },
          },
          tx,
        );

        // Notify workspace members and explicit grant holders of sharing change.
        const [wsMembers, grants] = await Promise.all([
          tx.workspaceMembership.findMany({
            where: { workspaceId: updated.workspaceId },
            select: { userId: true },
          }),
          tx.boardAccessGrant.findMany({
            where: { boardId: updated.id },
            select: { userId: true },
          }),
        ]);
        const recipients = new Set<string>([
          ...wsMembers.map((m) => m.userId),
          ...grants.map((g) => g.userId),
        ]);
        recipients.delete(userId);
        if (recipients.size > 0) {
          notifiedUserIds = Array.from(recipients);
          await this.notificationService?.createMany(
            notifiedUserIds.map((recipientId) => ({
              userId: recipientId,
              actorId: userId,
              type: "BOARD_SHARING_CHANGED" as const,
              workspaceId: updated.workspaceId,
              boardId: updated.id,
              title: `Board sharing updated: "${updated.title}"`,
              body: `Access mode changed from ${previousMode} to ${updated.accessMode}.`,
              metadata: {
                previousAccessMode: previousMode,
                nextAccessMode: updated.accessMode,
              },
            })),
            tx,
          );
        }
      } else if (input.title !== undefined || input.description !== undefined) {
        await this.activityService?.record(
          {
            workspaceId: updated.workspaceId,
            boardId: updated.id,
            actorId: userId,
            type: "BOARD_UPDATED",
            entityType: "board",
            entityId: updated.id,
            metadata: { title: updated.title },
          },
          tx,
        );
      }

      return { updated, modeChanged, revokedShareLinkIds, notifiedUserIds };
    });

    await this.emitNotificationsChanged(result.notifiedUserIds);

    const occurredAt = new Date().toISOString();
    if (result.revokedShareLinkIds.length > 0) {
      await Promise.all(
        result.revokedShareLinkIds.map((shareLinkId) =>
          this.revocationNotifier.notify({
            type: "share_link_revoked",
            workspaceId: result.updated.workspaceId,
            boardId: result.updated.id,
            shareLinkId,
            occurredAt,
          }),
        ),
      );
    }

    if (result.modeChanged) {
      await this.revocationNotifier.notify({
        type: "board_access_mode_changed",
        workspaceId: result.updated.workspaceId,
        boardId: result.updated.id,
        accessMode: result.updated.accessMode,
        occurredAt,
      });
    }

    return toBoardSummary(result.updated);
  }

  async updateBoardAccess(
    userId: string,
    boardId: string,
    input: UpdateBoardAccessRequest,
  ): Promise<BoardSummary> {
    return this.updateBoard(userId, boardId, { accessMode: input.accessMode });
  }

  async duplicateBoard(
    userId: string,
    boardId: string,
    input: DuplicateBoardRequest = {},
  ): Promise<BoardSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.duplicate");
    const targetWorkspaceId = input.workspaceId ?? context.board.workspaceId;

    if (targetWorkspaceId !== context.board.workspaceId) {
      await this.authz.requireWorkspacePermission(
        userId,
        targetWorkspaceId,
        "workspace.manage_boards",
      );
    }

    const duplicateTitle = (input.title?.trim() || `${context.board.title} (Copy)`).slice(0, 160);

    const duplicated = await this.prisma.$transaction(async (tx) => {
      const created = await tx.board.create({
        data: {
          workspaceId: targetWorkspaceId,
          title: duplicateTitle,
          description: context.board.description,
          accessMode: context.board.accessMode,
          createdById: userId,
        },
        select: BOARD_SELECT,
      });

      await this.boardDocumentService.duplicateForBoard(boardId, created.id, userId, tx);
      await this.activityService?.record(
        {
          workspaceId: targetWorkspaceId,
          boardId: created.id,
          actorId: userId,
          type: "BOARD_CREATED",
          entityType: "board",
          entityId: created.id,
          metadata: { title: created.title, duplicatedFromBoardId: boardId },
        },
        tx,
      );
      return created;
    });

    return toBoardSummary(duplicated);
  }

  async moveBoard(
    userId: string,
    boardId: string,
    targetWorkspaceId: string,
  ): Promise<BoardSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.update");
    if (context.board.workspaceId === targetWorkspaceId) {
      return toBoardSummary(context.board);
    }

    await this.authz.requireWorkspacePermission(
      userId,
      targetWorkspaceId,
      "workspace.manage_boards",
    );

    const previousWorkspaceId = context.board.workspaceId;
    const updated = await this.prisma.$transaction(async (tx) => {
      const moved = await tx.board.update({
        where: { id: boardId },
        data: { workspaceId: targetWorkspaceId },
        select: BOARD_SELECT,
      });
      await this.activityService?.record(
        {
          workspaceId: targetWorkspaceId,
          boardId,
          actorId: userId,
          type: "BOARD_MOVED",
          entityType: "board",
          entityId: boardId,
          metadata: { previousWorkspaceId, targetWorkspaceId },
        },
        tx,
      );
      return moved;
    });

    await this.revocationNotifier.notify({
      type: "board_moved",
      previousWorkspaceId,
      workspaceId: targetWorkspaceId,
      boardId,
      occurredAt: new Date().toISOString(),
    });

    return toBoardSummary(updated);
  }

  async archiveBoard(userId: string, boardId: string): Promise<BoardSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.update");
    if (context.board.archivedAt !== null) {
      return toBoardSummary(context.board);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.board.update({
        where: { id: boardId },
        data: { archivedAt: new Date() },
        select: BOARD_SELECT,
      });
      await this.activityService?.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: "BOARD_ARCHIVED",
          entityType: "board",
          entityId: boardId,
        },
        tx,
      );
      return next;
    });

    await this.revocationNotifier.notify({
      type: "board_archive_changed",
      workspaceId: context.board.workspaceId,
      boardId,
      isArchived: true,
      occurredAt: new Date().toISOString(),
    });

    return toBoardSummary(updated);
  }

  async restoreBoard(userId: string, boardId: string): Promise<BoardSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.update");
    if (context.board.archivedAt === null) {
      return toBoardSummary(context.board);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.board.update({
        where: { id: boardId },
        data: { archivedAt: null },
        select: BOARD_SELECT,
      });
      await this.activityService?.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: "BOARD_RESTORED",
          entityType: "board",
          entityId: boardId,
        },
        tx,
      );
      return next;
    });

    await this.revocationNotifier.notify({
      type: "board_archive_changed",
      workspaceId: context.board.workspaceId,
      boardId,
      isArchived: false,
      occurredAt: new Date().toISOString(),
    });

    return toBoardSummary(updated);
  }

  async deleteBoard(userId: string, boardId: string): Promise<void> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "board.delete");
    await this.prisma.$transaction(async (tx) => {
      await tx.board.update({
        where: { id: boardId },
        data: { deletedAt: new Date() },
      });
      await this.activityService?.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: "BOARD_DELETED",
          entityType: "board",
          entityId: boardId,
        },
        tx,
      );
    });

    await this.revocationNotifier.notify({
      type: "board_deleted",
      workspaceId: context.board.workspaceId,
      boardId,
      occurredAt: new Date().toISOString(),
    });
  }

  async listGrants(
    userId: string,
    boardId: string,
    pagination: PaginationQuery = DEFAULT_PAGINATION,
  ): Promise<{ grants: BoardGrantSummary[]; pagination: PaginationMeta }> {
    const context = await this.authz.loadBoardAccessContext(userId, boardId);
    const canView =
      this.authz.evaluateBoardFromContext(userId, context, "board.share").allowed ||
      this.authz.evaluateBoardFromContext(userId, context, "member.assign_role").allowed;

    if (!canView) {
      throw new ForbiddenError(
        "Missing permission to inspect board access grants",
        "MISSING_PERMISSION",
      );
    }

    const { skip, take } = toSkipTake(pagination);
    const [grants, total] = await Promise.all([
      this.prisma.boardAccessGrant.findMany({
        where: { boardId },
        orderBy: { createdAt: "asc" },
        skip,
        take,
        select: {
          id: true,
          boardId: true,
          userId: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: {
              id: true,
              email: true,
              displayName: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          roles: {
            select: {
              role: {
                select: { code: true },
              },
            },
          },
        },
      }),
      this.prisma.boardAccessGrant.count({ where: { boardId } }),
    ]);

    const userIds = grants.map((g) => g.userId);
    const wsMembers =
      userIds.length > 0
        ? await this.prisma.workspaceMembership.findMany({
            where: {
              workspaceId: context.board.workspaceId,
              userId: { in: userIds },
            },
            select: { userId: true },
          })
        : [];
    const memberSet = new Set(wsMembers.map((m) => m.userId));

    return {
      grants: grants.map((grant) => ({
        id: grant.id,
        boardId: grant.boardId,
        user: toPublicUser(grant.user),
        roleCodes: grant.roles.map((r) => BoardRoleSchema.parse(r.role.code)).sort(),
        isWorkspaceMember: memberSet.has(grant.userId),
        createdAt: grant.createdAt.toISOString(),
        updatedAt: grant.updatedAt.toISOString(),
      })),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async createGrant(
    actorUserId: string,
    boardId: string,
    input: CreateBoardGrantRequest,
  ): Promise<BoardGrantSummary> {
    const context = await this.authz.loadBoardAccessContext(actorUserId, boardId);
    const inviteDecision = this.authz.evaluateBoardFromContext(
      actorUserId,
      context,
      "member.invite",
    );
    const assignDecision = this.authz.evaluateBoardFromContext(
      actorUserId,
      context,
      "member.assign_role",
    );
    if (!inviteDecision.allowed || !assignDecision.allowed) {
      throw new ForbiddenError(
        "Missing permission to grant board access",
        inviteDecision.allowed ? assignDecision.reason : inviteDecision.reason,
      );
    }

    const targetUser = await this.prisma.user.findUnique({
      where: input.userId ? { id: input.userId } : { email: input.email },
      select: {
        id: true,
        email: true,
        displayName: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!targetUser) {
      throw new NotFoundError("Target user not found", "USER_NOT_FOUND");
    }

    const existing = await this.prisma.boardAccessGrant.findUnique({
      where: { boardId_userId: { boardId, userId: targetUser.id } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictError("User already has an access grant on this board", "GRANT_EXISTS");
    }

    const roleRecords = await this.resolveBoardRoleIds(input.roleCodes);

    const created = await this.prisma.$transaction(async (tx) => {
      const grant = await tx.boardAccessGrant.create({
        data: {
          boardId,
          userId: targetUser.id,
          grantedById: actorUserId,
        },
        select: {
          id: true,
          boardId: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      await tx.boardAccessGrantRole.createMany({
        data: roleRecords.map((role) => ({
          boardAccessGrantId: grant.id,
          roleId: role.id,
          roleScope: "BOARD" as const,
          assignedById: actorUserId,
        })),
      });

      await this.activityService?.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: actorUserId,
          targetUserId: targetUser.id,
          type: "BOARD_GRANT_CREATED",
          entityType: "board_grant",
          entityId: grant.id,
          metadata: { roleCodes: [...input.roleCodes].sort() },
        },
        tx,
      );

      if (targetUser.id !== actorUserId) {
        await this.notificationService?.create(
          {
            userId: targetUser.id,
            actorId: actorUserId,
            type: "BOARD_ACCESS_GRANTED",
            workspaceId: context.board.workspaceId,
            boardId,
            title: `Access granted to "${context.board.title}"`,
            body: `You were granted role(s): ${[...input.roleCodes].sort().join(", ")}.`,
            metadata: { roleCodes: [...input.roleCodes].sort() },
          },
          tx,
        );
      }

      return grant;
    });

    if (targetUser.id !== actorUserId) {
      await this.emitNotificationsChanged([targetUser.id]);
    }

    const isWorkspaceMember =
      (await this.prisma.workspaceMembership.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: context.board.workspaceId,
            userId: targetUser.id,
          },
        },
        select: { id: true },
      })) !== null;

    await this.revocationNotifier.notify({
      type: "role_assignment_changed",
      scope: "BOARD",
      workspaceId: context.board.workspaceId,
      boardId,
      userId: targetUser.id,
      occurredAt: new Date().toISOString(),
    });

    return {
      id: created.id,
      boardId: created.boardId,
      user: toPublicUser(targetUser),
      roleCodes: [...input.roleCodes].sort(),
      isWorkspaceMember,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  async updateGrantRoles(
    actorUserId: string,
    boardId: string,
    grantId: string,
    input: UpdateBoardGrantRolesRequest,
  ): Promise<BoardGrantSummary> {
    const { context } = await this.authz.requireBoardPermission(
      actorUserId,
      boardId,
      "member.assign_role",
    );

    const target = await this.prisma.boardAccessGrant.findFirst({
      where: { id: grantId, boardId },
      select: {
        id: true,
        boardId: true,
        userId: true,
        createdAt: true,
        user: {
          select: {
            id: true,
            email: true,
            displayName: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!target) {
      throw new NotFoundError("Board access grant not found", "GRANT_NOT_FOUND");
    }

    const nextRoleRecords = await this.resolveBoardRoleIds(input.roleCodes);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.boardAccessGrantRole.deleteMany({
        where: { boardAccessGrantId: target.id },
      });
      await tx.boardAccessGrantRole.createMany({
        data: nextRoleRecords.map((role) => ({
          boardAccessGrantId: target.id,
          roleId: role.id,
          roleScope: "BOARD" as const,
          assignedById: actorUserId,
        })),
      });

      await this.activityService?.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: actorUserId,
          targetUserId: target.userId,
          type: "BOARD_GRANT_ROLES_CHANGED",
          entityType: "board_grant",
          entityId: target.id,
          metadata: { nextRoles: [...input.roleCodes].sort() },
        },
        tx,
      );

      if (target.userId !== actorUserId) {
        await this.notificationService?.create(
          {
            userId: target.userId,
            actorId: actorUserId,
            type: "ROLE_CHANGED",
            workspaceId: context.board.workspaceId,
            boardId,
            title: `Board roles updated on "${context.board.title}"`,
            body: `Your board roles are now: ${[...input.roleCodes].sort().join(", ")}.`,
            metadata: { nextRoles: [...input.roleCodes].sort() },
          },
          tx,
        );
      }

      return tx.boardAccessGrant.update({
        where: { id: target.id },
        data: { updatedAt: new Date() },
        select: { updatedAt: true },
      });
    });

    if (target.userId !== actorUserId) {
      await this.emitNotificationsChanged([target.userId]);
    }

    const isWorkspaceMember =
      (await this.prisma.workspaceMembership.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: context.board.workspaceId,
            userId: target.userId,
          },
        },
        select: { id: true },
      })) !== null;

    await this.revocationNotifier.notify({
      type: "role_assignment_changed",
      scope: "BOARD",
      workspaceId: context.board.workspaceId,
      boardId,
      userId: target.userId,
      occurredAt: new Date().toISOString(),
    });

    return {
      id: target.id,
      boardId: target.boardId,
      user: toPublicUser(target.user),
      roleCodes: [...input.roleCodes].sort(),
      isWorkspaceMember,
      createdAt: target.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  /**
   * Incrementally assigns one or more BOARD roles to an existing board grant.
   */
  async addGrantRoles(
    actorUserId: string,
    boardId: string,
    grantId: string,
    roleCodesToAdd: readonly BoardRole[],
  ): Promise<BoardGrantSummary> {
    await this.authz.requireBoardPermission(actorUserId, boardId, "member.assign_role");

    const target = await this.prisma.boardAccessGrant.findFirst({
      where: { id: grantId, boardId },
      select: {
        id: true,
        roles: { select: { role: { select: { code: true } } } },
      },
    });
    if (!target) {
      throw new NotFoundError("Board access grant not found", "GRANT_NOT_FOUND");
    }

    const currentRoles = target.roles.map((r) => BoardRoleSchema.parse(r.role.code));
    const nextRoles = Array.from(new Set([...currentRoles, ...roleCodesToAdd]));
    return this.updateGrantRoles(actorUserId, boardId, grantId, { roleCodes: nextRoles });
  }

  /**
   * Removes a single BOARD role from an existing grant (cannot remove last role).
   */
  async removeGrantRole(
    actorUserId: string,
    boardId: string,
    grantId: string,
    roleCodeToRemove: BoardRole,
  ): Promise<BoardGrantSummary> {
    await this.authz.requireBoardPermission(actorUserId, boardId, "member.assign_role");

    const target = await this.prisma.boardAccessGrant.findFirst({
      where: { id: grantId, boardId },
      select: {
        id: true,
        roles: { select: { role: { select: { code: true } } } },
      },
    });
    if (!target) {
      throw new NotFoundError("Board access grant not found", "GRANT_NOT_FOUND");
    }

    const currentRoles = target.roles.map((r) => BoardRoleSchema.parse(r.role.code));
    if (!currentRoles.includes(roleCodeToRemove)) {
      throw new NotFoundError("Role is not assigned to this board grant", "ROLE_NOT_ASSIGNED");
    }

    const nextRoles = currentRoles.filter((role) => role !== roleCodeToRemove);
    if (nextRoles.length === 0) {
      throw new BadRequestError(
        "Cannot remove the last role from a board grant. Revoke the grant instead.",
        "CANNOT_REMOVE_LAST_ROLE",
      );
    }

    return this.updateGrantRoles(actorUserId, boardId, grantId, { roleCodes: nextRoles });
  }

  async removeGrant(actorUserId: string, boardId: string, grantId: string): Promise<void> {
    const { context } = await this.authz.requireBoardPermission(
      actorUserId,
      boardId,
      "member.remove",
    );

    const target = await this.prisma.boardAccessGrant.findFirst({
      where: { id: grantId, boardId },
      select: { id: true, userId: true },
    });

    if (!target) {
      throw new NotFoundError("Board access grant not found", "GRANT_NOT_FOUND");
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.boardAccessGrant.delete({ where: { id: target.id } });
      await this.activityService?.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: actorUserId,
          targetUserId: target.userId,
          type: "BOARD_GRANT_REVOKED",
          entityType: "board_grant",
          entityId: target.id,
        },
        tx,
      );
      if (target.userId !== actorUserId) {
        await this.notificationService?.create(
          {
            userId: target.userId,
            actorId: actorUserId,
            type: "BOARD_ACCESS_REVOKED",
            workspaceId: context.board.workspaceId,
            boardId,
            title: `Access revoked for "${context.board.title}"`,
            body: "Your explicit access grant to this board was removed.",
          },
          tx,
        );
      }
    });

    if (target.userId !== actorUserId) {
      await this.emitNotificationsChanged([target.userId]);
    }

    await this.revocationNotifier.notify({
      type: "board_grant_removed",
      workspaceId: context.board.workspaceId,
      boardId,
      userId: target.userId,
      occurredAt: new Date().toISOString(),
    });
  }

  // ---- Share links ----

  async listShareLinks(
    actorUserId: string,
    boardId: string,
    pagination: PaginationQuery = DEFAULT_PAGINATION,
  ): Promise<{ shareLinks: ShareLinkSummary[]; pagination: PaginationMeta }> {
    await this.authz.requireBoardPermission(actorUserId, boardId, "board.share");
    const { skip, take } = toSkipTake(pagination);

    const [rows, total] = await Promise.all([
      this.prisma.shareLink.findMany({
        where: { boardId },
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: {
          id: true,
          boardId: true,
          expiresAt: true,
          maxUses: true,
          useCount: true,
          revokedAt: true,
          createdAt: true,
          updatedAt: true,
          role: { select: { code: true } },
        },
      }),
      this.prisma.shareLink.count({ where: { boardId } }),
    ]);

    return {
      shareLinks: rows.map(toShareLinkSummary),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async createShareLink(
    actorUserId: string,
    boardId: string,
    input: CreateShareLinkRequest,
  ): Promise<CreatedShareLinkResponse> {
    const { context } = await this.authz.requireBoardPermission(
      actorUserId,
      boardId,
      "board.share",
    );
    const effectiveRole: BoardRole = input.readOnly ? "VIEWER" : input.roleCode;
    const [roleRecord] = await this.resolveBoardRoleIds([effectiveRole]);
    if (!roleRecord) {
      throw new BadRequestError("Invalid board role for share link", "INVALID_ROLE");
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawToken);
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;

    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      throw new BadRequestError("Share link expiry must be in the future", "INVALID_EXPIRY");
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const link = await tx.shareLink.create({
        data: {
          boardId,
          roleId: roleRecord.id,
          roleScope: "BOARD",
          tokenHash,
          createdById: actorUserId,
          expiresAt,
          maxUses: input.maxUses ?? null,
        },
        select: {
          id: true,
          boardId: true,
          expiresAt: true,
          maxUses: true,
          useCount: true,
          revokedAt: true,
          createdAt: true,
          updatedAt: true,
          role: { select: { code: true } },
        },
      });

      await this.activityService?.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: actorUserId,
          type: "SHARE_LINK_CREATED",
          entityType: "share_link",
          entityId: link.id,
          metadata: {
            roleCode: effectiveRole,
            isReadOnly: effectiveRole === "VIEWER",
            expiresAt: expiresAt ? expiresAt.toISOString() : null,
            maxUses: input.maxUses ?? null,
          },
        },
        tx,
      );

      return link;
    });

    return {
      shareLink: toShareLinkSummary(created),
      token: rawToken,
    };
  }

  /**
   * Resolves a raw share-link token, enforces revocation, expiry, maxUses, and
   * strict INHERIT-only policy (NEVER bypasses RESTRICTED boards), atomically
   * increments useCount, and mints a short-lived board-scoped share-link JWT.
   */
  async resolveShareLink(rawToken: string): Promise<ResolvedShareLinkResponse> {
    if (!this.config) {
      throw new Error("BoardService requires ApiConfig to issue share-link access tokens.");
    }

    const tokenHash = hashOpaqueToken(rawToken);
    const link = await this.prisma.shareLink.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        boardId: true,
        expiresAt: true,
        maxUses: true,
        useCount: true,
        revokedAt: true,
        createdAt: true,
        updatedAt: true,
        role: { select: { code: true } },
        board: {
          select: {
            ...BOARD_SELECT,
            deletedAt: true,
            workspace: { select: { deletedAt: true } },
          },
        },
      },
    });

    if (!link || link.board.deletedAt !== null || link.board.workspace.deletedAt !== null) {
      throw new NotFoundError("Share link not found", "SHARE_LINK_NOT_FOUND");
    }

    if (link.revokedAt !== null) {
      throw new ForbiddenError("Share link has been revoked", "SHARE_LINK_REVOKED");
    }

    const now = new Date();
    if (link.expiresAt && link.expiresAt.getTime() <= now.getTime()) {
      throw new ForbiddenError("Share link has expired", "SHARE_LINK_EXPIRED");
    }

    if (link.board.accessMode !== "INHERIT") {
      throw new ForbiddenError(
        "Share links cannot bypass restricted board access",
        "RESTRICTED_BOARD_NO_GRANT",
      );
    }

    // Atomic conditional increment guarantees maxUses is never exceeded under concurrency.
    const updatedRows = await this.prisma.$queryRaw<{ useCount: number; updatedAt: Date }[]>`
      UPDATE "share_links"
      SET "useCount" = "useCount" + 1, "updatedAt" = NOW()
      WHERE "id" = ${link.id}
        AND "revokedAt" IS NULL
        AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
        AND ("maxUses" IS NULL OR "useCount" < "maxUses")
      RETURNING "useCount", "updatedAt"
    `;

    const updated = updatedRows[0];
    if (!updated) {
      throw new ForbiddenError(
        "Share link usage limit reached or link is no longer valid",
        "SHARE_LINK_EXHAUSTED",
      );
    }

    const shareCtx = await this.authz.loadShareLinkAccessContext(link.id, link.boardId);
    if (!shareCtx) {
      throw new ForbiddenError("Share link is no longer valid", "SHARE_LINK_INVALID");
    }
    const decision = this.authz.evaluateShareLinkAccess(shareCtx, "board.read");
    if (!decision.allowed) {
      throw new ForbiddenError("Share link access denied", decision.reason);
    }

    const defaultTtlSeconds = Math.max(this.config.accessTokenTtlSeconds, 3600);
    const remainingSeconds = link.expiresAt
      ? Math.max(1, Math.floor((link.expiresAt.getTime() - now.getTime()) / 1000))
      : defaultTtlSeconds;
    const ttlSeconds = Math.min(defaultTtlSeconds, remainingSeconds);

    const signed = await signShareLinkToken({
      shareLinkId: link.id,
      boardId: link.boardId,
      secret: this.config.jwtSecret,
      expiresInSeconds: ttlSeconds,
      issuer: this.config.jwtIssuer,
      audience: this.config.jwtAudience,
    });

    const roleCode = BoardRoleSchema.parse(link.role.code);
    return {
      shareLink: toShareLinkSummary({
        ...link,
        useCount: updated.useCount,
        updatedAt: updated.updatedAt,
      }),
      board: toBoardSummary(link.board),
      roleCode,
      isReadOnly: roleCode === "VIEWER",
      effectivePermissions: Array.from(decision.effectivePermissions).sort(),
      accessToken: signed.token,
      accessTokenExpiresIn: signed.expiresInSeconds,
      expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
    };
  }

  async revokeShareLink(
    actorUserId: string,
    boardId: string,
    shareLinkId: string,
  ): Promise<void> {
    const { context } = await this.authz.requireBoardPermission(
      actorUserId,
      boardId,
      "board.share",
    );

    const target = await this.prisma.shareLink.findFirst({
      where: { id: shareLinkId, boardId },
      select: { id: true, revokedAt: true },
    });
    if (!target) {
      throw new NotFoundError("Share link not found", "SHARE_LINK_NOT_FOUND");
    }
    if (target.revokedAt !== null) {
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.shareLink.update({
        where: { id: target.id },
        data: { revokedAt: new Date() },
      });
      await this.activityService?.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: actorUserId,
          type: "SHARE_LINK_REVOKED",
          entityType: "share_link",
          entityId: target.id,
        },
        tx,
      );
    });

    await this.revocationNotifier.notify({
      type: "share_link_revoked",
      workspaceId: context.board.workspaceId,
      boardId,
      shareLinkId: target.id,
      occurredAt: new Date().toISOString(),
    });
  }
}
