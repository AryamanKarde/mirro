import { z } from "zod";
import { EmailSchema, PublicUserSchema } from "./auth.js";
import { PaginationQuerySchema } from "./pagination.js";
import {
  BoardRoleSchema,
  InvitationStatusSchema,
  InvitationTargetTypeSchema,
  RoleScopeSchema,
  WorkspaceRoleSchema,
} from "./roles.js";

// =============================================================================
// Invitations
// =============================================================================

export const DEFAULT_INVITATION_TTL_HOURS = 24 * 7; // 7 days
export const MAX_INVITATION_TTL_HOURS = 24 * 90; // 90 days

export const CreateWorkspaceInvitationRequestSchema = z.object({
  email: EmailSchema,
  roleCode: WorkspaceRoleSchema,
  expiresInHours: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_INVITATION_TTL_HOURS)
    .default(DEFAULT_INVITATION_TTL_HOURS),
});
export type CreateWorkspaceInvitationRequest = z.infer<
  typeof CreateWorkspaceInvitationRequestSchema
>;

export const CreateBoardInvitationRequestSchema = z.object({
  email: EmailSchema,
  roleCode: BoardRoleSchema,
  expiresInHours: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_INVITATION_TTL_HOURS)
    .default(DEFAULT_INVITATION_TTL_HOURS),
});
export type CreateBoardInvitationRequest = z.infer<typeof CreateBoardInvitationRequestSchema>;

export const AcceptInvitationRequestSchema = z.object({
  token: z.string().trim().min(1),
});
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>;

export const InvitationSummarySchema = z.object({
  id: z.string().min(1),
  targetType: InvitationTargetTypeSchema,
  workspaceId: z.string().min(1).nullable(),
  boardId: z.string().min(1).nullable(),
  workspaceName: z.string().nullable().optional(),
  boardTitle: z.string().nullable().optional(),
  email: z.string().email(),
  roleScope: RoleScopeSchema,
  roleCode: z.string().min(1),
  status: InvitationStatusSchema,
  invitedBy: PublicUserSchema.nullable(),
  expiresAt: z.string().datetime(),
  acceptedAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type InvitationSummary = z.infer<typeof InvitationSummarySchema>;

export const CreatedInvitationResponseSchema = z.object({
  invitation: InvitationSummarySchema,
  token: z.string().min(1),
});
export type CreatedInvitationResponse = z.infer<typeof CreatedInvitationResponseSchema>;

// =============================================================================
// Comments (stored relationally, strictly separate from the Yjs board object doc)
// =============================================================================

export const CommentContentSchema = z.string().trim().min(1).max(5000);

export const CommentAnchorPositionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type CommentAnchorPosition = z.infer<typeof CommentAnchorPositionSchema>;

export const CreateCommentRequestSchema = z.object({
  content: CommentContentSchema,
  parentId: z.string().min(1).optional(),
  objectId: z.string().trim().min(1).max(160).optional(),
  position: CommentAnchorPositionSchema.optional(),
  mentionedUserIds: z
    .array(z.string().min(1))
    .max(50)
    .optional()
    .transform((ids) => (ids ? Array.from(new Set(ids)) : [])),
});
export type CreateCommentRequest = z.infer<typeof CreateCommentRequestSchema>;

export const UpdateCommentRequestSchema = z.object({
  content: CommentContentSchema,
  mentionedUserIds: z
    .array(z.string().min(1))
    .max(50)
    .optional()
    .transform((ids) => (ids ? Array.from(new Set(ids)) : undefined)),
});
export type UpdateCommentRequest = z.infer<typeof UpdateCommentRequestSchema>;

export const CommentResolvedFilterSchema = z.enum(["true", "false", "all"]).default("all");
export type CommentResolvedFilter = z.infer<typeof CommentResolvedFilterSchema>;

export const CommentListQuerySchema = PaginationQuerySchema.extend({
  resolved: CommentResolvedFilterSchema,
  objectId: z.string().trim().min(1).max(160).optional(),
});
export type CommentListQuery = z.infer<typeof CommentListQuerySchema>;

export const CommentMentionSummarySchema = z.object({
  userId: z.string().min(1),
  displayName: z.string().min(1),
});
export type CommentMentionSummary = z.infer<typeof CommentMentionSummarySchema>;

export const CommentAuthorSummarySchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
});
export type CommentAuthorSummary = z.infer<typeof CommentAuthorSummarySchema>;

