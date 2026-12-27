import { z } from "zod";

export const REALTIME_WS_PATH = "/ws" as const;

export const WS_MESSAGE_TYPE = {
  SYNC: 0,
  AWARENESS: 1,
  META: 2,
} as const;

export type WsMessageType = (typeof WS_MESSAGE_TYPE)[keyof typeof WS_MESSAGE_TYPE];

export const COLLABORATOR_COLORS = [
  "#2563eb", // blue
  "#dc2626", // red
  "#059669", // emerald
  "#d97706", // amber
  "#7c3aed", // violet
  "#db2777", // pink
  "#0891b2", // cyan
  "#ea580c", // orange
  "#4f46e5", // indigo
  "#0d9488", // teal
] as const;

/**
 * Computes a deterministic, high-contrast collaborator color for a user ID.
 */
export function getCollaboratorColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % COLLABORATOR_COLORS.length;
  return COLLABORATOR_COLORS[index]!;
}

export const CreateWsTicketResponseSchema = z.object({
  ticket: z.string().min(1),
  expiresAt: z.string().datetime(),
  expiresInSeconds: z.number().int().positive(),
  wsPath: z.literal(REALTIME_WS_PATH),
  boardId: z.string().min(1),
  canEdit: z.boolean(),
});
export type CreateWsTicketResponse = z.infer<typeof CreateWsTicketResponseSchema>;

export const CollaboratorPresenceUserSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1).max(120),
  color: z.string().min(1).max(32),
});
export type CollaboratorPresenceUser = z.infer<typeof CollaboratorPresenceUserSchema>;

export const AwarenessCursorSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type AwarenessCursor = z.infer<typeof AwarenessCursorSchema>;

export const AwarenessStateSchema = z.object({
  user: CollaboratorPresenceUserSchema,
  cursor: AwarenessCursorSchema.nullable(),
  selectedIds: z.array(z.string().min(1)).max(500),
  activeTool: z.string().min(1).max(64).optional(),
});
export type AwarenessState = z.infer<typeof AwarenessStateSchema>;

export interface CollaboratorState {
  readonly clientId: number;
  readonly user: CollaboratorPresenceUser;
  readonly cursor: AwarenessCursor | null;
  readonly selectedIds: readonly string[];
  readonly activeTool?: string;
}

export type RealtimeConnectionStatus =
  | "local"
  | "connecting"
  | "connected"
  | "syncing"
  | "reconnecting"
  | "offline"
  | "unauthorized"
  | "error";

export const CommentRealtimeActionSchema = z.enum([
  "created",
  "updated",
  "deleted",
  "resolved",
  "reopened",
  "ai_created",
]);
export type CommentRealtimeAction = z.infer<typeof CommentRealtimeActionSchema>;

export const AiJobRealtimeActionSchema = z.enum(["applied", "reverted"]);
export type AiJobRealtimeAction = z.infer<typeof AiJobRealtimeActionSchema>;

export const RealtimeMetaMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("connection_ready"),
    boardId: z.string().min(1),
    user: CollaboratorPresenceUserSchema,
    canEdit: z.boolean(),
    canComment: z.boolean(),
    readOnlyReason: z.string().optional(),
    version: z.number().int().positive(),
    serverTime: z.string().datetime(),
  }),
  z.object({
    type: z.literal("sync_ack"),
    version: z.number().int().positive(),
    savedAt: z.string().datetime(),
  }),
  z.object({
    type: z.literal("permission_changed"),
    canEdit: z.boolean(),
    canComment: z.boolean(),
    readOnlyReason: z.string().optional(),
  }),
  z.object({
    type: z.literal("version_restored"),
    version: z.number().int().positive(),
    restoredFromVersion: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal("comments_changed"),
    boardId: z.string().min(1),
    action: CommentRealtimeActionSchema,
    commentId: z.string().min(1).optional(),
    parentId: z.string().min(1).nullable().optional(),
  }),
  z.object({
    type: z.literal("ai_jobs_changed"),
    boardId: z.string().min(1),
    action: AiJobRealtimeActionSchema,
    jobId: z.string().min(1),
  }),
  z.object({
    type: z.literal("notification_created"),
    serverTime: z.string().datetime(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.string().min(1),
    message: z.string().min(1),
  }),
]);
export type RealtimeMetaMessage = z.infer<typeof RealtimeMetaMessageSchema>;
