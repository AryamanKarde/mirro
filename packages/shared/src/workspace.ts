import { z } from "zod";
import { EmailSchema, PublicUserSchema } from "./auth.js";
import { BoardMetaSchema, BoardObjectSchema } from "./board.js";
import { PaginationQuerySchema } from "./pagination.js";
import { BoardTemplateIdSchema } from "./templates.js";
import {
  BoardAccessModeSchema,
  BoardRoleSchema,
  PermissionCodeSchema,
  RoleScopeSchema,
  WorkspaceRoleSchema,
} from "./roles.js";

export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export const WorkspaceNameSchema = z.string().trim().min(1).max(120);
export const BoardTitleSchema = z.string().trim().min(1).max(160);
export const BoardDescriptionSchema = z.string().trim().max(2000);
export const BoardVersionLabelSchema = z.string().trim().min(1).max(160);

export const CreateWorkspaceRequestSchema = z.object({
  name: WorkspaceNameSchema,
});
export type CreateWorkspaceRequest = z.infer<typeof CreateWorkspaceRequestSchema>;

export const UpdateWorkspaceRequestSchema = z.object({
  name: WorkspaceNameSchema,
});
export type UpdateWorkspaceRequest = z.infer<typeof UpdateWorkspaceRequestSchema>;

export const TransferOwnershipRequestSchema = z.object({
  targetUserId: z.string().min(1),
});
export type TransferOwnershipRequest = z.infer<typeof TransferOwnershipRequestSchema>;

const UserIdentifierSchema = z
  .object({
    userId: z.string().min(1).optional(),
    email: EmailSchema.optional(),
  })
  .refine((data) => Boolean(data.userId) !== Boolean(data.email), {
    message: "Provide exactly one of userId or email",
  });

export const AddWorkspaceMemberRequestSchema = UserIdentifierSchema.and(
  z.object({
    roleCodes: z
      .array(WorkspaceRoleSchema)
      .min(1, "At least one workspace role is required")
      .transform((roles) => Array.from(new Set(roles))),
  }),
);
export type AddWorkspaceMemberRequest = z.infer<typeof AddWorkspaceMemberRequestSchema>;

export const UpdateWorkspaceMemberRolesRequestSchema = z.object({
  roleCodes: z
    .array(WorkspaceRoleSchema)
    .min(1, "At least one workspace role is required")
    .transform((roles) => Array.from(new Set(roles))),
});
export type UpdateWorkspaceMemberRolesRequest = z.infer<
  typeof UpdateWorkspaceMemberRolesRequestSchema
>;

export const CreateBoardMetadataRequestSchema = z.object({
  title: BoardTitleSchema,
  description: BoardDescriptionSchema.nullable().optional(),
  accessMode: BoardAccessModeSchema.default("INHERIT"),
  templateId: BoardTemplateIdSchema.optional(),
});
export type CreateBoardMetadataRequest = z.infer<typeof CreateBoardMetadataRequestSchema>;