export const CommentReplySummarySchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  parentId: z.string().min(1),
  author: CommentAuthorSummarySchema.nullable(),
  content: z.string(),
  mentions: z.array(CommentMentionSummarySchema),
  editedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CommentReplySummary = z.infer<typeof CommentReplySummarySchema>;

export const CommentSummarySchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  author: CommentAuthorSummarySchema.nullable(),
  content: z.string(),
  objectId: z.string().nullable(),
  position: CommentAnchorPositionSchema.nullable(),
  mentions: z.array(CommentMentionSummarySchema),
  resolvedAt: z.string().datetime().nullable(),
  resolvedBy: CommentAuthorSummarySchema.nullable(),
  editedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  replies: z.array(CommentReplySummarySchema),
});
export type CommentSummary = z.infer<typeof CommentSummarySchema>;

// =============================================================================
// Notifications & Activity (persistent, separate from transient WS presence)
// =============================================================================

export const NotificationTypeSchema = z.enum([
  "INVITATION_RECEIVED",
  "INVITATION_ACCEPTED",
  "COMMENT_MENTION",
  "COMMENT_REPLY",
  "BOARD_SHARING_CHANGED",
  "BOARD_ACCESS_GRANTED",
  "BOARD_ACCESS_REVOKED",
  "ROLE_CHANGED",
]);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const NotificationSummarySchema = z.object({
  id: z.string().min(1),
  type: NotificationTypeSchema,
  actor: CommentAuthorSummarySchema.nullable(),
  workspaceId: z.string().min(1).nullable(),
  boardId: z.string().min(1).nullable(),
  commentId: z.string().min(1).nullable(),
  invitationId: z.string().min(1).nullable(),
  title: z.string(),
  body: z.string(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  readAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type NotificationSummary = z.infer<typeof NotificationSummarySchema>;

export const NotificationListQuerySchema = PaginationQuerySchema.extend({
  unreadOnly: z.enum(["true", "false"]).default("false"),
});
export type NotificationListQuery = z.infer<typeof NotificationListQuerySchema>;

export const ActivityEventTypeSchema = z.enum([
  "WORKSPACE_CREATED",
  "WORKSPACE_UPDATED",
  "WORKSPACE_MEMBER_ADDED",
  "WORKSPACE_MEMBER_ROLES_CHANGED",
  "WORKSPACE_MEMBER_REMOVED",
  "WORKSPACE_OWNERSHIP_TRANSFERRED",
  "BOARD_CREATED",
  "BOARD_UPDATED",
  "BOARD_ACCESS_MODE_CHANGED",
  "BOARD_GRANT_CREATED",
  "BOARD_GRANT_ROLES_CHANGED",
  "BOARD_GRANT_REVOKED",
  "BOARD_ARCHIVED",
  "BOARD_RESTORED",
  "BOARD_MOVED",
  "BOARD_DELETED",
  "BOARD_VERSION_RESTORED",
  "INVITATION_CREATED",
  "INVITATION_ACCEPTED",
  "INVITATION_REVOKED",
  "SHARE_LINK_CREATED",
  "SHARE_LINK_REVOKED",
  "COMMENT_CREATED",
  "COMMENT_REPLIED",
  "COMMENT_UPDATED",
  "COMMENT_DELETED",
  "COMMENT_RESOLVED",
  "COMMENT_REOPENED",
  "AI_JOB_CREATED",
  "AI_JOB_CANCELLED",
  "AI_JOB_APPLIED",
  "AI_JOB_REJECTED",
  "AI_JOB_REVERTED",
]);
export type ActivityEventType = z.infer<typeof ActivityEventTypeSchema>;

export const ActivityEventSummarySchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  boardId: z.string().min(1).nullable(),
  actor: CommentAuthorSummarySchema.nullable(),
  targetUser: CommentAuthorSummarySchema.nullable(),
  type: ActivityEventTypeSchema,
  entityType: z.string().nullable(),
  entityId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string().datetime(),
});
export type ActivityEventSummary = z.infer<typeof ActivityEventSummarySchema>;

export const ActivityListQuerySchema = PaginationQuerySchema.extend({
  type: ActivityEventTypeSchema.optional(),
});
export type ActivityListQuery = z.infer<typeof ActivityListQuerySchema>;
