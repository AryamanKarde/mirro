import type { PrismaClient } from "@mirro/database";
import {
  attachRealtimeWebSocketServer,
  createRedisCoordinationAdapter,
  type BoardRealtimeAccess,
  type RealtimeCoordinationAdapter,
  type RealtimeLogger,
  type RealtimePrincipalContext,
  type RealtimeWebSocketServer,
} from "@mirro/realtime";
import type { Express } from "express";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import type { ApiConfig } from "./config/env.js";
import { createLogger } from "./lib/logger.js";
import { ApiMetricsRegistry } from "./lib/metrics.js";
import { CompositeAccessRevocationNotifier } from "./lib/revocation.js";
import { createAiJobQueue, type AiJobQueue } from "./services/ai-queue.js";
import { AuthorizationService } from "./services/authorization.service.js";
import {
  PrismaBoardDocumentPersistence,
  type BoardDocumentPersistence,
} from "./services/board-document.persistence.js";
import type { BoardDocumentChangeNotifier } from "./services/board-document.service.js";
import type { BoardAiJobChangeNotifier } from "./services/ai-job.service.js";
import type { BoardCommentChangeNotifier } from "./services/comment.service.js";
import type { UserNotificationNotifier } from "./services/notification.service.js";
import { WsTicketService } from "./services/ws-ticket.service.js";

export interface CreateMirroServerOptions {
  prisma: PrismaClient;
  config: ApiConfig;
  boardDocumentPersistence?: BoardDocumentPersistence;
  aiQueue?: AiJobQueue;
  logger?: RealtimeLogger;
  enableRedis?: boolean;
  heartbeatIntervalMs?: number;
  idleRoomTtlMs?: number;
}

