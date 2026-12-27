import type {
  AccessRevocationEvent,
  AiJobRealtimeAction,
  BoardObject,
  CollaboratorPresenceUser,
  CommentRealtimeAction,
} from "@mirro/shared";
import type { MutationSource } from "@mirro/crdt";

export type RealtimePrincipalKind = "user" | "share_link";

export interface RealtimePrincipalContext {
  readonly principalKind: RealtimePrincipalKind;
  readonly userId: string | null;
  readonly sessionId: string | null;
  readonly shareLinkId: string | null;
}

export type TicketConsumptionResult =
  | {
      readonly principalKind: "user";
      readonly user: {
        readonly id: string;
        readonly email: string;
        readonly displayName: string;
      };
      readonly sessionId: string;
      readonly boardId: string;
      readonly workspaceId: string;
    }
  | {
      readonly principalKind: "share_link";
      readonly shareLinkId: string;
      readonly boardId: string;
      readonly workspaceId: string;
    };

export interface BoardRealtimeAccess {
  readonly allowed: boolean;
  readonly canEdit: boolean;
  readonly canCreate: boolean;
  readonly canUpdate: boolean;
  readonly canDelete: boolean;
  readonly canReorder: boolean;
  readonly canComment: boolean;
  readonly isArchived: boolean;
  readonly isAuthExpired?: boolean;
  readonly readOnlyReason?: string;
}

export interface LoadedRealtimeDocumentState {
  readonly boardId: string;
  readonly version: number;
  readonly snapshot: Uint8Array;
  readonly updates: Uint8Array[];
}

export interface AppendRealtimeUpdateInput {
  readonly update: Uint8Array;
  readonly origin: MutationSource;
  readonly actorId: string | null;
}

export interface AppendRealtimeUpdateResult {
  readonly version: number;
  readonly compacted: boolean;
  readonly updatedAt: Date;
}

export interface RealtimeDocumentStore {
  loadState(boardId: string): Promise<LoadedRealtimeDocumentState>;
  appendUpdate(
    boardId: string,
    input: AppendRealtimeUpdateInput,
  ): Promise<AppendRealtimeUpdateResult>;
  compact(boardId: string, actorId?: string | null): Promise<{ compacted: boolean; version: number }>;
}

export interface RealtimeAuthAdapter {
  consumeTicket(ticket: string, boardId: string): Promise<TicketConsumptionResult | null>;
  checkBoardAccess(
    principal: RealtimePrincipalContext,
    boardId: string,
  ): Promise<BoardRealtimeAccess>;
}

export interface BoardUpdateCoordinationEvent {
  readonly type: "incremental_update";
  readonly boardId: string;
  readonly version: number;
  readonly updateBase64: string;
  readonly origin: MutationSource;
}

export interface BoardRestoreCoordinationEvent {
  readonly type: "version_restored";
  readonly boardId: string;
  readonly version: number;
  readonly objects: BoardObject[];
  readonly title?: string;
  readonly restoredFromVersion?: number;
}

export interface CommentsChangedCoordinationEvent {
  readonly type: "comments_changed";
  readonly boardId: string;
  readonly action: CommentRealtimeAction;
  readonly commentId?: string;
  readonly parentId?: string | null;
}

export interface AiJobsChangedCoordinationEvent {
  readonly type: "ai_jobs_changed";
  readonly boardId: string;
  readonly action: AiJobRealtimeAction;
  readonly jobId: string;
}

export interface UserNotificationCoordinationEvent {
  readonly type: "notifications_changed";
  readonly userIds: readonly string[];
  readonly serverTime: string;
}

export type RealtimeBoardEvent =
  | BoardUpdateCoordinationEvent
  | BoardRestoreCoordinationEvent
  | CommentsChangedCoordinationEvent
  | AiJobsChangedCoordinationEvent;

export interface RealtimeCoordinationAdapter {
  publishBoardEvent(event: RealtimeBoardEvent): Promise<void>;
  subscribeBoardEvents(handler: (event: RealtimeBoardEvent) => void): Promise<() => Promise<void>>;
  publishRevocation(event: AccessRevocationEvent): Promise<void>;
  subscribeRevocations(handler: (event: AccessRevocationEvent) => void): Promise<() => Promise<void>>;
  publishUserNotification(event: UserNotificationCoordinationEvent): Promise<void>;
  subscribeUserNotifications(
    handler: (event: UserNotificationCoordinationEvent) => void,
  ): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

export interface RealtimeLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface RealtimeServerOptions {
  readonly allowedOrigins: readonly string[];
  readonly allowMissingOrigin: boolean;
  readonly maxConnectionsPerUserPerBoard: number;
  readonly maxConnectionsPerBoard: number;
  readonly maxPayloadBytes: number;
  readonly maxMessagesPerSecond?: number;
  readonly maxAwarenessPerSecond?: number;
  readonly maxBufferedBytes?: number;
  readonly heartbeatIntervalMs?: number;
  readonly compactionIntervalMs?: number;
  readonly idleRoomTtlMs?: number;
  readonly authAdapter: RealtimeAuthAdapter;
  readonly documentStore: RealtimeDocumentStore;
  readonly coordination?: RealtimeCoordinationAdapter;
  readonly logger?: RealtimeLogger;
}

export interface RealtimeConnectionContext {
  readonly id: string;
  readonly boardId: string;
  readonly workspaceId: string;
  readonly principalKind: RealtimePrincipalKind;
  readonly user: CollaboratorPresenceUser;
  readonly sessionId: string | null;
  readonly shareLinkId: string | null;
  access: BoardRealtimeAccess;
}

export interface RealtimeServerStats {
  readonly activeRooms: number;
  readonly totalConnections: number;
  readonly connectionsByBoard: Record<string, number>;
}
