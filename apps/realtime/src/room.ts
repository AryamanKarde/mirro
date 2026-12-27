import {
  TRANSACTION_ORIGINS,
  createBoardDoc,
  inspectUpdateObjectDiff,
  replaceObjects,
  type MutationSource,
} from "@mirro/crdt";
import {
  WS_MESSAGE_TYPE,
  type AccessRevocationEvent,
  type AiJobRealtimeAction,
  type BoardObject,
  type CollaboratorPresenceUser,
  type CommentRealtimeAction,
  type RealtimeMetaMessage,
} from "@mirro/shared";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type WebSocket from "ws";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type {
  BoardRealtimeAccess,
  RealtimeAuthAdapter,
  RealtimeConnectionContext,
  RealtimeDocumentStore,
  RealtimeLogger,
} from "./types.js";

const WS_OPEN = 1;
const MAX_AWARENESS_SELECTED_IDS = 500;
const WS_CLOSE_PERMISSION_REVOKED = 4403;
const WS_CLOSE_SESSION_REVOKED = 4401;
const WS_CLOSE_RATE_LIMITED = 4429;
const WS_CLOSE_UNSUPPORTED_DATA = 1003;
const DEFAULT_MAX_MESSAGES_PER_SECOND = 40;
const DEFAULT_MAX_AWARENESS_PER_SECOND = 30;
const DEFAULT_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const MAX_NON_BINARY_STRIKES = 3;
const MAX_RATE_LIMIT_STRIKES = 10;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

function consumeToken(bucket: TokenBucketState, ratePerSec: number, nowMs: number): boolean {
  const burst = Math.max(ratePerSec * 2, 10);
  const elapsedSec = Math.max(0, (nowMs - bucket.lastRefillMs) / 1000);
  if (elapsedSec > 0) {
    bucket.tokens = Math.min(burst, bucket.tokens + elapsedSec * ratePerSec);
    bucket.lastRefillMs = nowMs;
  }
  if (bucket.tokens < 1) {
    return false;
  }
  bucket.tokens -= 1;
  return true;
}

export interface RoomConnection {
  readonly ws: WebSocket;
  readonly ctx: RealtimeConnectionContext;
  readonly controlledClientIds: Set<number>;
  readonly syncBucket: TokenBucketState;
  readonly awarenessBucket: TokenBucketState;
  rateLimitStrikes: number;
  nonBinaryStrikes: number;
  isAlive: boolean;
}

export interface BoardRoomDeps {
  readonly boardId: string;
  workspaceId: string;
  readonly documentStore: RealtimeDocumentStore;
  readonly authAdapter: RealtimeAuthAdapter;
  readonly logger: RealtimeLogger;
  readonly maxMessagesPerSecond?: number;
  readonly maxAwarenessPerSecond?: number;
  readonly maxBufferedBytes?: number;
  readonly onPersistedUpdate?: (
    boardId: string,
    update: Uint8Array,
    version: number,
    origin: MutationSource,
  ) => void;
  readonly onEmpty?: (boardId: string) => void;
}

function encodeMetaMessage(message: RealtimeMetaMessage): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.META);
  encoding.writeVarString(encoder, JSON.stringify(message));
  return encoding.toUint8Array(encoder);
}

function sendBinary(
  ws: WebSocket,
  payload: Uint8Array,
  options?: { maxBufferedBytes?: number; droppable?: boolean; onStalled?: () => void },
): void {
  if (ws.readyState !== WS_OPEN) {
    return;
  }
  const maxBuffered = options?.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  if (ws.bufferedAmount > maxBuffered) {
    if (options?.droppable) {
      return;
    }
    options?.onStalled?.();
    return;
  }
  if (options?.droppable && ws.bufferedAmount > maxBuffered * 0.5) {
    return;
  }
  ws.send(payload);
}

function sendMeta(ws: WebSocket, message: RealtimeMetaMessage): void {
  sendBinary(ws, encodeMetaMessage(message));
}

