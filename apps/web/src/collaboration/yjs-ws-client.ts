import { TRANSACTION_ORIGINS, type YjsBoardStore } from "@mirro/crdt";
import {
  REALTIME_WS_PATH,
  WS_MESSAGE_TYPE,
  type AiJobRealtimeAction,
  type AwarenessCursor,
  type CollaboratorPresenceUser,
  type CollaboratorState,
  type CommentRealtimeAction,
  type CreateWsTicketResponse,
  type RealtimeConnectionStatus,
  type RealtimeMetaMessage,
} from "@mirro/shared";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { ApiClientError } from "../api/mirro-api-client.js";

const DRAFT_STORAGE_PREFIX = "mirro:yjs-draft";
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 15_000;
const CURSOR_THROTTLE_MS = 50;

export interface WsTicketProvider {
  createWsTicket(boardId: string): Promise<CreateWsTicketResponse>;
}

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface CommentsChangedEvent {
  readonly boardId: string;
  readonly action: CommentRealtimeAction;
  readonly commentId?: string;
  readonly parentId?: string | null;
}

export interface AiJobsChangedEvent {
  readonly boardId: string;
  readonly action: AiJobRealtimeAction;
  readonly jobId: string;
}

export interface YjsWsClientCallbacks {
  readonly onVersionRestored?: (version: number, restoredFromVersion?: number) => void;
  readonly onCommentsChanged?: (event: CommentsChangedEvent) => void;
  readonly onAiJobsChanged?: (event: AiJobsChangedEvent) => void;
  readonly onNotificationCreated?: () => void;
  readonly onReconnected?: () => void;
}

export interface YjsWsClientOptions extends YjsWsClientCallbacks {
  readonly boardId: string;
  readonly store: YjsBoardStore;
  readonly ticketProvider: WsTicketProvider;
  readonly wsUrl?: string;
  readonly draftStorage?: KeyValueStorageLike | null;
  readonly cursorThrottleMs?: number;
}

export interface CollaborationSnapshot {
  readonly status: RealtimeConnectionStatus;
  readonly canEdit: boolean;
  readonly canComment: boolean;
  readonly readOnlyReason: string | null;
  readonly selfUser: CollaboratorPresenceUser | null;
  readonly collaborators: readonly CollaboratorState[];
  readonly syncedVersion: number | null;
  readonly lastSyncedAt: string | null;
  readonly error: string | null;
}

export type CollaborationListener = () => void;

/**
 * Derives the same-port WebSocket URL (`ws(s)://<host>:<port>/ws`) from the
 * configured REST API URL (or current window location). Never introduces a
 * separate WebSocket port.
 */
export function deriveWsUrl(apiBaseUrl?: string): string {
  const raw = apiBaseUrl?.trim();
  if (raw) {
    const parsed = new URL(raw);
    const protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${parsed.host}${REALTIME_WS_PATH}`;
  }
  if (typeof window !== "undefined" && window.location) {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}${REALTIME_WS_PATH}`;
  }
  return `ws://localhost:4000${REALTIME_WS_PATH}`;
}

export function getDefaultApiBaseUrl(): string {
  const envUrl =
    typeof import.meta !== "undefined" && import.meta.env
      ? (import.meta.env.VITE_API_URL as string | undefined)
      : undefined;
  return envUrl?.trim() || "http://localhost:4000";
}

export function computeReconnectDelayMs(attempt: number, randomValue = Math.random()): number {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempt)));
  const jitter = Math.round(exp * 0.2 * randomValue);
  return Math.min(MAX_BACKOFF_MS, exp + jitter);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function getDefaultDraftStorage(): KeyValueStorageLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function getDraftKey(boardId: string): string {
  return `${DRAFT_STORAGE_PREFIX}:${boardId}`;
}

function isRemoteOrigin(origin: unknown): boolean {
  return origin === TRANSACTION_ORIGINS.REMOTE_SYNC || origin === TRANSACTION_ORIGINS.HYDRATE;
}

