import type { Prisma, PrismaClient } from "@mirro/database";
import { RESTRICTED_BOARD_ADMIN_ROLES } from "@mirro/permissions";
import type {
  ActivityEventSummary,
  ActivityEventType,
  ActivityListQuery,
  PaginationMeta,
  WorkspaceRole,
} from "@mirro/shared";
import { DEFAULT_PAGE, DEFAULT_PAGE_LIMIT } from "@mirro/shared";
import { buildPaginationMeta, toSkipTake } from "../lib/pagination.js";
import { toActivityEventSummary } from "../lib/serializers.js";
import type { AuthorizationService } from "./authorization.service.js";
import type { DbClient } from "./board-document.persistence.js";

const RESTRICTED_ADMIN_SET = new Set<WorkspaceRole>(RESTRICTED_BOARD_ADMIN_ROLES);

export interface RecordActivityInput {
  workspaceId: string;
  boardId?: string | null;
  actorId?: string | null;
  targetUserId?: string | null;
  type: ActivityEventType;
  entityType?: string | null;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
}

const ACTIVITY_SELECT = {
  id: true,
  workspaceId: true,
  boardId: true,
  type: true,
  entityType: true,
  entityId: true,
  metadata: true,
  createdAt: true,
  actor: { select: { id: true, displayName: true } },
  targetUser: { select: { id: true, displayName: true } },
} as const;

const DEFAULT_ACTIVITY_QUERY: ActivityListQuery = {
  page: DEFAULT_PAGE,
  limit: DEFAULT_PAGE_LIMIT,
};

/**
 * Persistent workspace and board activity log, separate from transient WS presence.
 */
export class ActivityService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly authz: AuthorizationService,
  ) {}

  async record(input: RecordActivityInput, tx?: DbClient): Promise<void> {
    const db = tx ?? this.prisma;
    await db.activityEvent.create({
      data: {
        workspaceId: input.workspaceId,
        boardId: input.boardId ?? null,
        actorId: input.actorId ?? null,
        targetUserId: input.targetUserId ?? null,
        type: input.type,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        ...(input.metadata !== undefined && input.metadata !== null
          ? { metadata: input.metadata as Prisma.InputJsonValue }
          : {}),
      },
    });
  }

  /**
   * Lists workspace activity while hiding events tied to RESTRICTED boards
   * that the caller cannot read (prevents metadata leaks to non-admin members).
   */
  async listWorkspaceActivity(
    userId: string,
    workspaceId: string,
    query: ActivityListQuery = DEFAULT_ACTIVITY_QUERY,
  ): Promise<{ events: ActivityEventSummary[]; pagination: PaginationMeta }> {
    const { membership } = await this.authz.requireWorkspacePermission(
      userId,
      workspaceId,
      "workspace.read",
    );

    const isAdmin = membership.roleCodes.some((role) => RESTRICTED_ADMIN_SET.has(role));
    const where: Prisma.ActivityEventWhereInput = {
      workspaceId,
      ...(query.type ? { type: query.type } : {}),
    };

    if (!isAdmin) {
      where.OR = [
        { boardId: null },
        { board: { accessMode: "INHERIT", deletedAt: null } },
        { board: { accessGrants: { some: { userId } }, deletedAt: null } },
      ];
    }

    const { skip, take } = toSkipTake(query);
    const [rows, total] = await Promise.all([
      this.prisma.activityEvent.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take,
        select: ACTIVITY_SELECT,
      }),
      this.prisma.activityEvent.count({ where }),
    ]);

    return {
      events: rows.map(toActivityEventSummary),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async listBoardActivity(
    userId: string,
    boardId: string,
    query: ActivityListQuery = DEFAULT_ACTIVITY_QUERY,
  ): Promise<{ events: ActivityEventSummary[]; pagination: PaginationMeta }> {
    await this.authz.requireBoardPermission(userId, boardId, "board.read");

    const where: Prisma.ActivityEventWhereInput = {
      boardId,
      ...(query.type ? { type: query.type } : {}),
    };

    const { skip, take } = toSkipTake(query);
    const [rows, total] = await Promise.all([
      this.prisma.activityEvent.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take,
        select: ACTIVITY_SELECT,
      }),
      this.prisma.activityEvent.count({ where }),
    ]);

    return {
      events: rows.map(toActivityEventSummary),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }
}