function sanitizeCursor(value: unknown): { x: number; y: number } | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const x = (value as { x?: unknown }).x;
  const y = (value as { y?: unknown }).y;
  if (typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)) {
    return { x, y };
  }
  return null;
}

function sanitizeSelectedIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0 && item.length <= 128) {
      result.push(item);
      if (result.length >= MAX_AWARENESS_SELECTED_IDS) {
        break;
      }
    }
  }
  return result;
}

/**
 * Authoritative in-memory Y.Doc room for a single collaborative board.
 *
 * Durability invariant:
 * Incoming client updates enter a serialized per-board write queue. Each update
 * is permission-checked against live access rights, durably persisted to
 * PostgreSQL FIRST, and ONLY THEN applied to `this.doc`, broadcast to peers,
 * and acknowledged to the sender with `sync_ack`.
 */
export class BoardRoom {
  readonly boardId: string;
  workspaceId: string;
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;

  private readonly documentStore: RealtimeDocumentStore;
  private readonly authAdapter: RealtimeAuthAdapter;
  private readonly logger: RealtimeLogger;
  private readonly maxMessagesPerSecond: number;
  private readonly maxAwarenessPerSecond: number;
  private readonly maxBufferedBytes: number;
  private readonly onPersistedUpdate: BoardRoomDeps["onPersistedUpdate"];
  private readonly onEmpty: BoardRoomDeps["onEmpty"];

  private readonly connections = new Set<RoomConnection>();
  private version = 1;
  private hasUncompactedWrites = false;
  private writeChain: Promise<void> = Promise.resolve();
  private lastActivityAt = Date.now();
  private destroyed = false;

  private sendWithBackpressure(conn: RoomConnection, payload: Uint8Array, droppable = false): void {
    sendBinary(conn.ws, payload, {
      maxBufferedBytes: this.maxBufferedBytes,
      droppable,
      onStalled: () => {
        this.logger.warn("[realtime] Terminating slow/stalled WebSocket client (backpressure)", {
          boardId: this.boardId,
          bufferedAmount: conn.ws.bufferedAmount,
        });
        this.removeConnection(conn);
        conn.ws.terminate();
      },
    });
  }

  private readonly handleDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (this.destroyed || origin === TRANSACTION_ORIGINS.HYDRATE) {
      return;
    }

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const payload = encoding.toUint8Array(encoder);

