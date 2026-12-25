import { z } from "zod";

export const RoleScopeSchema = z.enum(["WORKSPACE", "BOARD"]);
export type RoleScope = z.infer<typeof RoleScopeSchema>;
export const ROLE_SCOPES = RoleScopeSchema.options;

export const WorkspaceRoleSchema = z.enum(["OWNER", "ADMIN", "EDITOR", "COMMENTER", "VIEWER"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>;
export const WORKSPACE_ROLES = WorkspaceRoleSchema.options;

export const BoardRoleSchema = z.enum(["EDITOR", "COMMENTER", "VIEWER"]);
export type BoardRole = z.infer<typeof BoardRoleSchema>;
export const BOARD_ROLES = BoardRoleSchema.options;

export const BoardAccessModeSchema = z.enum(["INHERIT", "RESTRICTED"]);
export type BoardAccessMode = z.infer<typeof BoardAccessModeSchema>;
export const BOARD_ACCESS_MODES = BoardAccessModeSchema.options;

export const InvitationStatusSchema = z.enum(["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"]);
export type InvitationStatus = z.infer<typeof InvitationStatusSchema>;

export const InvitationTargetTypeSchema = z.enum(["WORKSPACE", "BOARD"]);
export type InvitationTargetType = z.infer<typeof InvitationTargetTypeSchema>;

export const WorkspacePermissionSchema = z.enum([
  "workspace.read",
  "workspace.update",
  "workspace.delete",
  "workspace.manage_members",
  "workspace.invite_members",
  "workspace.manage_boards",
  "workspace.manage_sharing",
]);
export type WorkspacePermission = z.infer<typeof WorkspacePermissionSchema>;
export const WORKSPACE_PERMISSIONS = WorkspacePermissionSchema.options;

export const BoardPermissionSchema = z.enum([
  "board.read",
  "board.update",
  "board.delete",
  "board.duplicate",
  "board.share",
  "board.export",
  "object.create",
  "object.update",
  "object.delete",
  "object.reorder",
  "comment.create",
  "comment.update",
  "comment.delete",
  "comment.resolve",
  "member.invite",
  "member.remove",
  "member.assign_role",
  "ai.generate",
  "ai.apply",
]);
export type BoardPermission = z.infer<typeof BoardPermissionSchema>;
export const BOARD_PERMISSIONS = BoardPermissionSchema.options;

export const PermissionCodeSchema = z.enum([
  ...WORKSPACE_PERMISSIONS,
  ...BOARD_PERMISSIONS,
]);
export type PermissionCode = z.infer<typeof PermissionCodeSchema>;
export const ALL_PERMISSIONS = PermissionCodeSchema.options;
