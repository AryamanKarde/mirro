import type { BoardPrincipal } from "@mirro/auth";
import type { Prisma, PrismaClient } from "@mirro/database";
import type {
  CommentListQuery,
  CommentRealtimeAction,
  CommentSummary,
  CreateCommentRequest,
  PaginationMeta,
  UpdateCommentRequest,
} from "@mirro/shared";
import { DEFAULT_PAGE, DEFAULT_PAGE_LIMIT } from "@mirro/shared";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../lib/errors.js";
import { buildPaginationMeta, toSkipTake } from "../lib/pagination.js";
import { toCommentSummary } from "../lib/serializers.js";
import type { ActivityService } from "./activity.service.js";
import type { AuthorizationService, LoadedBoardAccessContext } from "./authorization.service.js";
import type { NotificationService, UserNotificationNotifier } from "./notification.service.js";

/**
 * Post-commit hook invoked after relational comment mutations commit so
 * connected board rooms (and peer instances via Redis) refresh live.
 */
export interface BoardCommentChangeNotifier {
  onCommentsChanged(
    boardId: string,
    event: {
      action: CommentRealtimeAction;
      commentId?: string;
      parentId?: string | null;
    },
  ): Promise<void>;
}

export interface CommentServiceDeps {
  prisma: PrismaClient;
  authz: AuthorizationService;
  notificationService: NotificationService;
  activityService: ActivityService;
  commentChangeNotifier?: BoardCommentChangeNotifier;
  notificationNotifier?: UserNotificationNotifier;
}

const REPLY_SELECT = {
  id: true,
  boardId: true,
  parentId: true,
  content: true,
  editedAt: true,
  createdAt: true,
  updatedAt: true,
  author: { select: { id: true, displayName: true } },
  mentions: {
    select: {
      mentionedUser: { select: { id: true, displayName: true } },
    },
  },
} as const;

const COMMENT_SELECT = {
  ...REPLY_SELECT,
  objectId: true,
  positionX: true,
  positionY: true,
  resolvedAt: true,
  resolvedBy: { select: { id: true, displayName: true } },
  replies: {
    orderBy: { createdAt: "asc" as const },
    select: REPLY_SELECT,
  },
} as const;

const DEFAULT_COMMENT_QUERY: CommentListQuery = {
  page: DEFAULT_PAGE,
  limit: DEFAULT_PAGE_LIMIT,
  resolved: "all",
};

/**
 * Relational comments service strictly separate from the Yjs board object doc.
 * Supports threaded replies, object/position anchors, validated mentions,
 * own-comment edit/delete, and `comment.resolve`-gated resolve/reopen.
 */
export class CommentService {
  private readonly prisma: PrismaClient;
  private readonly authz: AuthorizationService;
  private readonly notificationService: NotificationService;
  private readonly activityService: ActivityService;
  private readonly commentChangeNotifier: BoardCommentChangeNotifier | undefined;
  private readonly notificationNotifier: UserNotificationNotifier | undefined;

  constructor(deps: CommentServiceDeps) {
    this.prisma = deps.prisma;
    this.authz = deps.authz;
    this.notificationService = deps.notificationService;
    this.activityService = deps.activityService;
    this.commentChangeNotifier = deps.commentChangeNotifier;
    this.notificationNotifier = deps.notificationNotifier;
  }