    for (const conn of Array.from(this.connections)) {
      this.sendWithBackpressure(conn, payload, false);
    }
  };

  private readonly handleAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (this.destroyed) {
      return;
    }
    const changedClients = changes.added.concat(changes.updated, changes.removed);
    if (changedClients.length === 0) {
      return;
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients),
    );
    const payload = encoding.toUint8Array(encoder);

    for (const conn of Array.from(this.connections)) {
      if (origin === conn) {
        continue;
      }
      // Ephemeral cursor/presence updates are safely droppable under congestion.
      this.sendWithBackpressure(conn, payload, true);
    }
  };

  private constructor(deps: BoardRoomDeps, doc: Y.Doc, version: number) {
    this.boardId = deps.boardId;
    this.workspaceId = deps.workspaceId;
    this.documentStore = deps.documentStore;
    this.authAdapter = deps.authAdapter;
    this.logger = deps.logger;
    this.maxMessagesPerSecond = deps.maxMessagesPerSecond ?? DEFAULT_MAX_MESSAGES_PER_SECOND;
    this.maxAwarenessPerSecond = deps.maxAwarenessPerSecond ?? DEFAULT_MAX_AWARENESS_PER_SECOND;
    this.maxBufferedBytes = deps.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
    this.onPersistedUpdate = deps.onPersistedUpdate;
    this.onEmpty = deps.onEmpty;
    this.doc = doc;
    this.version = version;
    this.awareness = new awarenessProtocol.Awareness(this.doc);

    this.doc.on("update", this.handleDocUpdate);
    this.awareness.on("update", this.handleAwarenessUpdate);
  }

  static async create(deps: BoardRoomDeps): Promise<BoardRoom> {
    const state = await deps.documentStore.loadState(deps.boardId);
    const doc = createBoardDoc();
    if (state.snapshot.byteLength > 0) {
      Y.applyUpdate(doc, state.snapshot, TRANSACTION_ORIGINS.HYDRATE);
    }
    for (const update of state.updates) {
      if (update.byteLength > 0) {
        Y.applyUpdate(doc, update, TRANSACTION_ORIGINS.HYDRATE);
      }
    }
    const room = new BoardRoom(deps, doc, state.version);
    room.hasUncompactedWrites = state.updates.length > 0;
    return room;
  }

  getVersion(): number {
    return this.version;
  }

  getConnectionCount(): number {
    return this.connections.size;
  }

  getUserConnectionCount(userId: string): number {
    let count = 0;
    for (const conn of this.connections) {
      if (conn.ctx.user.id === userId) {
        count += 1;
      }
    }
    return count;
  }

  getLastActivityAt(): number {
    return this.lastActivityAt;
  }

  getConnections(): ReadonlySet<RoomConnection> {
    return this.connections;
  }

  addConnection(ws: WebSocket, ctx: RealtimeConnectionContext): RoomConnection {
    const now = Date.now();
    const conn: RoomConnection = {
      ws,
      ctx,
      controlledClientIds: new Set<number>(),
      syncBucket: { tokens: this.maxMessagesPerSecond * 2, lastRefillMs: now },
      awarenessBucket: { tokens: this.maxAwarenessPerSecond * 2, lastRefillMs: now },
      rateLimitStrikes: 0,
      nonBinaryStrikes: 0,
      isAlive: true,
    };
    this.connections.add(conn);
    this.lastActivityAt = now;

    // 1. Send metadata handshake containing server-verified user & permissions
    sendMeta(ws, {
      type: "connection_ready",
      boardId: this.boardId,
      user: ctx.user,
      canEdit: ctx.access.canEdit && !ctx.access.isArchived,
      canComment: ctx.access.canComment,
      ...(ctx.access.readOnlyReason ? { readOnlyReason: ctx.access.readOnlyReason } : {}),
      version: this.version,
      serverTime: new Date().toISOString(),
    });

    // 2. Initiate Yjs Sync Step 1 so client immediately receives full diff
    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, WS_MESSAGE_TYPE.SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, this.doc);
    sendBinary(ws, encoding.toUint8Array(syncEncoder));

    // 3. Send current ephemeral awareness states (live cursors & selections)
    const awarenessStates = this.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, WS_MESSAGE_TYPE.AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          this.awareness,
          Array.from(awarenessStates.keys()),
        ),
      );
      sendBinary(ws, encoding.toUint8Array(awarenessEncoder));
    }

    return conn;
  }

  removeConnection(conn: RoomConnection): void {
    if (!this.connections.delete(conn)) {
      return;
    }
    this.lastActivityAt = Date.now();
    if (conn.controlledClientIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(
        this.awareness,
        Array.from(conn.controlledClientIds),
        conn,
      );
      conn.controlledClientIds.clear();
    }
    if (this.connections.size === 0) {
      this.onEmpty?.(this.boardId);
    }
  }

  handleNonBinaryMessage(conn: RoomConnection): void {
    conn.nonBinaryStrikes += 1;
    sendMeta(conn.ws, {
      type: "error",
      code: "INVALID_MESSAGE_TYPE",
      message: "Binary Yjs protocol frames are required.",
    });
    if (conn.nonBinaryStrikes >= MAX_NON_BINARY_STRIKES) {
      this.removeConnection(conn);
      conn.ws.close(WS_CLOSE_UNSUPPORTED_DATA, "Non-binary frames rejected");
    }
  }

  handleMessage(conn: RoomConnection, rawData: Uint8Array): void {
    if (this.destroyed || rawData.byteLength === 0) {
      return;
    }
    const now = Date.now();
    this.lastActivityAt = now;

    let decoder: decoding.Decoder;
    try {
      decoder = decoding.createDecoder(rawData);
      const messageType = decoding.readVarUint(decoder);

      switch (messageType) {
        case WS_MESSAGE_TYPE.SYNC:
          if (!consumeToken(conn.syncBucket, this.maxMessagesPerSecond, now)) {
            conn.rateLimitStrikes += 1;
            sendMeta(conn.ws, {
              type: "error",
              code: "RATE_LIMITED",
              message: "Sync update rate limit exceeded. Slow down briefly.",
            });
            if (conn.rateLimitStrikes >= MAX_RATE_LIMIT_STRIKES) {
              this.removeConnection(conn);
              conn.ws.close(WS_CLOSE_RATE_LIMITED, "Rate limit exceeded");
            }
            return;
          }
          conn.rateLimitStrikes = Math.max(0, conn.rateLimitStrikes - 1);
          this.handleSyncMessage(conn, decoder);
          break;
        case WS_MESSAGE_TYPE.AWARENESS:
          if (!consumeToken(conn.awarenessBucket, this.maxAwarenessPerSecond, now)) {
            // Silently drop excess ephemeral cursor/presence frames to preserve responsiveness.
            return;
          }
          this.handleIncomingAwareness(conn, decoding.readVarUint8Array(decoder));
          break;
        default:
          sendMeta(conn.ws, {
            type: "error",
            code: "INVALID_MESSAGE_TYPE",
            message: "Unsupported WebSocket message type",
          });
          break;
      }
    } catch {
      sendMeta(conn.ws, {
        type: "error",
        code: "MALFORMED_MESSAGE",
        message: "Malformed collaborative message",
      });
    }
  }

  private handleSyncMessage(conn: RoomConnection, decoder: decoding.Decoder): void {
    const syncMessageType = decoding.readVarUint(decoder);

    if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
      if (!conn.ctx.access.allowed) {
        this.removeConnection(conn);
        conn.ws.close(WS_CLOSE_PERMISSION_REVOKED, "Access revoked");
        return;
      }
      const stateVector = decoding.readVarUint8Array(decoder);
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
      syncProtocol.writeSyncStep2(encoder, this.doc, stateVector);
      sendBinary(conn.ws, encoding.toUint8Array(encoder));
      return;
    }

    if (
      syncMessageType === syncProtocol.messageYjsSyncStep2 ||
      syncMessageType === syncProtocol.messageYjsUpdate
    ) {
      const update = decoding.readVarUint8Array(decoder);
      if (update.byteLength === 0) {
        return;
      }
      this.enqueueClientUpdate(conn, update);
      return;
    }

    sendMeta(conn.ws, {
      type: "error",
      code: "INVALID_SYNC_MESSAGE",
      message: "Unsupported sync message subtype",
    });
  }

  /**
   * Serializes incoming client CRDT updates through a single per-board queue:
   * 1. Check live permissions (and inspect object diff if partial).
   * 2. Persist durably in PostgreSQL BEFORE mutating live `this.doc`.
   * 3. Apply to `this.doc` (broadcasting to all connected clients) & emit `sync_ack`.
   */
  private enqueueClientUpdate(conn: RoomConnection, update: Uint8Array): void {
    this.writeChain = this.writeChain
      .then(async () => {
        if (this.destroyed || !this.connections.has(conn)) {
          return;
        }

        // Always re-verify live server-side authorization before accepting a mutation.
        // Never rely solely on permissions captured when the socket initially connected.
        const prevAccess = conn.ctx.access;
        let access: BoardRealtimeAccess;
        try {
          access = await this.authAdapter.checkBoardAccess(
            {
              principalKind: conn.ctx.principalKind,
              userId: conn.ctx.principalKind === "user" ? conn.ctx.user.id : null,
              sessionId: conn.ctx.sessionId,
              shareLinkId: conn.ctx.shareLinkId,
            },
            this.boardId,
          );
        } catch (err) {
          this.logger.warn("[realtime] Live permission check failed during update", {
            boardId: this.boardId,
            error: err instanceof Error ? err.message : String(err),
          });
          sendMeta(conn.ws, {
            type: "error",
            code: "FORBIDDEN",
            message: "Unable to verify permissions for this board.",
          });
          this.removeConnection(conn);
          conn.ws.close(WS_CLOSE_PERMISSION_REVOKED, "Access verification failed");
          return;
        }

        if (!access.allowed) {
          sendMeta(conn.ws, {
            type: "error",
            code: access.isAuthExpired ? "UNAUTHORIZED" : "FORBIDDEN",
            message: access.readOnlyReason ?? "Your access to this board has been revoked.",
          });
          this.removeConnection(conn);
          conn.ws.close(
            access.isAuthExpired ? WS_CLOSE_SESSION_REVOKED : WS_CLOSE_PERMISSION_REVOKED,
            access.isAuthExpired ? "Session revoked" : "Access revoked",
          );
          return;
        }

        const accessChanged =
          prevAccess.canEdit !== access.canEdit ||
          prevAccess.canCreate !== access.canCreate ||
          prevAccess.canUpdate !== access.canUpdate ||
          prevAccess.canDelete !== access.canDelete ||
          prevAccess.canReorder !== access.canReorder ||
          prevAccess.canComment !== access.canComment ||
          prevAccess.isArchived !== access.isArchived ||
          prevAccess.readOnlyReason !== access.readOnlyReason;

        conn.ctx.access = access;
        if (accessChanged) {
          sendMeta(conn.ws, {
            type: "permission_changed",
            canEdit: access.canEdit && !access.isArchived,
            canComment: access.canComment,
            ...(access.readOnlyReason ? { readOnlyReason: access.readOnlyReason } : {}),
          });
        }

        // Fast reject for read-only connections or archived boards
        if (access.isArchived || !access.canEdit) {
          sendMeta(conn.ws, {
            type: "error",
            code: access.isArchived ? "BOARD_ARCHIVED" : "READ_ONLY",
            message: access.readOnlyReason ?? "You do not have permission to edit this board.",
          });
          return;
        }

        // Fine-grained diff check if a custom role only holds a subset of object perms
        let diff: { added: number; updated: number; deleted: number; metaChanged: boolean };
        try {
          diff = inspectUpdateObjectDiff(this.doc, update);
        } catch {
          sendMeta(conn.ws, {
            type: "error",
            code: "INVALID_UPDATE",
            message: "Rejected malformed Yjs document update.",
          });
          return;
        }

        if (diff.added === 0 && diff.updated === 0 && diff.deleted === 0 && !diff.metaChanged) {
          // Idempotent/duplicate update (already contained in doc state); acknowledge cleanly.
          sendMeta(conn.ws, {
            type: "sync_ack",
            version: this.version,
            savedAt: new Date().toISOString(),
          });
          return;
        }

        if (diff.added > 0 && !access.canCreate) {
          sendMeta(conn.ws, {
            type: "error",
            code: "FORBIDDEN",
            message: "Missing permission: object.create",
          });
          return;
        }
        if (diff.updated > 0 && !access.canUpdate) {
          sendMeta(conn.ws, {
            type: "error",
            code: "FORBIDDEN",
            message: "Missing permission: object.update",
          });
          return;
        }
        if (diff.deleted > 0 && !access.canDelete) {
          sendMeta(conn.ws, {
            type: "error",
            code: "FORBIDDEN",
            message: "Missing permission: object.delete",
          });
          return;
        }

        // 1. Durable persistence first
        let persisted;
        try {
          persisted = await this.documentStore.appendUpdate(this.boardId, {
            update,
            origin: "browser",
            actorId: conn.ctx.principalKind === "user" ? conn.ctx.user.id : null,
          });
        } catch (err) {
          this.logger.error("[realtime] Failed to persist board update", {
            boardId: this.boardId,
            error: err instanceof Error ? err.message : String(err),
          });
          sendMeta(conn.ws, {
            type: "error",
            code: "PERSISTENCE_FAILED",
            message: "Failed to persist change. Please retry.",
          });
          return;
        }

        // 2. Apply to authoritative in-memory Y.Doc (triggers broadcast to peers)
        this.version = persisted.version;
        this.hasUncompactedWrites = !persisted.compacted;
        Y.applyUpdate(this.doc, update, TRANSACTION_ORIGINS.REMOTE_SYNC);

        // 3. Acknowledge durable persistence to sender
        sendMeta(conn.ws, {
          type: "sync_ack",
          version: persisted.version,
          savedAt: persisted.updatedAt.toISOString(),
        });

        // 4. Fan out to sibling server instances (if Redis coordination is enabled)
        this.onPersistedUpdate?.(this.boardId, update, persisted.version, "browser");
      })
      .catch((err: unknown) => {
        this.logger.error("[realtime] Unhandled error in room write queue", {
          boardId: this.boardId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }

  /**
   * Decodes incoming awareness update, verifies client identity fields against
   * the authenticated connection context so users cannot spoof display names or
   * user IDs, and broadcasts the sanitized ephemeral state.
   */
  private handleIncomingAwareness(conn: RoomConnection, update: Uint8Array): void {
    const decoder = decoding.createDecoder(update);
    const len = decoding.readVarUint(decoder);
    if (len > 16) {
      return;
    }

    const sanitizedEntries: { clientId: number; clock: number; state: Record<string, unknown> | null }[] = [];

    for (let i = 0; i < len; i += 1) {
      const clientId = decoding.readVarUint(decoder);
      const clock = decoding.readVarUint(decoder);
      const rawStateJson = decoding.readVarString(decoder);

      // Track controlled clientIds for automatic disconnect cleanup.
      const prevMeta = this.awareness.meta.get(clientId);
      if (prevMeta && prevMeta.clock >= clock) {
        continue;
      }

      if (rawStateJson === "null") {
        conn.controlledClientIds.delete(clientId);
        sanitizedEntries.push({ clientId, clock, state: null });
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawStateJson);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") {
        continue;
      }

      conn.controlledClientIds.add(clientId);
      const record = parsed as Record<string, unknown>;
      const verifiedUser: CollaboratorPresenceUser = {
        id: conn.ctx.user.id,
        displayName: conn.ctx.user.displayName,
        color: conn.ctx.user.color,
      };
      const sanitizedState: Record<string, unknown> = {
        user: verifiedUser,
        cursor: sanitizeCursor(record["cursor"]),
        selectedIds: sanitizeSelectedIds(record["selectedIds"]),
      };
      if (typeof record["activeTool"] === "string" && record["activeTool"].length <= 64) {
        sanitizedState["activeTool"] = record["activeTool"];
      }

      sanitizedEntries.push({ clientId, clock, state: sanitizedState });
    }

    if (sanitizedEntries.length === 0) {
      return;
    }

    const reEncoder = encoding.createEncoder();
    encoding.writeVarUint(reEncoder, sanitizedEntries.length);
    for (const entry of sanitizedEntries) {
      encoding.writeVarUint(reEncoder, entry.clientId);
      encoding.writeVarUint(reEncoder, entry.clock);
      encoding.writeVarString(reEncoder, JSON.stringify(entry.state));
    }

    awarenessProtocol.applyAwarenessUpdate(this.awareness, encoding.toUint8Array(reEncoder), conn);
  }

  /**
   * Applies an already-persisted incremental CRDT update originating outside
   * this WebSocket room (e.g., REST API, AI worker, or another server instance).
   */
  applyExternalUpdate(update: Uint8Array, version: number, origin: MutationSource = "api"): void {
    if (this.destroyed || update.byteLength === 0) {
      return;
    }
    this.version = Math.max(this.version, version);
    this.hasUncompactedWrites = true;
    Y.applyUpdate(this.doc, update, origin);
  }

  /**
   * Applies a snapshot restore by computing a CRDT delta from the current live
   * doc state to the restored snapshot so all already-connected peers converge
   * cleanly without resurrecting deleted objects.
   */
  applyExternalRestore(
    objects: readonly BoardObject[],
    title: string | undefined,
    version: number,
    restoredFromVersion?: number,
  ): void {
    if (this.destroyed) {
      return;
    }
    this.version = Math.max(this.version, version);
    this.hasUncompactedWrites = false;
    replaceObjects(this.doc, objects, title, TRANSACTION_ORIGINS.SYSTEM);

    const notice = encodeMetaMessage({
      type: "version_restored",
      version: this.version,
      ...(restoredFromVersion !== undefined ? { restoredFromVersion } : {}),
    });
    for (const conn of this.connections) {
      sendBinary(conn.ws, notice);
    }
  }

  /**
   * Broadcasts a lightweight comment-change invalidation event to all active
   * sockets in the room. Clients fetch authorized relational threads via REST.
   */
  broadcastCommentsChanged(event: {
    action: CommentRealtimeAction;
    commentId?: string;
    parentId?: string | null;
  }): void {
    if (this.destroyed || this.connections.size === 0) {
      return;
    }
    const payload = encodeMetaMessage({
      type: "comments_changed",
      boardId: this.boardId,
      action: event.action,
      ...(event.commentId !== undefined ? { commentId: event.commentId } : {}),
      ...(event.parentId !== undefined ? { parentId: event.parentId } : {}),
    });
    for (const conn of this.connections) {
      sendBinary(conn.ws, payload);
    }
  }

  /**
   * Broadcasts a lightweight AI-job invalidation event to all active sockets in
   * the room so every collaborator's AI panel/history updates immediately when
   * an AI proposal is applied or undone.
   */
  broadcastAiJobsChanged(event: { action: AiJobRealtimeAction; jobId: string }): void {
    if (this.destroyed || this.connections.size === 0) {
      return;
    }
    const payload = encodeMetaMessage({
      type: "ai_jobs_changed",
      boardId: this.boardId,
      action: event.action,
      jobId: event.jobId,
    });
    for (const conn of this.connections) {
      sendBinary(conn.ws, payload);
    }
  }

  /**
   * Sends a lightweight notification signal strictly to authenticated user
   * connections matching `userIds` (never share-link guests or other users).
   */
  notifyUserNotifications(userIdSet: ReadonlySet<string>, serverTime: string): void {
    if (this.destroyed || this.connections.size === 0 || userIdSet.size === 0) {
      return;
    }
    const payload = encodeMetaMessage({
      type: "notification_created",
      serverTime,
    });
    for (const conn of this.connections) {
      if (conn.ctx.principalKind === "user" && userIdSet.has(conn.ctx.user.id)) {
        sendBinary(conn.ws, payload);
      }
    }
  }

  /**
   * Re-evaluates live permissions for connections impacted by an authorization
   * or session revocation event, closing revoked sockets immediately.
   */
  async handleRevocation(event: AccessRevocationEvent): Promise<void> {
    if (this.destroyed) {
      return;
    }

    if (event.type === "board_deleted") {
      if (event.boardId !== this.boardId) {
        return;
      }
      for (const conn of Array.from(this.connections)) {
        this.removeConnection(conn);
        conn.ws.close(WS_CLOSE_PERMISSION_REVOKED, "Board deleted");
      }
      return;
    }

    if (event.type === "share_link_revoked") {
      if (event.boardId !== this.boardId) {
        return;
      }
      for (const conn of Array.from(this.connections)) {
        if (
          conn.ctx.principalKind === "share_link" &&
          conn.ctx.shareLinkId === event.shareLinkId
        ) {
          this.removeConnection(conn);
          conn.ws.close(WS_CLOSE_PERMISSION_REVOKED, "Share link revoked");
        }
      }
      return;
    }

    const impacted: RoomConnection[] = [];
    for (const conn of this.connections) {
      if (event.type === "session_revoked") {
        if (
          conn.ctx.principalKind === "user" &&
          conn.ctx.user.id === event.userId &&
          (!event.sessionId || conn.ctx.sessionId === event.sessionId)
        ) {
          impacted.push(conn);
        }
      } else if (event.type === "board_access_mode_changed") {
        if (event.boardId === this.boardId) {
          impacted.push(conn);
        }
      } else if (event.type === "board_archive_changed") {
        if (event.boardId === this.boardId) {
          impacted.push(conn);
        }
      } else if (event.type === "board_moved") {
        if (event.boardId === this.boardId) {
          this.workspaceId = event.workspaceId;
          impacted.push(conn);
        }
      } else if (event.type === "board_grant_removed") {
        if (
          event.boardId === this.boardId &&
          conn.ctx.principalKind === "user" &&
          event.userId === conn.ctx.user.id
        ) {
          impacted.push(conn);
        }
      } else if (event.type === "workspace_membership_removed") {
        if (
          event.workspaceId === this.workspaceId &&
          conn.ctx.principalKind === "user" &&
          conn.ctx.user.id === event.userId
        ) {
          impacted.push(conn);
        }
      } else if (event.type === "role_assignment_changed") {
        const matchesScope =
          (event.scope === "BOARD" && event.boardId === this.boardId) ||
          (event.scope === "WORKSPACE" && event.workspaceId === this.workspaceId);
        if (
          matchesScope &&
          conn.ctx.principalKind === "user" &&
          conn.ctx.user.id === event.userId
        ) {
          impacted.push(conn);
        }
      }
    }

    for (const conn of impacted) {
      if (event.type === "session_revoked") {
        this.removeConnection(conn);
        conn.ws.close(WS_CLOSE_SESSION_REVOKED, "Session revoked");
        continue;
      }

      try {
        const nextAccess: BoardRealtimeAccess = await this.authAdapter.checkBoardAccess(
          {
            principalKind: conn.ctx.principalKind,
            userId: conn.ctx.principalKind === "user" ? conn.ctx.user.id : null,
            sessionId: conn.ctx.sessionId,
            shareLinkId: conn.ctx.shareLinkId,
          },
          this.boardId,
        );
        if (!nextAccess.allowed) {
          this.removeConnection(conn);
          conn.ws.close(
            nextAccess.isAuthExpired ? WS_CLOSE_SESSION_REVOKED : WS_CLOSE_PERMISSION_REVOKED,
            nextAccess.isAuthExpired ? "Session revoked" : "Access revoked",
          );
          continue;
        }
        conn.ctx.access = nextAccess;
        sendMeta(conn.ws, {
          type: "permission_changed",
          canEdit: nextAccess.canEdit && !nextAccess.isArchived,
          canComment: nextAccess.canComment,
          ...(nextAccess.readOnlyReason ? { readOnlyReason: nextAccess.readOnlyReason } : {}),
        });
      } catch {
        this.removeConnection(conn);
        conn.ws.close(WS_CLOSE_PERMISSION_REVOKED, "Access verification failed");
      }
    }
  }

  /**
   * Triggers safe PostgreSQL compaction if this room has uncompacted updates.
   */
  async compactIfNeeded(): Promise<void> {
    if (this.destroyed || !this.hasUncompactedWrites) {
      return;
    }
    try {
      const result = await this.documentStore.compact(this.boardId, null);
      if (result.compacted) {
        this.hasUncompactedWrites = false;
        this.version = Math.max(this.version, result.version);
      }
    } catch (err) {
      this.logger.warn("[realtime] Periodic compaction failed", {
        boardId: this.boardId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async flushWrites(): Promise<void> {
    await this.writeChain;
  }

  async destroy(): Promise<void> {
    if (this.destroyed) {
      return;
    }
    await this.writeChain;
    this.destroyed = true;
    for (const conn of Array.from(this.connections)) {
      this.removeConnection(conn);
      try {
        conn.ws.close(1001, "Server shutting down");
      } catch {
        // Ignore close errors during shutdown.
      }
    }
    this.doc.off("update", this.handleDocUpdate);
    this.awareness.off("update", this.handleAwarenessUpdate);
    this.awareness.destroy();
    this.doc.destroy();
  }
}