/**
 * Yjs WebSocket collaboration client using `y-protocols/sync`,
 * `y-protocols/awareness`, and single-use REST-issued WebSocket tickets.
 *
 * Features:
 * - Same-port `/ws` transport (no JWTs in WebSocket URLs).
 * - State-vector-based sync and offline CRDT recovery drafts.
 * - Exponential backoff reconnection + `online`/`offline` listeners.
 * - Ephemeral live cursors, selection indicators, and user presence.
 */
export class YjsWsClient {
  private readonly boardId: string;
  private readonly store: YjsBoardStore;
  private readonly doc: Y.Doc;
  private readonly awareness: awarenessProtocol.Awareness;
  private readonly ticketProvider: WsTicketProvider;
  private readonly wsBaseUrl: string;
  private readonly draftStorage: KeyValueStorageLike | null;
  private readonly cursorThrottleMs: number;
  private onVersionRestored: YjsWsClientOptions["onVersionRestored"];
  private onCommentsChanged: YjsWsClientOptions["onCommentsChanged"];
  private onAiJobsChanged: YjsWsClientOptions["onAiJobsChanged"];
  private onNotificationCreated: YjsWsClientOptions["onNotificationCreated"];
  private onReconnected: YjsWsClientOptions["onReconnected"];
  private readonly listeners = new Set<CollaborationListener>();
  private hasConnectedOnce = false;

  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private cursorFlushTimer: number | null = null;
  private reconnectAttempt = 0;
  private pendingCursor: AwarenessCursor | null = null;
  private lastCursorSentAt = 0;
  private pendingSelectedIds: readonly string[] = [];
  private disposed = false;
  private hasOfflineEdits = false;
  private snapshot: CollaborationSnapshot = {
    status: "connecting",
    canEdit: false,
    canComment: false,
    readOnlyReason: null,
    selfUser: null,
    collaborators: [],
    syncedVersion: null,
    lastSyncedAt: null,
    error: null,
  };

  private readonly handleDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (this.disposed || isRemoteOrigin(origin) || update.byteLength === 0) {
      return;
    }

    if (!this.snapshot.canEdit) {
      return;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.snapshot.status !== "unauthorized") {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this.ws.send(encoding.toUint8Array(encoder));
      this.updateSnapshot({ status: "syncing" });
      return;
    }