  private async emitCommentsChanged(
    boardId: string,
    event: {
      action: CommentRealtimeAction;
      commentId?: string;
      parentId?: string | null;
    },
  ): Promise<void> {
    if (!this.commentChangeNotifier) {
      return;
    }
    try {
      await this.commentChangeNotifier.onCommentsChanged(boardId, event);
    } catch {
      // Realtime fan-out failures must not fail an already-committed DB write.
    }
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

  private assertNotArchived(context: LoadedBoardAccessContext): void {
    if (context.board.archivedAt !== null) {
      throw new ConflictError(
        "Archived boards are read-only. Restore the board before modifying comments.",
        "BOARD_ARCHIVED",
      );
    }
  }

  private async validateMentionTargets(
    boardId: string,
    mentionedUserIds: readonly string[],
  ): Promise<string[]> {
    const uniqueIds = Array.from(new Set(mentionedUserIds));
    if (uniqueIds.length === 0) {
      return [];
    }

    const users = await this.prisma.user.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true },
    });
    if (users.length !== uniqueIds.length) {
      throw new BadRequestError("One or more mentioned users do not exist", "INVALID_MENTION_TARGET");
    }

    // Ensure every mentioned user actually has board.read access so outsiders
    // cannot be probed or receive notifications about inaccessible/RESTRICTED boards.
    for (const targetUserId of uniqueIds) {
      const ctx = await this.authz.loadBoardAccessContext(targetUserId, boardId);
      const decision = this.authz.evaluateBoardFromContext(targetUserId, ctx, "board.read");
      if (!decision.allowed) {
        throw new BadRequestError(
          "Cannot mention users who do not have access to this board",
          "INVALID_MENTION_TARGET",
        );
      }
    }

    return uniqueIds;
  }

  async listComments(
    principal: BoardPrincipal,
    boardId: string,
    query: CommentListQuery = DEFAULT_COMMENT_QUERY,
  ): Promise<{ comments: CommentSummary[]; pagination: PaginationMeta }> {
    await this.authz.requireBoardPrincipalPermission(principal, boardId, "board.read");

    const where: Prisma.CommentWhereInput = {
      boardId,
      parentId: null,
      ...(query.objectId ? { objectId: query.objectId } : {}),
      ...(query.resolved === "true"
        ? { resolvedAt: { not: null } }
        : query.resolved === "false"
          ? { resolvedAt: null }
          : {}),
    };

    const { skip, take } = toSkipTake(query);
    const [rows, total] = await Promise.all([
      this.prisma.comment.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take,
        select: COMMENT_SELECT,
      }),
      this.prisma.comment.count({ where }),
    ]);

    return {
      comments: rows.map(toCommentSummary),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async createComment(
    userId: string,
    boardId: string,
    input: CreateCommentRequest,
  ): Promise<CommentSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "comment.create");
    this.assertNotArchived(context);

    let parentComment: { id: string; parentId: string | null; authorId: string | null } | null = null;
    if (input.parentId) {
      parentComment = await this.prisma.comment.findFirst({
        where: { id: input.parentId, boardId },
        select: { id: true, parentId: true, authorId: true },
      });
      if (!parentComment) {
        throw new NotFoundError("Parent comment not found", "COMMENT_NOT_FOUND");
      }
      if (parentComment.parentId !== null) {
        throw new BadRequestError(
          "Replies must target a top-level comment",
          "INVALID_COMMENT_PARENT",
        );
      }
    }

    const validMentionIds = await this.validateMentionTargets(boardId, input.mentionedUserIds);

    const created = await this.prisma.$transaction(async (tx) => {
      const comment = await tx.comment.create({
        data: {
          boardId,
          parentId: parentComment ? parentComment.id : null,
          authorId: userId,
          content: input.content,
          objectId: parentComment ? null : (input.objectId ?? null),
          positionX: parentComment ? null : (input.position?.x ?? null),
          positionY: parentComment ? null : (input.position?.y ?? null),
        },
        select: { id: true },
      });

      if (validMentionIds.length > 0) {
        await tx.commentMention.createMany({
          data: validMentionIds.map((mentionedUserId) => ({
            commentId: comment.id,
            mentionedUserId,
          })),
        });
      }

      const isReply = parentComment !== null;
      await this.activityService.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: isReply ? "COMMENT_REPLIED" : "COMMENT_CREATED",
          entityType: "comment",
          entityId: comment.id,
          metadata: {
            parentId: parentComment?.id ?? null,
            objectId: parentComment ? null : (input.objectId ?? null),
            mentionCount: validMentionIds.length,
          },
        },
        tx,
      );

      const notificationsToSend = [];
      const snippet = input.content.slice(0, 140);

      for (const mentionedUserId of validMentionIds) {
        if (mentionedUserId === userId) {
          continue;
        }
        notificationsToSend.push({
          userId: mentionedUserId,
          actorId: userId,
          type: "COMMENT_MENTION" as const,
          workspaceId: context.board.workspaceId,
          boardId,
          commentId: comment.id,
          title: `Mentioned on "${context.board.title}"`,
          body: snippet,
          metadata: { boardId, commentId: comment.id },
        });
      }

      if (
        parentComment?.authorId &&
        parentComment.authorId !== userId &&
        !validMentionIds.includes(parentComment.authorId)
      ) {
        notificationsToSend.push({
          userId: parentComment.authorId,
          actorId: userId,
          type: "COMMENT_REPLY" as const,
          workspaceId: context.board.workspaceId,
          boardId,
          commentId: comment.id,
          title: `New reply on "${context.board.title}"`,
          body: snippet,
          metadata: { boardId, commentId: comment.id, parentId: parentComment.id },
        });
      }

      await this.notificationService.createMany(notificationsToSend, tx);

      const commentRow = await tx.comment.findUniqueOrThrow({
        where: { id: comment.id },
        select: COMMENT_SELECT,
      });
      return {
        commentRow,
        notifiedUserIds: notificationsToSend.map((n) => n.userId),
      };
    });

    await this.emitCommentsChanged(boardId, {
      action: "created",
      commentId: created.commentRow.id,
      parentId: created.commentRow.parentId,
    });
    await this.emitNotificationsChanged(created.notifiedUserIds);

    return toCommentSummary(created.commentRow);
  }

  async updateComment(
    userId: string,
    boardId: string,
    commentId: string,
    input: UpdateCommentRequest,
  ): Promise<CommentSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "comment.update");
    this.assertNotArchived(context);

    const existing = await this.prisma.comment.findFirst({
      where: { id: commentId, boardId },
      select: {
        id: true,
        authorId: true,
        mentions: { select: { mentionedUserId: true } },
      },
    });
    if (!existing) {
      throw new NotFoundError("Comment not found", "COMMENT_NOT_FOUND");
    }
    if (existing.authorId !== userId) {
      throw new ForbiddenError("You can only edit your own comments", "NOT_COMMENT_AUTHOR");
    }

    const previousMentionIds = new Set(existing.mentions.map((m) => m.mentionedUserId));
    const nextMentionIds =
      input.mentionedUserIds !== undefined
        ? await this.validateMentionTargets(boardId, input.mentionedUserIds)
        : null;

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.comment.update({
        where: { id: existing.id },
        data: {
          content: input.content,
          editedAt: new Date(),
        },
      });

      if (nextMentionIds !== null) {
        await tx.commentMention.deleteMany({ where: { commentId: existing.id } });
        if (nextMentionIds.length > 0) {
          await tx.commentMention.createMany({
            data: nextMentionIds.map((mentionedUserId) => ({
              commentId: existing.id,
              mentionedUserId,
            })),
          });
        }

        const newlyAdded = nextMentionIds.filter(
          (id) => id !== userId && !previousMentionIds.has(id),
        );
        if (newlyAdded.length > 0) {
          const snippet = input.content.slice(0, 140);
          await this.notificationService.createMany(
            newlyAdded.map((mentionedUserId) => ({
              userId: mentionedUserId,
              actorId: userId,
              type: "COMMENT_MENTION" as const,
              workspaceId: context.board.workspaceId,
              boardId,
              commentId: existing.id,
              title: `Mentioned on "${context.board.title}"`,
              body: snippet,
              metadata: { boardId, commentId: existing.id },
            })),
            tx,
          );
        }
      }

      await this.activityService.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: "COMMENT_UPDATED",
          entityType: "comment",
          entityId: existing.id,
        },
        tx,
      );

      const commentRow = await tx.comment.findUniqueOrThrow({
        where: { id: existing.id },
        select: COMMENT_SELECT,
      });
      const notifiedUserIds =
        nextMentionIds !== null
          ? nextMentionIds.filter((id) => id !== userId && !previousMentionIds.has(id))
          : [];
      return { commentRow, notifiedUserIds };
    });

    await this.emitCommentsChanged(boardId, {
      action: "updated",
      commentId: updated.commentRow.id,
      parentId: updated.commentRow.parentId,
    });
    await this.emitNotificationsChanged(updated.notifiedUserIds);

    return toCommentSummary(updated.commentRow);
  }

  async deleteComment(userId: string, boardId: string, commentId: string): Promise<void> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "comment.delete");
    this.assertNotArchived(context);

    const existing = await this.prisma.comment.findFirst({
      where: { id: commentId, boardId },
      select: { id: true, authorId: true },
    });
    if (!existing) {
      throw new NotFoundError("Comment not found", "COMMENT_NOT_FOUND");
    }
    if (existing.authorId !== userId) {
      throw new ForbiddenError("You can only delete your own comments", "NOT_COMMENT_AUTHOR");
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.comment.delete({ where: { id: existing.id } });
      await this.activityService.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: "COMMENT_DELETED",
          entityType: "comment",
          entityId: existing.id,
        },
        tx,
      );
    });

    await this.emitCommentsChanged(boardId, {
      action: "deleted",
      commentId: existing.id,
    });
  }

  async resolveComment(
    userId: string,
    boardId: string,
    commentId: string,
  ): Promise<CommentSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "comment.resolve");
    this.assertNotArchived(context);

    const existing = await this.prisma.comment.findFirst({
      where: { id: commentId, boardId },
      select: { id: true, parentId: true, resolvedAt: true },
    });
    if (!existing) {
      throw new NotFoundError("Comment not found", "COMMENT_NOT_FOUND");
    }
    if (existing.parentId !== null) {
      throw new BadRequestError("Replies cannot be resolved independently", "CANNOT_RESOLVE_REPLY");
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (!existing.resolvedAt) {
        await tx.comment.update({
          where: { id: existing.id },
          data: { resolvedAt: new Date(), resolvedById: userId },
        });
        await this.activityService.record(
          {
            workspaceId: context.board.workspaceId,
            boardId,
            actorId: userId,
            type: "COMMENT_RESOLVED",
            entityType: "comment",
            entityId: existing.id,
          },
          tx,
        );
      }
      return tx.comment.findUniqueOrThrow({
        where: { id: existing.id },
        select: COMMENT_SELECT,
      });
    });

    if (!existing.resolvedAt) {
      await this.emitCommentsChanged(boardId, {
        action: "resolved",
        commentId: updated.id,
      });
    }

    return toCommentSummary(updated);
  }

  async reopenComment(
    userId: string,
    boardId: string,
    commentId: string,
  ): Promise<CommentSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "comment.resolve");
    this.assertNotArchived(context);

    const existing = await this.prisma.comment.findFirst({
      where: { id: commentId, boardId },
      select: { id: true, parentId: true, resolvedAt: true },
    });
    if (!existing) {
      throw new NotFoundError("Comment not found", "COMMENT_NOT_FOUND");
    }
    if (existing.parentId !== null) {
      throw new BadRequestError("Replies cannot be reopened independently", "CANNOT_RESOLVE_REPLY");
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (existing.resolvedAt) {
        await tx.comment.update({
          where: { id: existing.id },
          data: { resolvedAt: null, resolvedById: null },
        });
        await this.activityService.record(
          {
            workspaceId: context.board.workspaceId,
            boardId,
            actorId: userId,
            type: "COMMENT_REOPENED",
            entityType: "comment",
            entityId: existing.id,
          },
          tx,
        );
      }
      return tx.comment.findUniqueOrThrow({
        where: { id: existing.id },
        select: COMMENT_SELECT,
      });
    });

    if (existing.resolvedAt) {
      await this.emitCommentsChanged(boardId, {
        action: "reopened",
        commentId: updated.id,
      });
    }

    return toCommentSummary(updated);
  }
}
