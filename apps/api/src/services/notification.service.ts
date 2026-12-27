import type { Prisma, PrismaClient } from "@mirro/database";
import type {
  NotificationListQuery,
  NotificationSummary,
  NotificationType,
  PaginationMeta,
} from "@mirro/shared";
import { DEFAULT_PAGE, DEFAULT_PAGE_LIMIT } from "@mirro/shared";
import { NotFoundError } from "../lib/errors.js";
import { buildPaginationMeta, toSkipTake } from "../lib/pagination.js";
import { toNotificationSummary } from "../lib/serializers.js";
import type { DbClient } from "./board-document.persistence.js";

export interface CreateNotificationInput {
  userId: string;
  actorId?: string | null;
  type: NotificationType;
  workspaceId?: string | null;
  boardId?: string | null;
  commentId?: string | null;
  invitationId?: string | null;
  title: string;
  body: string;
  metadata?: Record<string, unknown> | null;
}

const NOTIFICATION_SELECT = {
  id: true,
  type: true,
  workspaceId: true,
  boardId: true,
  commentId: true,
  invitationId: true,
  title: true,
  body: true,
  metadata: true,
  readAt: true,
  createdAt: true,
  actor: { select: { id: true, displayName: true } },
} as const;

const DEFAULT_NOTIFICATION_QUERY: NotificationListQuery = {
  page: DEFAULT_PAGE,
  limit: DEFAULT_PAGE_LIMIT,
  unreadOnly: "false",
};

/**
 * Post-commit hook invoked after persistent notifications are written to
 * PostgreSQL so live WebSocket sessions for the affected recipients can
 * refresh their unread badge immediately.
 */
export interface UserNotificationNotifier {
  notifyUsers(userIds: readonly string[]): Promise<void>;
}

/**
 * Persistent user notification service, strictly separate from transient WS presence.
 * Callers must never place raw tokens, password hashes, or secrets in `metadata`.
 */
export class NotificationService {
  constructor(private readonly prisma: PrismaClient) {}

  async create(input: CreateNotificationInput, tx?: DbClient): Promise<void> {
    const db = tx ?? this.prisma;
    await db.notification.create({
      data: {
        userId: input.userId,
        actorId: input.actorId ?? null,
        type: input.type,
        workspaceId: input.workspaceId ?? null,
        boardId: input.boardId ?? null,
        commentId: input.commentId ?? null,
        invitationId: input.invitationId ?? null,
        title: input.title,
        body: input.body,
        ...(input.metadata !== undefined && input.metadata !== null
          ? { metadata: input.metadata as Prisma.InputJsonValue }
          : {}),
      },
    });
  }

  async createMany(inputs: readonly CreateNotificationInput[], tx?: DbClient): Promise<void> {
    if (inputs.length === 0) {
      return;
    }
    const db = tx ?? this.prisma;
    await db.notification.createMany({
      data: inputs.map((input) => ({
        userId: input.userId,
        actorId: input.actorId ?? null,
        type: input.type,
        workspaceId: input.workspaceId ?? null,
        boardId: input.boardId ?? null,
        commentId: input.commentId ?? null,
        invitationId: input.invitationId ?? null,
        title: input.title,
        body: input.body,
        ...(input.metadata !== undefined && input.metadata !== null
          ? { metadata: input.metadata as Prisma.InputJsonValue }
          : {}),
      })),
    });
  }

  async listForUser(
    userId: string,
    query: NotificationListQuery = DEFAULT_NOTIFICATION_QUERY,
  ): Promise<{
    notifications: NotificationSummary[];
    unreadCount: number;
    pagination: PaginationMeta;
  }> {
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(query.unreadOnly === "true" ? { readAt: null } : {}),
    };

    const { skip, take } = toSkipTake(query);
    const [rows, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take,
        select: NOTIFICATION_SELECT,
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);

    return {
      notifications: rows.map(toNotificationSummary),
      unreadCount,
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async markRead(userId: string, notificationId: string): Promise<NotificationSummary> {
    const existing = await this.prisma.notification.findFirst({
      where: { id: notificationId, userId },
      select: { id: true, readAt: true },
    });
    if (!existing) {
      throw new NotFoundError("Notification not found", "NOTIFICATION_NOT_FOUND");
    }

    const updated = await this.prisma.notification.update({
      where: { id: existing.id },
      data: existing.readAt ? {} : { readAt: new Date() },
      select: NOTIFICATION_SELECT,
    });

    return toNotificationSummary(updated);
  }

  async markAllRead(userId: string): Promise<{ markedCount: number }> {
    const result = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { markedCount: result.count };
  }
}
