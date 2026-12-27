import type { MutationSource } from "@mirro/crdt";
import {
  REALTIME_WS_PATH,
  getCollaboratorColor,
  type AccessRevocationEvent,
  type AiJobRealtimeAction,
  type BoardObject,
  type CommentRealtimeAction,
} from "@mirro/shared";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { isAllowedOrigin } from "./origin.js";
import { BoardRoom, type RoomConnection } from "./room.js";
import type {
  RealtimeBoardEvent,
  RealtimeLogger,
  RealtimeServerOptions,
  RealtimeServerStats,
} from "./types.js";

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const DEFAULT_COMPACTION_INTERVAL_MS = 60_000;
const DEFAULT_IDLE_ROOM_TTL_MS = 30_000;
const FORBIDDEN_QUERY_PARAMS = ["token", "access_token", "jwt", "authorization"] as const;

const defaultLogger: RealtimeLogger = {
  info: (message, meta) => console.info(message, meta ?? ""),
  warn: (message, meta) => console.warn(message, meta ?? ""),
  error: (message, meta) => console.error(message, meta ?? ""),
};

function rejectUpgrade(socket: Duplex, statusCode: number, statusText: string, message: string): void {
  if (socket.destroyed) {
    return;
  }
  const body = JSON.stringify({ error: { code: statusText.replace(/\s+/g, "_").toUpperCase(), message } });
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
      `Connection: close\r\n` +
      `Content-Type: application/json\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      `\r\n` +
      body,
  );
  socket.destroy();
}

function toUint8Array(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return new Uint8Array(data);
}

export interface RealtimeWebSocketServer {
  notifyExternalUpdate(
    boardId: string,
    update: Uint8Array,
    version: number,
    origin?: MutationSource,
    publishToPeers?: boolean,
  ): Promise<void>;
  notifyVersionRestored(
    boardId: string,
    objects: readonly BoardObject[],
    title: string | undefined,
    version: number,
    restoredFromVersion?: number,
    publishToPeers?: boolean,
  ): Promise<void>;
  notifyCommentsChanged(
    boardId: string,
    event: {
      action: CommentRealtimeAction;
      commentId?: string;
      parentId?: string | null;
    },
    publishToPeers?: boolean,
  ): Promise<void>;
  notifyAiJobsChanged(
    boardId: string,
    event: {
      action: AiJobRealtimeAction;
      jobId: string;
    },
    publishToPeers?: boolean,
  ): Promise<void>;
  notifyUsersNotificationsChanged(
    userIds: readonly string[],
    publishToPeers?: boolean,
  ): Promise<void>;
  handleRevocation(event: AccessRevocationEvent, publishToPeers?: boolean): Promise<void>;
  getStats(): RealtimeServerStats;
  close(): Promise<void>;
}

/**
 * Registers Yjs WebSocket collaboration on an EXISTING Node.js HTTP server
 * using `WebSocketServer({ noServer: true })` and `httpServer.on("upgrade")`.
 *
 * Architectural guarantee:
 * This module NEVER creates an HTTP server and NEVER calls `listen()`.
 * `apps/api` exclusively owns the HTTP server lifecycle and listening port.
 */
export function attachRealtimeWebSocketServer(
  httpServer: HttpServer,
  options: RealtimeServerOptions,
): RealtimeWebSocketServer {
  const logger = options.logger ?? defaultLogger;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const compactionIntervalMs = options.compactionIntervalMs ?? DEFAULT_COMPACTION_INTERVAL_MS;
  const idleRoomTtlMs = options.idleRoomTtlMs ?? DEFAULT_IDLE_ROOM_TTL_MS;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: options.maxPayloadBytes,
  });

  const rooms = new Map<string, BoardRoom>();
  const roomPromises = new Map<string, Promise<BoardRoom>>();
  const idleTimers = new Map<string, NodeJS.Timeout>();
  const coordinationUnsubscribers: (() => Promise<void>)[] = [];
  let closed = false;

  const clearIdleTimer = (boardId: string) => {
    const timer = idleTimers.get(boardId);
    if (timer) {
      clearTimeout(timer);
      idleTimers.delete(boardId);
    }
  };

  const scheduleIdleEviction = (boardId: string) => {
    clearIdleTimer(boardId);
    const timer = setTimeout(() => {
      idleTimers.delete(boardId);
      const room = rooms.get(boardId);
      if (!room || room.getConnectionCount() > 0) {
        return;
      }
      if (Date.now() - room.getLastActivityAt() < idleRoomTtlMs) {
        scheduleIdleEviction(boardId);
        return;
      }
      rooms.delete(boardId);
      void room.compactIfNeeded().finally(() => room.destroy());
    }, idleRoomTtlMs);
    timer.unref();
    idleTimers.set(boardId, timer);
  };

  const getOrCreateRoom = async (boardId: string, workspaceId: string): Promise<BoardRoom> => {
    clearIdleTimer(boardId);
    const existing = rooms.get(boardId);
    if (existing) {
      return existing;
    }
    const inflight = roomPromises.get(boardId);
    if (inflight) {
      return inflight;
    }
    const promise = BoardRoom.create({
      boardId,
      workspaceId,
      documentStore: options.documentStore,
      authAdapter: options.authAdapter,
      logger,
      ...(options.maxMessagesPerSecond !== undefined
        ? { maxMessagesPerSecond: options.maxMessagesPerSecond }
        : {}),
      ...(options.maxAwarenessPerSecond !== undefined
        ? { maxAwarenessPerSecond: options.maxAwarenessPerSecond }
        : {}),
      ...(options.maxBufferedBytes !== undefined
        ? { maxBufferedBytes: options.maxBufferedBytes }
        : {}),
      onPersistedUpdate: (targetBoardId, update, version, origin) => {
        if (!options.coordination) {
          return;
        }
        void options.coordination
          .publishBoardEvent({
            type: "incremental_update",
            boardId: targetBoardId,
            version,
            updateBase64: Buffer.from(update).toString("base64"),
            origin,
          })
          .catch((err: unknown) => {
            logger.warn("[realtime] Failed to publish board update to Redis", {
              boardId: targetBoardId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      },
      onEmpty: (emptyBoardId) => {
        scheduleIdleEviction(emptyBoardId);
      },
    });
    roomPromises.set(boardId, promise);
    try {
      const room = await promise;
      rooms.set(boardId, room);
      return room;
    } finally {
      roomPromises.delete(boardId);
    }
  };

  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (closed) {
      rejectUpgrade(socket, 503, "Service Unavailable", "Server is shutting down");
      return;
    }

    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
    } catch {
      rejectUpgrade(socket, 400, "Bad Request", "Invalid upgrade URL");
      return;
    }

    // 1. Strict path check: reject all unknown upgrade paths safely.
    if (url.pathname !== REALTIME_WS_PATH) {
      rejectUpgrade(socket, 404, "Not Found", "Unknown WebSocket path");
      return;
    }

    // 2. Never accept JWTs or long-lived tokens in WebSocket URLs.
    for (const param of FORBIDDEN_QUERY_PARAMS) {
      if (url.searchParams.has(param)) {
        rejectUpgrade(
          socket,
          400,
          "Bad Request",
          "Do not pass access tokens in WebSocket URLs; use a single-use ticket.",
        );
        return;
      }
    }

    // 3. Validate Origin header.
    const originHeader = request.headers.origin;
    if (!isAllowedOrigin(originHeader, options.allowedOrigins, options.allowMissingOrigin)) {
      rejectUpgrade(socket, 403, "Forbidden", "Origin not allowed");
      return;
    }

    // 4. Validate required query parameters without ever logging ticket secrets.
    const boardId = url.searchParams.get("boardId")?.trim() ?? "";
    const ticket = url.searchParams.get("ticket")?.trim() ?? "";
    if (!boardId || !ticket) {
      rejectUpgrade(socket, 400, "Bad Request", "Missing boardId or ticket");
      return;
    }

    void (async () => {
      try {
        // 5. Atomically validate and consume single-use ticket.
        const consumed = await options.authAdapter.consumeTicket(ticket, boardId);
        if (!consumed) {
          rejectUpgrade(socket, 401, "Unauthorized", "Invalid, expired, or reused ticket");
          return;
        }

        // 6. Verify live board authorization and active session or share link.
        const principalContext =
          consumed.principalKind === "user"
            ? {
                principalKind: "user" as const,
                userId: consumed.user.id,
                sessionId: consumed.sessionId,
                shareLinkId: null,
              }
            : {
                principalKind: "share_link" as const,
                userId: null,
                sessionId: null,
                shareLinkId: consumed.shareLinkId,
              };

        const access = await options.authAdapter.checkBoardAccess(principalContext, boardId);
        if (!access.allowed) {
          rejectUpgrade(
            socket,
            access.isAuthExpired ? 401 : 403,
            access.isAuthExpired ? "Unauthorized" : "Forbidden",
            access.readOnlyReason ?? "Board access denied",
          );
          return;
        }

        const presenceUserId =
          consumed.principalKind === "user"
            ? consumed.user.id
            : `anon:${consumed.shareLinkId.slice(0, 8)}`;
        const presenceDisplayName =
          consumed.principalKind === "user" ? consumed.user.displayName : "Guest";

        // 7. Enforce per-board and per-user connection limits.
        const room = await getOrCreateRoom(boardId, consumed.workspaceId);
        if (room.getConnectionCount() >= options.maxConnectionsPerBoard) {
          rejectUpgrade(socket, 429, "Too Many Requests", "Board connection limit reached");
          return;
        }
        if (room.getUserConnectionCount(presenceUserId) >= options.maxConnectionsPerUserPerBoard) {
          rejectUpgrade(socket, 429, "Too Many Requests", "User connection limit reached for board");
          return;
        }

        if (socket.destroyed || closed) {
          return;
        }

        // 8. Upgrade accepted connection.
        wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
          const ctx = {
            id: randomUUID(),
            boardId,
            workspaceId: consumed.workspaceId,
            principalKind: consumed.principalKind,
            user: {
              id: presenceUserId,
              displayName: presenceDisplayName,
              color: getCollaboratorColor(presenceUserId),
            },
            sessionId: consumed.principalKind === "user" ? consumed.sessionId : null,
            shareLinkId: consumed.principalKind === "share_link" ? consumed.shareLinkId : null,
            access,
          };

          const conn: RoomConnection = room.addConnection(ws, ctx);

          ws.on("pong", () => {
            conn.isAlive = true;
          });

          ws.on("message", (data: RawData, isBinary: boolean) => {
            if (!isBinary) {
              room.handleNonBinaryMessage(conn);
              return;
            }
            room.handleMessage(conn, toUint8Array(data));
          });

          ws.on("close", () => {
            room.removeConnection(conn);
          });

          ws.on("error", (err: Error) => {
            logger.warn("[realtime] WebSocket connection error", {
              boardId,
              error: err.message,
            });
            room.removeConnection(conn);
          });
        });
      } catch (err) {
        logger.error("[realtime] WebSocket upgrade failed", {
          boardId,
          error: err instanceof Error ? err.message : String(err),
        });
        rejectUpgrade(socket, 500, "Internal Server Error", "WebSocket handshake failed");
      }
    })();
  };

  httpServer.on("upgrade", handleUpgrade);

  // Heartbeat loop to detect dead sockets and remove stale presence promptly.
  const heartbeatTimer = setInterval(() => {
    for (const room of rooms.values()) {
      for (const conn of Array.from(room.getConnections())) {
        if (!conn.isAlive) {
          room.removeConnection(conn);
          conn.ws.terminate();
          continue;
        }
        conn.isAlive = false;
        try {
          conn.ws.ping();
        } catch {
          room.removeConnection(conn);
        }
      }
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref();

  // Periodic safe compaction for active rooms with pending updates.
  const compactionTimer =
    compactionIntervalMs > 0
      ? setInterval(() => {
          for (const room of rooms.values()) {
            void room.compactIfNeeded();
          }
        }, compactionIntervalMs)
      : null;
  compactionTimer?.unref();

  // Wire optional cross-instance Redis pub/sub subscriptions.
  if (options.coordination) {
    const coordination = options.coordination;
    const handleRemoteBoardEvent = (event: RealtimeBoardEvent) => {
      const room = rooms.get(event.boardId);
      if (!room) {
        return;
      }
      if (event.type === "incremental_update") {
        const update = new Uint8Array(Buffer.from(event.updateBase64, "base64"));
        room.applyExternalUpdate(update, event.version, event.origin);
      } else if (event.type === "version_restored") {
        room.applyExternalRestore(
          event.objects,
          event.title,
          event.version,
          event.restoredFromVersion,
        );
      } else if (event.type === "comments_changed") {
        room.broadcastCommentsChanged({
          action: event.action,
          ...(event.commentId !== undefined ? { commentId: event.commentId } : {}),
          ...(event.parentId !== undefined ? { parentId: event.parentId } : {}),
        });
      } else if (event.type === "ai_jobs_changed") {
        room.broadcastAiJobsChanged({
          action: event.action,
          jobId: event.jobId,
        });
      }
    };

    void coordination
      .subscribeBoardEvents(handleRemoteBoardEvent)
      .then((unsub) => coordinationUnsubscribers.push(unsub))
      .catch((err: unknown) => {
        logger.warn("[realtime] Failed to subscribe to board events", {
          error: err instanceof Error ? err.message : String(err),
        });
      });

    void coordination
      .subscribeRevocations((event) => {
        void serverHandle.handleRevocation(event, false);
      })
      .then((unsub) => coordinationUnsubscribers.push(unsub))
      .catch((err: unknown) => {
        logger.warn("[realtime] Failed to subscribe to access revocations", {
          error: err instanceof Error ? err.message : String(err),
        });
      });

    void coordination
      .subscribeUserNotifications((event) => {
        if (event.userIds.length === 0) {
          return;
        }
        const userIdSet = new Set(event.userIds);
        for (const room of rooms.values()) {
          room.notifyUserNotifications(userIdSet, event.serverTime);
        }
      })
      .then((unsub) => coordinationUnsubscribers.push(unsub))
      .catch((err: unknown) => {
        logger.warn("[realtime] Failed to subscribe to notification events", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }

  const serverHandle: RealtimeWebSocketServer = {
    async notifyExternalUpdate(
      boardId: string,
      update: Uint8Array,
      version: number,
      origin: MutationSource = "api",
      publishToPeers = true,
    ): Promise<void> {
      const room = rooms.get(boardId);
      if (room) {
        room.applyExternalUpdate(update, version, origin);
      }
      if (publishToPeers && options.coordination) {
        await options.coordination
          .publishBoardEvent({
            type: "incremental_update",
            boardId,
            version,
            updateBase64: Buffer.from(update).toString("base64"),
            origin,
          })
          .catch((err: unknown) => {
            logger.warn("[realtime] Failed to publish external update", {
              boardId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      }
    },

    async notifyVersionRestored(
      boardId: string,
      objects: readonly BoardObject[],
      title: string | undefined,
      version: number,
      restoredFromVersion?: number,
      publishToPeers = true,
    ): Promise<void> {
      const room = rooms.get(boardId);
      if (room) {
        room.applyExternalRestore(objects, title, version, restoredFromVersion);
      }
      if (publishToPeers && options.coordination) {
        await options.coordination
          .publishBoardEvent({
            type: "version_restored",
            boardId,
            version,
            objects: [...objects],
            ...(title !== undefined ? { title } : {}),
            ...(restoredFromVersion !== undefined ? { restoredFromVersion } : {}),
          })
          .catch((err: unknown) => {
            logger.warn("[realtime] Failed to publish restore event", {
              boardId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      }
    },

    async notifyCommentsChanged(
      boardId: string,
      event: {
        action: CommentRealtimeAction;
        commentId?: string;
        parentId?: string | null;
      },
      publishToPeers = true,
    ): Promise<void> {
      const room = rooms.get(boardId);
      if (room) {
        room.broadcastCommentsChanged(event);
      }
      if (publishToPeers && options.coordination) {
        await options.coordination
          .publishBoardEvent({
            type: "comments_changed",
            boardId,
            action: event.action,
            ...(event.commentId !== undefined ? { commentId: event.commentId } : {}),
            ...(event.parentId !== undefined ? { parentId: event.parentId } : {}),
          })
          .catch((err: unknown) => {
            logger.warn("[realtime] Failed to publish comment change event", {
              boardId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      }
    },

    async notifyAiJobsChanged(
      boardId: string,
      event: {
        action: AiJobRealtimeAction;
        jobId: string;
      },
      publishToPeers = true,
    ): Promise<void> {
      const room = rooms.get(boardId);
      if (room) {
        room.broadcastAiJobsChanged(event);
      }
      if (publishToPeers && options.coordination) {
        await options.coordination
          .publishBoardEvent({
            type: "ai_jobs_changed",
            boardId,
            action: event.action,
            jobId: event.jobId,
          })
          .catch((err: unknown) => {
            logger.warn("[realtime] Failed to publish AI job change event", {
              boardId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      }
    },

    async notifyUsersNotificationsChanged(
      userIds: readonly string[],
      publishToPeers = true,
    ): Promise<void> {
      const uniqueIds = Array.from(new Set(userIds.filter((id) => id.length > 0)));
      if (uniqueIds.length === 0) {
        return;
      }
      const serverTime = new Date().toISOString();
      const userIdSet = new Set(uniqueIds);
      for (const room of rooms.values()) {
        room.notifyUserNotifications(userIdSet, serverTime);
      }
      if (publishToPeers && options.coordination) {
        await options.coordination
          .publishUserNotification({
            type: "notifications_changed",
            userIds: uniqueIds,
            serverTime,
          })
          .catch((err: unknown) => {
            logger.warn("[realtime] Failed to publish notification event", {
              error: err instanceof Error ? err.message : String(err),
            });
          });
      }
    },

    async handleRevocation(event: AccessRevocationEvent, publishToPeers = true): Promise<void> {
      await Promise.all(
        Array.from(rooms.values()).map((room) => room.handleRevocation(event)),
      );
      if (publishToPeers && options.coordination) {
        await options.coordination.publishRevocation(event).catch((err: unknown) => {
          logger.warn("[realtime] Failed to publish access revocation", {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
    },

    getStats(): RealtimeServerStats {
      const connectionsByBoard: Record<string, number> = {};
      let totalConnections = 0;
      for (const [boardId, room] of rooms.entries()) {
        const count = room.getConnectionCount();
        connectionsByBoard[boardId] = count;
        totalConnections += count;
      }
      return {
        activeRooms: rooms.size,
        totalConnections,
        connectionsByBoard,
      };
    },

    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      httpServer.off("upgrade", handleUpgrade);
      clearInterval(heartbeatTimer);
      if (compactionTimer) {
        clearInterval(compactionTimer);
      }
      for (const timer of idleTimers.values()) {
        clearTimeout(timer);
      }
      idleTimers.clear();

      for (const unsub of coordinationUnsubscribers) {
        await unsub().catch(() => {});
      }
      coordinationUnsubscribers.length = 0;

      const activeRooms = Array.from(rooms.values());
      rooms.clear();
      await Promise.allSettled(activeRooms.map((room) => room.destroy()));

      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });

      if (options.coordination) {
        await options.coordination.close().catch(() => {});
      }
    },
  };

  return serverHandle;
}
