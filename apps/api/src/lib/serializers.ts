import type {
  ActivityEventSummary,
  ActivityEventType,
  BoardRole,
  BoardSummary,
  BoardVersionSummary,
  CommentAuthorSummary,
  CommentReplySummary,
  CommentSummary,
  InvitationStatus,
  InvitationSummary,
  NotificationSummary,
  NotificationType,
  PublicUser,
  SessionSummary,
  ShareLinkSummary,
  WorkspaceRole,
  WorkspaceSummary,
} from "@mirro/shared";
import { BoardRoleSchema } from "@mirro/shared";

export interface UserEntityLike {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SessionEntityLike {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  userAgent: string | null;
}

export interface WorkspaceEntityLike {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface BoardEntityLike {
  id: string;
  workspaceId: string;
  workspace?: { name?: string; deletedAt?: Date | null } | null;
  title: string;
  description?: string | null;
  accessMode: "INHERIT" | "RESTRICTED";
  archivedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BoardUserStateLike {
  favoritedAt: Date | null;
  lastOpenedAt: Date | null;
}

export interface ShareLinkEntityLike {
  id: string;
  boardId: string;
  role: { code: string };
  expiresAt: Date | null;
  maxUses: number | null;
  useCount: number;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BoardVersionEntityLike {
  id: string;
  boardId: string;
  version: number;
  schemaVersion: number;
  label: string | null;
  createdById: string | null;
  createdAt: Date;
}

/**
 * Strict projection ensuring sensitive columns (passwordHash, tokenHash) can never leak.
 */
export function toPublicUser(user: UserEntityLike): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

export function toSessionSummary(
  session: SessionEntityLike,
  currentSessionId: string,
): SessionSummary {
  return {
    id: session.id,
    createdAt: session.createdAt.toISOString(),
    expiresAt: session.expiresAt.toISOString(),
    lastUsedAt: session.lastUsedAt ? session.lastUsedAt.toISOString() : null,
    userAgent: session.userAgent,
    isCurrent: session.id === currentSessionId,
  };
}

export function toWorkspaceSummary(
  workspace: WorkspaceEntityLike,
  myRoles?: readonly WorkspaceRole[],
): WorkspaceSummary {
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    createdAt: workspace.createdAt.toISOString(),
    updatedAt: workspace.updatedAt.toISOString(),
    ...(myRoles ? { myRoles: [...myRoles] } : {}),
  };
}

export function toBoardSummary(
  board: BoardEntityLike,
  userState?: BoardUserStateLike | null,
): BoardSummary {
  return {
    id: board.id,
    workspaceId: board.workspaceId,
    ...(board.workspace?.name ? { workspaceName: board.workspace.name } : {}),
    title: board.title,
    description: board.description ?? null,
    accessMode: board.accessMode,
    archivedAt: board.archivedAt ? board.archivedAt.toISOString() : null,
    ...(userState !== undefined
      ? {
          isFavorite: userState?.favoritedAt != null,
          lastOpenedAt: userState?.lastOpenedAt ? userState.lastOpenedAt.toISOString() : null,
        }
      : {}),
    createdAt: board.createdAt.toISOString(),
    updatedAt: board.updatedAt.toISOString(),
  };
}

/**
 * Strict share link projection ensuring tokenHash is never serialized.
 */
export function toShareLinkSummary(shareLink: ShareLinkEntityLike): ShareLinkSummary {
  const roleCode: BoardRole = BoardRoleSchema.parse(shareLink.role.code);
  return {
    id: shareLink.id,
    boardId: shareLink.boardId,
    roleCode,
    isReadOnly: roleCode === "VIEWER",
    expiresAt: shareLink.expiresAt ? shareLink.expiresAt.toISOString() : null,
    maxUses: shareLink.maxUses,
    useCount: shareLink.useCount,
    revokedAt: shareLink.revokedAt ? shareLink.revokedAt.toISOString() : null,
    createdAt: shareLink.createdAt.toISOString(),
    updatedAt: shareLink.updatedAt.toISOString(),
  };
}

export interface InvitationEntityLike {
  id: string;
  targetType: "WORKSPACE" | "BOARD";
  workspaceId: string | null;
  boardId: string | null;
  email: string;
  roleScope: "WORKSPACE" | "BOARD";
  role: { code: string };
  status: InvitationStatus;
  invitedBy: UserEntityLike | null;
  workspace?: { name: string } | null;
  board?: { title: string } | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Strict invitation projection ensuring tokenHash can never leak.
 * Lazily computes effective `EXPIRED` status when a pending invitation has passed `expiresAt`.
 */
export function toInvitationSummary(
  invitation: InvitationEntityLike,
  now = new Date(),
): InvitationSummary {
  const effectiveStatus: InvitationStatus =
    invitation.status === "PENDING" && invitation.expiresAt.getTime() <= now.getTime()
      ? "EXPIRED"
      : invitation.status;

  return {
    id: invitation.id,
    targetType: invitation.targetType,
    workspaceId: invitation.workspaceId,
    boardId: invitation.boardId,
    ...(invitation.workspace ? { workspaceName: invitation.workspace.name } : {}),
    ...(invitation.board ? { boardTitle: invitation.board.title } : {}),
    email: invitation.email,
    roleScope: invitation.roleScope,
    roleCode: invitation.role.code,
    status: effectiveStatus,
    invitedBy: invitation.invitedBy ? toPublicUser(invitation.invitedBy) : null,
    expiresAt: invitation.expiresAt.toISOString(),
    acceptedAt: invitation.acceptedAt ? invitation.acceptedAt.toISOString() : null,
    revokedAt: invitation.revokedAt ? invitation.revokedAt.toISOString() : null,
    createdAt: invitation.createdAt.toISOString(),
    updatedAt: invitation.updatedAt.toISOString(),
  };
}

export interface CommentUserLike {
  id: string;
  displayName: string;
}

export interface CommentMentionLike {
  mentionedUser: CommentUserLike;
}

export interface CommentReplyEntityLike {
  id: string;
  boardId: string;
  parentId: string | null;
  author: CommentUserLike | null;
  content: string;
  mentions: CommentMentionLike[];
  editedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CommentEntityLike extends CommentReplyEntityLike {
  objectId: string | null;
  positionX: number | null;
  positionY: number | null;
  resolvedAt: Date | null;
  resolvedBy: CommentUserLike | null;
  replies?: CommentReplyEntityLike[];
}

function toCommentAuthor(user: CommentUserLike | null): CommentAuthorSummary | null {
  return user ? { id: user.id, displayName: user.displayName } : null;
}

export function toCommentReplySummary(reply: CommentReplyEntityLike): CommentReplySummary {
  return {
    id: reply.id,
    boardId: reply.boardId,
    parentId: reply.parentId ?? "",
    author: toCommentAuthor(reply.author),
    content: reply.content,
    mentions: reply.mentions.map((m) => ({
      userId: m.mentionedUser.id,
      displayName: m.mentionedUser.displayName,
    })),
    editedAt: reply.editedAt ? reply.editedAt.toISOString() : null,
    createdAt: reply.createdAt.toISOString(),
    updatedAt: reply.updatedAt.toISOString(),
  };
}

export function toCommentSummary(comment: CommentEntityLike): CommentSummary {
  return {
    id: comment.id,
    boardId: comment.boardId,
    parentId: comment.parentId,
    author: toCommentAuthor(comment.author),
    content: comment.content,
    objectId: comment.objectId,
    position:
      comment.positionX !== null && comment.positionY !== null
        ? { x: comment.positionX, y: comment.positionY }
        : null,
    mentions: comment.mentions.map((m) => ({
      userId: m.mentionedUser.id,
      displayName: m.mentionedUser.displayName,
    })),
    resolvedAt: comment.resolvedAt ? comment.resolvedAt.toISOString() : null,
    resolvedBy: toCommentAuthor(comment.resolvedBy),
    editedAt: comment.editedAt ? comment.editedAt.toISOString() : null,
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
    replies: (comment.replies ?? []).map(toCommentReplySummary),
  };
}

export interface NotificationEntityLike {
  id: string;
  type: NotificationType;
  actor: CommentUserLike | null;
  workspaceId: string | null;
  boardId: string | null;
  commentId: string | null;
  invitationId: string | null;
  title: string;
  body: string;
  metadata: unknown;
  readAt: Date | null;
  createdAt: Date;
}

export function toNotificationSummary(notification: NotificationEntityLike): NotificationSummary {
  const metadata =
    notification.metadata &&
    typeof notification.metadata === "object" &&
    !Array.isArray(notification.metadata)
      ? (notification.metadata as Record<string, unknown>)
      : null;
  return {
    id: notification.id,
    type: notification.type,
    actor: toCommentAuthor(notification.actor),
    workspaceId: notification.workspaceId,
    boardId: notification.boardId,
    commentId: notification.commentId,
    invitationId: notification.invitationId,
    title: notification.title,
    body: notification.body,
    metadata,
    readAt: notification.readAt ? notification.readAt.toISOString() : null,
    createdAt: notification.createdAt.toISOString(),
  };
}

export interface ActivityEventEntityLike {
  id: string;
  workspaceId: string;
  boardId: string | null;
  actor: CommentUserLike | null;
  targetUser: CommentUserLike | null;
  type: ActivityEventType;
  entityType: string | null;
  entityId: string | null;
  metadata: unknown;
  createdAt: Date;
}

export function toActivityEventSummary(event: ActivityEventEntityLike): ActivityEventSummary {
  const metadata =
    event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata)
      ? (event.metadata as Record<string, unknown>)
      : null;
  return {
    id: event.id,
    workspaceId: event.workspaceId,
    boardId: event.boardId,
    actor: toCommentAuthor(event.actor),
    targetUser: toCommentAuthor(event.targetUser),
    type: event.type,
    entityType: event.entityType,
    entityId: event.entityId,
    metadata,
    createdAt: event.createdAt.toISOString(),
  };
}

/**
 * Strict version/snapshot metadata projection ensuring raw binary bytes are never serialized.
 */
export function toBoardVersionSummary(snapshot: BoardVersionEntityLike): BoardVersionSummary {
  return {
    id: snapshot.id,
    boardId: snapshot.boardId,
    version: snapshot.version,
    schemaVersion: snapshot.schemaVersion,
    label: snapshot.label,
    createdById: snapshot.createdById,
    createdAt: snapshot.createdAt.toISOString(),
  };
}