export interface MirroServer {
  readonly app: Express;
  readonly httpServer: HttpServer;
  readonly realtime: RealtimeWebSocketServer;
  readonly persistence: BoardDocumentPersistence;
  start(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

/**
 * Single-port Mirro server lifecycle factory.
 *
 * Architectural invariant:
 * - Exactly ONE Node.js HTTP server (`createServer(app)`).
 * - Exactly ONE `listen()` call.
 * - Express REST API (`/api`), health check (`/health`), and Yjs WebSocket
 *   collaboration (`/ws`) all share the same host and port.
 */
export async function createMirroServer(options: CreateMirroServerOptions): Promise<MirroServer> {
  const { prisma, config } = options;
  const logger = options.logger ?? createLogger({ level: config.logLevel, service: "api" });
  const metrics = new ApiMetricsRegistry();
  let shuttingDown = false;

  const persistence =
    options.boardDocumentPersistence ?? new PrismaBoardDocumentPersistence(prisma);
  const authz = new AuthorizationService(prisma);
  const wsTicketService = new WsTicketService({
    prisma,
    authz,
    ticketTtlSeconds: config.wsTicketTtlSeconds,
  });

  const revocationNotifier = new CompositeAccessRevocationNotifier();
  let realtimeRef: RealtimeWebSocketServer | null = null;

  const documentChangeNotifier: BoardDocumentChangeNotifier = {
    async onIncrementalUpdate(boardId, update, version, origin) {
      if (realtimeRef) {
        await realtimeRef.notifyExternalUpdate(boardId, update, version, origin);
      }
    },
    async onVersionRestored(boardId, objects, title, version, restoredFromVersion) {
      if (realtimeRef) {
        await realtimeRef.notifyVersionRestored(
          boardId,
          objects,
          title,
          version,
          restoredFromVersion,
        );
      }
    },
  };

  const commentChangeNotifier: BoardCommentChangeNotifier = {
    async onCommentsChanged(boardId, event) {
      if (realtimeRef) {
        await realtimeRef.notifyCommentsChanged(boardId, event);
      }
    },
  };

  const aiJobChangeNotifier: BoardAiJobChangeNotifier = {
    async onAiJobsChanged(boardId, event) {
      if (realtimeRef) {
        await realtimeRef.notifyAiJobsChanged(boardId, event);
      }
    },
  };

  const notificationNotifier: UserNotificationNotifier = {
    async notifyUsers(userIds) {
      if (realtimeRef) {
        await realtimeRef.notifyUsersNotificationsChanged(userIds);
      }
    },
  };

  let coordination: RealtimeCoordinationAdapter | undefined;
  if (options.enableRedis !== false && config.redisUrl) {
    try {
      coordination = await createRedisCoordinationAdapter(config.redisUrl, logger);
      logger.info("[api] Connected optional Redis pub/sub coordination adapter");
    } catch (err) {
      logger.warn("[api] Redis unavailable; continuing in single-instance mode", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const aiQueue = options.aiQueue ?? createAiJobQueue(config.redisUrl, config.aiQueueName);
  const app = createApp({
    prisma,
    config,
    authz,
    wsTicketService,
    revocationNotifier,
    boardDocumentPersistence: persistence,
    documentChangeNotifier,
    commentChangeNotifier,
    aiJobChangeNotifier,
    notificationNotifier,
    aiQueue,
    logger: createLogger({ level: config.logLevel, service: "api" }),
    metrics,
    readinessProvider: {
      isShuttingDown: () => shuttingDown,
      getRealtimeStats: () =>
        realtimeRef
          ? realtimeRef.getStats()
          : { activeRooms: 0, totalConnections: 0 },
      isRedisEnabled: () => Boolean(coordination),
    },
  });

  const httpServer = createServer(app);

  const checkBoardAccess = async (
    principal: RealtimePrincipalContext,
    boardId: string,
  ): Promise<BoardRealtimeAccess> => {
    if (principal.principalKind === "share_link") {
      if (!principal.shareLinkId) {
        return {
          allowed: false,
          canEdit: false,
          canCreate: false,
          canUpdate: false,
          canDelete: false,
          canReorder: false,
          canComment: false,
          isArchived: false,
          readOnlyReason: "Invalid share link",
        };
      }
      try {
        const shareCtx = await authz.loadShareLinkAccessContext(principal.shareLinkId, boardId);
        if (!shareCtx) {
          return {
            allowed: false,
            canEdit: false,
            canCreate: false,
            canUpdate: false,
            canDelete: false,
            canReorder: false,
            canComment: false,
            isArchived: false,
            readOnlyReason: "Share link revoked or board not found",
          };
        }
        const readDecision = authz.evaluateShareLinkAccess(shareCtx, "board.read");
        if (!readDecision.allowed) {
          return {
            allowed: false,
            canEdit: false,
            canCreate: false,
            canUpdate: false,
            canDelete: false,
            canReorder: false,
            canComment: false,
            isArchived: false,
            readOnlyReason:
              readDecision.reason === "RESTRICTED_BOARD_NO_GRANT"
                ? "Share links cannot bypass restricted board access."
                : "Share link is expired or revoked.",
          };
        }
        const isArchived = shareCtx.board.archivedAt !== null;
        const canCreate = !isArchived && readDecision.effectivePermissions.has("object.create");
        const canUpdate = !isArchived && readDecision.effectivePermissions.has("object.update");
        const canDelete = !isArchived && readDecision.effectivePermissions.has("object.delete");
        const canReorder = !isArchived && readDecision.effectivePermissions.has("object.reorder");
        const canEdit = canCreate || canUpdate || canDelete || canReorder;
        return {
          allowed: true,
          canEdit,
          canCreate,
          canUpdate,
          canDelete,
          canReorder,
          canComment: false,
          isArchived,
          ...(isArchived
            ? { readOnlyReason: "This board is archived and read-only." }
            : !canEdit
              ? { readOnlyReason: "View-only share link access." }
              : {}),
        };
      } catch {
        return {
          allowed: false,
          canEdit: false,
          canCreate: false,
          canUpdate: false,
          canDelete: false,
          canReorder: false,
          canComment: false,
          isArchived: false,
          readOnlyReason: "Share link access denied",
        };
      }
    }

    if (!principal.userId || !principal.sessionId) {
      return {
        allowed: false,
        canEdit: false,
        canCreate: false,
        canUpdate: false,
        canDelete: false,
        canReorder: false,
        canComment: false,
        isArchived: false,
        isAuthExpired: true,
        readOnlyReason: "Authentication required",
      };
    }

    const session = await prisma.userSession.findUnique({
      where: { id: principal.sessionId },
      select: { userId: true, revokedAt: true, expiresAt: true },
    });
    if (
      !session ||
      session.userId !== principal.userId ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      return {
        allowed: false,
        canEdit: false,
        canCreate: false,
        canUpdate: false,
        canDelete: false,
        canReorder: false,
        canComment: false,
        isArchived: false,
        isAuthExpired: true,
        readOnlyReason: "Session is expired or revoked",
      };
    }

    try {
      const context = await authz.loadBoardAccessContext(principal.userId, boardId);
      const readDecision = authz.evaluateBoardFromContext(
        principal.userId,
        context,
        "board.read",
      );
      if (!readDecision.allowed) {
        return {
          allowed: false,
          canEdit: false,
          canCreate: false,
          canUpdate: false,
          canDelete: false,
          canReorder: false,
          canComment: false,
          isArchived: false,
          readOnlyReason: "Access denied",
        };
      }

      const isArchived = context.board.archivedAt !== null;
      const canCreate = !isArchived && readDecision.effectivePermissions.has("object.create");
      const canUpdate = !isArchived && readDecision.effectivePermissions.has("object.update");
      const canDelete = !isArchived && readDecision.effectivePermissions.has("object.delete");
      const canReorder = !isArchived && readDecision.effectivePermissions.has("object.reorder");
      const canComment = !isArchived && readDecision.effectivePermissions.has("comment.create");
      const canEdit = canCreate || canUpdate || canDelete || canReorder;

      return {
        allowed: true,
        canEdit,
        canCreate,
        canUpdate,
        canDelete,
        canReorder,
        canComment,
        isArchived,
        ...(isArchived
          ? { readOnlyReason: "This board is archived and read-only." }
          : !canEdit
            ? { readOnlyReason: "View-only access on this board." }
            : {}),
      };
    } catch {
      return {
        allowed: false,
        canEdit: false,
        canCreate: false,
        canUpdate: false,
        canDelete: false,
        canReorder: false,
        canComment: false,
        isArchived: false,
        readOnlyReason: "Board not found or access denied",
      };
    }
  };

  const realtime = attachRealtimeWebSocketServer(httpServer, {
    allowedOrigins: config.allowedOrigins,
    allowMissingOrigin: config.wsAllowMissingOrigin,
    maxConnectionsPerUserPerBoard: config.wsMaxConnectionsPerUserPerBoard,
    maxConnectionsPerBoard: config.wsMaxConnectionsPerBoard,
    maxPayloadBytes: config.wsMaxPayloadBytes,
    maxMessagesPerSecond: config.wsMaxMessagesPerSecond,
    maxAwarenessPerSecond: config.wsMaxAwarenessPerSecond,
    maxBufferedBytes: config.wsMaxBufferedBytes,
    compactionIntervalMs: config.wsCompactionIntervalMs,
    ...(options.heartbeatIntervalMs !== undefined
      ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
      : {}),
    ...(options.idleRoomTtlMs !== undefined ? { idleRoomTtlMs: options.idleRoomTtlMs } : {}),
    authAdapter: {
      consumeTicket: (ticket, boardId) => wsTicketService.consumeTicket(ticket, boardId),
      checkBoardAccess,
    },
    documentStore: {
      loadState: (boardId) => persistence.loadState(boardId),
      appendUpdate: (boardId, input) => persistence.appendUpdate(boardId, input),
      compact: (boardId, actorId) => persistence.compact(boardId, actorId),
    },
    ...(coordination ? { coordination } : {}),
    logger,
  });

  realtimeRef = realtime;
  revocationNotifier.addHandler((event) => realtime.handleRevocation(event));

  return {
    app,
    httpServer,
    realtime,
    persistence,
    start(port = config.port, host?: string): Promise<number> {
      return new Promise((resolve, reject) => {
        const onError = (err: Error) => {
          reject(err);
        };
        httpServer.once("error", onError);
        const callback = () => {
          httpServer.off("error", onError);
          const address = httpServer.address() as AddressInfo | null;
          resolve(address?.port ?? port);
        };
        if (host) {
          httpServer.listen(port, host, callback);
        } else {
          httpServer.listen(port, callback);
        }
      });
    },
    async close(): Promise<void> {
      shuttingDown = true;
      await realtime.close();
      await aiQueue.close();
      await new Promise<void>((resolve) => {
        if (!httpServer.listening) {
          resolve();
          return;
        }
        const forceTimer = setTimeout(() => {
          httpServer.closeAllConnections?.();
          resolve();
        }, Math.min(config.shutdownTimeoutMs, 10_000));
        forceTimer.unref();
        httpServer.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
        httpServer.closeIdleConnections?.();
      });
    },
  };
}