export const UpdateBoardMetadataRequestSchema = z
  .object({
    title: BoardTitleSchema.optional(),
    description: BoardDescriptionSchema.nullable().optional(),
    accessMode: BoardAccessModeSchema.optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.description !== undefined ||
      data.accessMode !== undefined,
    {
      message: "Provide at least one field to update",
    },
  );
export type UpdateBoardMetadataRequest = z.infer<typeof UpdateBoardMetadataRequestSchema>;

export const UpdateBoardAccessRequestSchema = z.object({
  accessMode: BoardAccessModeSchema,
});
export type UpdateBoardAccessRequest = z.infer<typeof UpdateBoardAccessRequestSchema>;

export const DuplicateBoardRequestSchema = z.object({
  title: BoardTitleSchema.optional(),
  workspaceId: z.string().min(1).optional(),
});
export type DuplicateBoardRequest = z.infer<typeof DuplicateBoardRequestSchema>;

export const MoveBoardRequestSchema = z.object({
  targetWorkspaceId: z.string().min(1),
});
export type MoveBoardRequest = z.infer<typeof MoveBoardRequestSchema>;

export const BoardArchiveFilterSchema = z.enum(["false", "true", "all"]).default("false");
export type BoardArchiveFilter = z.infer<typeof BoardArchiveFilterSchema>;

export const BoardSortSchema = z.enum(["updated", "recent", "title", "created"]).default("updated");
export type BoardSort = z.infer<typeof BoardSortSchema>;

export const BoardListQuerySchema = PaginationQuerySchema.extend({
  archived: BoardArchiveFilterSchema,
  workspaceId: z.string().min(1).optional(),
  search: z.string().trim().max(160).optional(),
  favorite: z.enum(["true", "false"]).optional(),
  recent: z.enum(["true", "false"]).optional(),
  sort: BoardSortSchema,
});
export type BoardListQuery = z.infer<typeof BoardListQuerySchema>;

export const AddWorkspaceMemberRolesRequestSchema = z.object({
  roleCodes: z
    .array(WorkspaceRoleSchema)
    .min(1, "At least one workspace role is required")
    .transform((roles) => Array.from(new Set(roles))),
});
export type AddWorkspaceMemberRolesRequest = z.infer<
  typeof AddWorkspaceMemberRolesRequestSchema
>;

export const AddBoardGrantRolesRequestSchema = z.object({
  roleCodes: z
    .array(BoardRoleSchema)
    .min(1, "At least one board role is required")
    .transform((roles) => Array.from(new Set(roles))),
});
export type AddBoardGrantRolesRequest = z.infer<typeof AddBoardGrantRolesRequestSchema>;

export const CreateShareLinkRequestSchema = z
  .object({
    roleCode: BoardRoleSchema.optional(),
    readOnly: z.boolean().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    maxUses: z.number().int().positive().nullable().optional(),
  })
  .refine((data) => data.readOnly === true || data.roleCode !== undefined, {
    message: "Provide roleCode or set readOnly to true",
  })
  .transform((data) => ({
    roleCode: data.readOnly === true ? ("VIEWER" as const) : data.roleCode!,
    readOnly: data.readOnly === true || data.roleCode === "VIEWER",
    expiresAt: data.expiresAt,
    maxUses: data.maxUses,
  }));
export type CreateShareLinkRequest = z.infer<typeof CreateShareLinkRequestSchema>;

export const ShareLinkSummarySchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  roleCode: BoardRoleSchema,
  isReadOnly: z.boolean(),
  expiresAt: z.string().datetime().nullable(),
  maxUses: z.number().int().positive().nullable(),
  useCount: z.number().int().nonnegative(),
  revokedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ShareLinkSummary = z.infer<typeof ShareLinkSummarySchema>;

export const CreatedShareLinkResponseSchema = z.object({
  shareLink: ShareLinkSummarySchema,
  token: z.string().min(1),
});
export type CreatedShareLinkResponse = z.infer<typeof CreatedShareLinkResponseSchema>;

export const ResolveShareLinkRequestSchema = z.object({
  token: z.string().trim().min(1),
});
export type ResolveShareLinkRequest = z.infer<typeof ResolveShareLinkRequestSchema>;

export const BoardEffectiveAccessSchema = z.object({
  boardId: z.string().min(1),
  workspaceId: z.string().min(1),
  accessMode: BoardAccessModeSchema,
  canRead: z.boolean(),
  canEdit: z.boolean(),
  canComment: z.boolean(),
  isArchived: z.boolean(),
  isShareLink: z.boolean(),
  shareLinkId: z.string().min(1).nullable(),
  matchedSources: z.array(
    z.enum([
      "workspace_membership",
      "workspace_admin_override",
      "board_grant",
      "share_link",
    ]),
  ),
  workspaceRoles: z.array(WorkspaceRoleSchema),
  boardGrantRoles: z.array(BoardRoleSchema),
  effectivePermissions: z.array(PermissionCodeSchema),
});
export type BoardEffectiveAccess = z.infer<typeof BoardEffectiveAccessSchema>;

export const BoardCollaboratorSummarySchema = z.object({
  user: PublicUserSchema,
  isWorkspaceMember: z.boolean(),
  workspaceRoles: z.array(WorkspaceRoleSchema),
  boardGrantId: z.string().min(1).nullable(),
  boardGrantRoles: z.array(BoardRoleSchema),
  matchedSources: z.array(
    z.enum([
      "workspace_membership",
      "workspace_admin_override",
      "board_grant",
      "share_link",
    ]),
  ),
  effectivePermissions: z.array(PermissionCodeSchema),
  hasAccess: z.boolean(),
});
export type BoardCollaboratorSummary = z.infer<typeof BoardCollaboratorSummarySchema>;

export const BoardDocumentResponseSchema = z.object({
  boardId: z.string().min(1),
  version: z.number().int().min(1),
  schemaVersion: z.number().int().min(1),
  meta: BoardMetaSchema,
  objects: z.array(BoardObjectSchema),
  archivedAt: z.string().datetime().nullable(),
  updatedAt: z.string().datetime(),
});
export type BoardDocumentResponse = z.infer<typeof BoardDocumentResponseSchema>;

export const SaveBoardDocumentRequestSchema = z.object({
  meta: z
    .object({
      title: BoardTitleSchema.optional(),
    })
    .optional(),
  objects: z.array(BoardObjectSchema),
  expectedVersion: z.number().int().min(1).optional(),
});
export type SaveBoardDocumentRequest = z.infer<typeof SaveBoardDocumentRequestSchema>;

export const SaveBoardDocumentResponseSchema = z.object({
  boardId: z.string().min(1),
  version: z.number().int().min(1),
  savedAt: z.string().datetime(),
  meta: BoardMetaSchema,
});
export type SaveBoardDocumentResponse = z.infer<typeof SaveBoardDocumentResponseSchema>;

export const CreateBoardVersionRequestSchema = z.object({
  label: BoardVersionLabelSchema.optional(),
});
export type CreateBoardVersionRequest = z.infer<typeof CreateBoardVersionRequestSchema>;

export const BoardVersionSummarySchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  version: z.number().int().min(1),
  schemaVersion: z.number().int().min(1),
  label: z.string().nullable(),
  createdById: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type BoardVersionSummary = z.infer<typeof BoardVersionSummarySchema>;

export const CreateBoardGrantRequestSchema = UserIdentifierSchema.and(
  z.object({
    roleCodes: z
      .array(BoardRoleSchema)
      .min(1, "At least one board role is required")
      .transform((roles) => Array.from(new Set(roles))),
  }),
);
export type CreateBoardGrantRequest = z.infer<typeof CreateBoardGrantRequestSchema>;

export const UpdateBoardGrantRolesRequestSchema = z.object({
  roleCodes: z
    .array(BoardRoleSchema)
    .min(1, "At least one board role is required")
    .transform((roles) => Array.from(new Set(roles))),
});
export type UpdateBoardGrantRolesRequest = z.infer<typeof UpdateBoardGrantRolesRequestSchema>;

export const WorkspaceSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  slug: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  myRoles: z.array(WorkspaceRoleSchema).optional(),
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummarySchema>;

export const WorkspaceMemberSummarySchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  user: PublicUserSchema,
  roleCodes: z.array(WorkspaceRoleSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type WorkspaceMemberSummary = z.infer<typeof WorkspaceMemberSummarySchema>;

export const BoardSummarySchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1).optional(),
  title: z.string().min(1),
  description: z.string().nullable().optional(),
  accessMode: BoardAccessModeSchema,
  archivedAt: z.string().datetime().nullable().optional(),
  isFavorite: z.boolean().optional(),
  lastOpenedAt: z.string().datetime().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type BoardSummary = z.infer<typeof BoardSummarySchema>;

export const BoardGrantSummarySchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  user: PublicUserSchema,
  roleCodes: z.array(BoardRoleSchema),
  isWorkspaceMember: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type BoardGrantSummary = z.infer<typeof BoardGrantSummarySchema>;

export const RoleCatalogEntrySchema = z.object({
  id: z.string().min(1),
  scope: RoleScopeSchema,
  code: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  isSystem: z.boolean(),
  permissions: z.array(PermissionCodeSchema),
});
export type RoleCatalogEntry = z.infer<typeof RoleCatalogEntrySchema>;

export const PermissionCatalogEntrySchema = z.object({
  id: z.string().min(1),
  code: PermissionCodeSchema,
  scope: RoleScopeSchema,
  description: z.string(),
});
export type PermissionCatalogEntry = z.infer<typeof PermissionCatalogEntrySchema>;

/**
 * Contract emitted on authorization or session changes so `@mirro/realtime`
 * (in-process and across instances via optional Redis pub/sub) can immediately
 * invalidate affected WebSocket connections and board subscriptions.
 */
export const AccessRevocationEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("workspace_membership_removed"),
    workspaceId: z.string().min(1),
    userId: z.string().min(1),
    occurredAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("board_grant_removed"),
    workspaceId: z.string().min(1),
    boardId: z.string().min(1),
    userId: z.string().min(1),
    occurredAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("role_assignment_changed"),
    scope: RoleScopeSchema,
    workspaceId: z.string().min(1),
    boardId: z.string().min(1).optional(),
    userId: z.string().min(1),
    occurredAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("board_access_mode_changed"),
    workspaceId: z.string().min(1),
    boardId: z.string().min(1),
    accessMode: BoardAccessModeSchema,
    occurredAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("board_archive_changed"),
    workspaceId: z.string().min(1),
    boardId: z.string().min(1),
    isArchived: z.boolean(),
    occurredAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("board_moved"),
    previousWorkspaceId: z.string().min(1),
    workspaceId: z.string().min(1),
    boardId: z.string().min(1),
    occurredAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("share_link_revoked"),
    workspaceId: z.string().min(1),
    boardId: z.string().min(1),
    shareLinkId: z.string().min(1),
    occurredAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("board_deleted"),
    workspaceId: z.string().min(1),
    boardId: z.string().min(1),
    occurredAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("session_revoked"),
    userId: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    occurredAt: z.string().datetime(),
  }),
]);
export type AccessRevocationEvent = z.infer<typeof AccessRevocationEventSchema>;

export const ResolvedShareLinkResponseSchema = z.object({
  shareLink: ShareLinkSummarySchema,
  board: BoardSummarySchema,
  roleCode: BoardRoleSchema,
  isReadOnly: z.boolean(),
  effectivePermissions: z.array(PermissionCodeSchema),
  accessToken: z.string().min(1),
  accessTokenExpiresIn: z.number().int().positive(),
  expiresAt: z.string().datetime().nullable(),
});
export type ResolvedShareLinkResponse = z.infer<typeof ResolvedShareLinkResponseSchema>;