    // Offline or reconnecting (editors only): persist local CRDT delta for merge on reconnect.
    this.hasOfflineEdits = true;
    this.saveOfflineDraft();
  };

  private readonly handleAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (this.disposed) {
      return;
    }

    if (origin === "local" && this.ws && this.ws.readyState === WebSocket.OPEN) {
      const changedClients = changes.added.concat(changes.updated, changes.removed);
      if (changedClients.length > 0) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.AWARENESS);
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients),
        );
        this.ws.send(encoding.toUint8Array(encoder));
      }
    }

    this.refreshCollaborators();
  };

  private readonly handleOnline = () => {
    if (this.disposed) {
      return;
    }
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    void this.connect();
  };

  private readonly handleOffline = () => {
    if (this.disposed) {
      return;
    }
    this.updateSnapshot({
      status: "offline",
      error: "You are offline. Changes are saved locally and will sync when reconnected.",
    });
  };

  constructor(options: YjsWsClientOptions) {
    this.boardId = options.boardId;
    this.store = options.store;
    this.doc = options.store.getDoc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.ticketProvider = options.ticketProvider;
    this.wsBaseUrl = options.wsUrl ?? deriveWsUrl(getDefaultApiBaseUrl());
    this.draftStorage =
      "draftStorage" in options ? (options.draftStorage ?? null) : getDefaultDraftStorage();
    this.cursorThrottleMs = options.cursorThrottleMs ?? CURSOR_THROTTLE_MS;
    this.onVersionRestored = options.onVersionRestored;
    this.onCommentsChanged = options.onCommentsChanged;
    this.onAiJobsChanged = options.onAiJobsChanged;
    this.onNotificationCreated = options.onNotificationCreated;
    this.onReconnected = options.onReconnected;

    // Restore any offline CRDT recovery draft so local edits merge on reconnect.
    this.loadOfflineDraft();

    this.doc.on("update", this.handleDocUpdate);
    this.awareness.on("update", this.handleAwarenessUpdate);

    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
      window.addEventListener("offline", this.handleOffline);
    }
  }

  private saveOfflineDraft(): void {
    if (!this.draftStorage) {
      return;
    }
    try {
      const encoded = Y.encodeStateAsUpdate(this.doc);
      this.draftStorage.setItem(getDraftKey(this.boardId), uint8ToBase64(encoded));
    } catch {
      // Ignore quota/storage errors while offline.
    }
  }

  private loadOfflineDraft(): void {
    if (!this.draftStorage) {
      return;
    }
    try {
      const raw = this.draftStorage.getItem(getDraftKey(this.boardId));
      if (!raw) {
        return;
      }
      const bytes = base64ToUint8(raw);
      if (bytes.byteLength > 0) {
        this.store.applyRemoteUpdate(bytes, TRANSACTION_ORIGINS.HYDRATE);
        this.hasOfflineEdits = true;
      }
    } catch {
      // Ignore corrupt recovery draft.
    }
  }

  private clearOfflineDraft(): void {
    this.hasOfflineEdits = false;
    if (!this.draftStorage) {
      return;
    }
    try {
      this.draftStorage.removeItem(getDraftKey(this.boardId));
    } catch {
      // Ignore storage cleanup errors.
    }
  }

  private updateSnapshot(patch: Partial<CollaborationSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private refreshCollaborators(): void {
    const collaborators: CollaboratorState[] = [];
    this.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.doc.clientID || !state || typeof state !== "object") {
        return;
      }
      const record = state as Record<string, unknown>;
      const user = record["user"] as CollaboratorPresenceUser | undefined;
      if (!user || typeof user.id !== "string" || typeof user.displayName !== "string") {
        return;
      }
      const cursorRaw = record["cursor"] as AwarenessCursor | null | undefined;
      const cursor =
        cursorRaw && typeof cursorRaw.x === "number" && typeof cursorRaw.y === "number"
          ? { x: cursorRaw.x, y: cursorRaw.y }
          : null;
      const selectedIds = Array.isArray(record["selectedIds"])
        ? record["selectedIds"].filter((id): id is string => typeof id === "string")
        : [];
      const activeTool =
        typeof record["activeTool"] === "string" ? record["activeTool"] : undefined;

      collaborators.push({
        clientId,
        user,
        cursor,
        selectedIds,
        ...(activeTool !== undefined ? { activeTool } : {}),
      });
    });

    collaborators.sort((a, b) => a.clientId - b.clientId);
    this.updateSnapshot({ collaborators });
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.snapshot.status === "unauthorized") {
      return;
    }
    this.clearReconnectTimer();
    const delay = computeReconnectDelayMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    if (typeof window !== "undefined") {
      this.reconnectTimer = window.setTimeout(() => {
        this.reconnectTimer = null;
        void this.connect();
      }, delay);
    }
  }

  private pushLocalAwareness(cursor: AwarenessCursor | null): void {
    const user = this.snapshot.selfUser;
    if (!user || this.disposed) {
      return;
    }
    this.awareness.setLocalState({
      user,
      cursor,
      selectedIds: [...this.pendingSelectedIds],
    });
  }

  setCursorWorld(cursor: AwarenessCursor | null): void {
    this.pendingCursor = cursor;
    if (this.disposed || !this.snapshot.selfUser) {
      return;
    }
    const now = Date.now();
    if (now - this.lastCursorSentAt >= this.cursorThrottleMs) {
      this.lastCursorSentAt = now;
      this.pushLocalAwareness(cursor);
      return;
    }
    if (this.cursorFlushTimer === null && typeof window !== "undefined") {
      this.cursorFlushTimer = window.setTimeout(() => {
        this.cursorFlushTimer = null;
        this.lastCursorSentAt = Date.now();
        this.pushLocalAwareness(this.pendingCursor);
      }, this.cursorThrottleMs);
    }
  }

  setSelectedIds(selectedIds: readonly string[]): void {
    this.pendingSelectedIds = selectedIds;
    if (this.disposed || !this.snapshot.selfUser) {
      return;
    }
    this.pushLocalAwareness(this.pendingCursor);
  }

  setCallbacks(callbacks: YjsWsClientCallbacks): void {
    this.onVersionRestored = callbacks.onVersionRestored;
    this.onCommentsChanged = callbacks.onCommentsChanged;
    this.onAiJobsChanged = callbacks.onAiJobsChanged;
    this.onNotificationCreated = callbacks.onNotificationCreated;
    this.onReconnected = callbacks.onReconnected;
  }

  async connect(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.clearReconnectTimer();

    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }

    this.updateSnapshot({
      status: this.reconnectAttempt > 0 ? "reconnecting" : "connecting",
      error: null,
    });

    let ticketRes: CreateWsTicketResponse;
    try {
      ticketRes = await this.ticketProvider.createWsTicket(this.boardId);
    } catch (err) {
      if (this.disposed) {
        return;
      }
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403 || err.status === 404)) {
        this.updateSnapshot({
          status: "unauthorized",
          error: err.message,
        });
        return;
      }
      const isOffline =
        (err instanceof ApiClientError && err.isNetworkError) ||
        (typeof navigator !== "undefined" && !navigator.onLine);
      this.updateSnapshot({
        status: isOffline ? "offline" : "error",
        error: err instanceof Error ? err.message : "Failed to obtain realtime connection ticket.",
      });
      this.scheduleReconnect();
      return;
    }

    if (this.disposed) {
      return;
    }

    const url = `${this.wsBaseUrl}?boardId=${encodeURIComponent(this.boardId)}&ticket=${encodeURIComponent(ticketRes.ticket)}`;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      if (this.disposed || this.ws !== ws) {
        return;
      }
      this.reconnectAttempt = 0;
      this.updateSnapshot({
        status: "syncing",
        canEdit: ticketRes.canEdit,
        error: null,
      });

      // Send Sync Step 1 (our state vector) so offline edits are merged cleanly.
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
      syncProtocol.writeSyncStep1(encoder, this.doc);
      ws.send(encoding.toUint8Array(encoder));
    };

    ws.onmessage = (event: MessageEvent) => {
      if (this.disposed || this.ws !== ws || !(event.data instanceof ArrayBuffer)) {
        return;
      }
      this.handleMessage(ws, new Uint8Array(event.data));
    };

    ws.onerror = () => {
      // Error details arrive through onclose.
    };

    ws.onclose = (event: CloseEvent) => {
      if (this.disposed || this.ws !== ws) {
        return;
      }
      this.ws = null;
      if (event.code === 4401 || event.code === 4403) {
        this.updateSnapshot({
          status: "unauthorized",
          error: event.reason || "Your access to this board was revoked.",
          collaborators: [],
        });
        return;
      }
      const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
      this.updateSnapshot({
        status: isOffline ? "offline" : "reconnecting",
        collaborators: [],
      });
      this.scheduleReconnect();
    };
  }

  private handleMessage(ws: WebSocket, raw: Uint8Array): void {
    const decoder = decoding.createDecoder(raw);
    const messageType = decoding.readVarUint(decoder);

    if (messageType === WS_MESSAGE_TYPE.SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
      const syncType = syncProtocol.readSyncMessage(
        decoder,
        encoder,
        this.doc,
        TRANSACTION_ORIGINS.REMOTE_SYNC,
      );
      if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(encoder));
      }
      if (syncType === syncProtocol.messageYjsSyncStep2) {
        this.updateSnapshot({
          status: "connected",
          error: null,
        });
        // If we had offline edits, wait for server sync_ack or clear only after push completes.
        if (!this.hasOfflineEdits) {
          this.clearOfflineDraft();
        }
      }
      return;
    }

    if (messageType === WS_MESSAGE_TYPE.AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(
        this.awareness,
        decoding.readVarUint8Array(decoder),
        "remote",
      );
      return;
    }

    if (messageType === WS_MESSAGE_TYPE.META) {
      const rawJson = decoding.readVarString(decoder);
      let message: RealtimeMetaMessage;
      try {
        message = JSON.parse(rawJson) as RealtimeMetaMessage;
      } catch {
        return;
      }
      this.handleMetaMessage(message);
    }
  }

  private handleMetaMessage(message: RealtimeMetaMessage): void {
    switch (message.type) {
      case "connection_ready": {
        const isReconnect = this.hasConnectedOnce;
        this.hasConnectedOnce = true;
        if (!message.canEdit) {
          this.hasOfflineEdits = false;
          this.clearOfflineDraft();
        }
        this.updateSnapshot({
          selfUser: message.user,
          canEdit: message.canEdit,
          canComment: message.canComment,
          readOnlyReason: message.readOnlyReason ?? null,
          syncedVersion: message.version,
          lastSyncedAt: message.serverTime,
          status: this.snapshot.status === "syncing" ? "connected" : this.snapshot.status,
          error: null,
        });
        this.pushLocalAwareness(this.pendingCursor);
        if (isReconnect) {
          this.onReconnected?.();
        }
        break;
      }
      case "sync_ack":
        this.clearOfflineDraft();
        this.updateSnapshot({
          status: "connected",
          syncedVersion: message.version,
          lastSyncedAt: message.savedAt,
          error: null,
        });
        break;
      case "permission_changed":
        if (!message.canEdit) {
          this.hasOfflineEdits = false;
          this.clearOfflineDraft();
        }
        this.updateSnapshot({
          canEdit: message.canEdit,
          canComment: message.canComment,
          readOnlyReason: message.readOnlyReason ?? null,
          ...(!message.canEdit && this.snapshot.status === "syncing" ? { status: "connected" } : {}),
        });
        break;
      case "version_restored":
        this.updateSnapshot({
          syncedVersion: message.version,
          status: "connected",
        });
        this.onVersionRestored?.(message.version, message.restoredFromVersion);
        break;
      case "comments_changed":
        this.onCommentsChanged?.({
          boardId: message.boardId,
          action: message.action,
          ...(message.commentId !== undefined ? { commentId: message.commentId } : {}),
          ...(message.parentId !== undefined ? { parentId: message.parentId } : {}),
        });
        break;
      case "ai_jobs_changed":
        this.onAiJobsChanged?.({
          boardId: message.boardId,
          action: message.action,
          jobId: message.jobId,
        });
        break;
      case "notification_created":
        this.onNotificationCreated?.();
        break;
      case "error": {
        const isReadOnlyError = message.code === "READ_ONLY" || message.code === "BOARD_ARCHIVED";
        if (isReadOnlyError) {
          this.hasOfflineEdits = false;
          this.clearOfflineDraft();
        }
        this.updateSnapshot({
          error: message.message,
          ...(isReadOnlyError
            ? {
                canEdit: false,
                readOnlyReason: message.message,
                ...(this.snapshot.status === "syncing" ? { status: "connected" } : {}),
              }
            : {}),
        });
        break;
      }
    }
  }

  reconnectNow(): void {
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    void this.connect();
  }

  readonly getSnapshot = (): CollaborationSnapshot => {
    return this.snapshot;
  };

  readonly subscribe = (listener: CollaborationListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearReconnectTimer();
    if (this.cursorFlushTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.cursorFlushTimer);
      this.cursorFlushTimer = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
      window.removeEventListener("offline", this.handleOffline);
    }
    this.doc.off("update", this.handleDocUpdate);
    this.awareness.off("update", this.handleAwarenessUpdate);
    try {
      this.awareness.setLocalState(null);
    } catch {
      // Ignore cleanup errors.
    }
    this.awareness.destroy();
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close(1000, "Client disconnected");
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
    this.listeners.clear();
  }
}
