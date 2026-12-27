import {
  TRANSACTION_ORIGINS,
  createBoardDoc,
  createYjsBoardStore,
} from "@mirro/crdt";
import { WS_MESSAGE_TYPE, type RealtimeMetaMessage, type StickyNoteObject } from "@mirro/shared";
import * as encoding from "lib0/encoding";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { YjsWsClient, computeReconnectDelayMs, deriveWsUrl } from "./yjs-ws-client.js";

function makeNote(id: string, text: string): StickyNoteObject {
  const now = "2026-12-27T00:00:00.000Z";
  return {
    id,
    type: "sticky_note",
    x: 10,
    y: 20,
    width: 180,
    height: 140,
    zIndex: 1,
    rotation: 0,
    text,
    backgroundColor: "#fef08a",
    textColor: "#0f172a",
    updatedAt: now,
    updatedBy: "u1",
  };
}

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  binaryType = "arraybuffer";
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  send(data: Uint8Array): void {
    this.sent.push(new Uint8Array(data));
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }

  simulateOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  simulateMeta(message: RealtimeMetaMessage): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.META);
    encoding.writeVarString(encoder, JSON.stringify(message));
    const bytes = encoding.toUint8Array(encoder);
    this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as MessageEvent);
  }

  simulateRemoteUpdate(update: Uint8Array): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const bytes = encoding.toUint8Array(encoder);
    this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as MessageEvent);
  }
}

describe("yjs-ws-client helpers", () => {
  it("derives same-port /ws URL from http and https API base URLs", () => {
    expect(deriveWsUrl("http://localhost:4000")).toBe("ws://localhost:4000/ws");
    expect(deriveWsUrl("https://mirro.example.com:8443")).toBe("wss://mirro.example.com:8443/ws");
    expect(deriveWsUrl("http://127.0.0.1:51234/api")).toBe("ws://127.0.0.1:51234/ws");
  });

  it("computes bounded exponential reconnect backoff with jitter", () => {
    expect(computeReconnectDelayMs(0, 0)).toBe(500);
    expect(computeReconnectDelayMs(1, 0)).toBe(1000);
    expect(computeReconnectDelayMs(2, 0.5)).toBe(2200);
    expect(computeReconnectDelayMs(20, 1)).toBe(15_000);
  });
});

describe("YjsWsClient read-only enforcement", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fails closed on initial canEdit/canComment and ignores local drafts before connect", () => {
    const store = createYjsBoardStore({ meta: { id: "b1" }, initialObjects: [] });
    const storage = new MemoryStorage();
    const client = new YjsWsClient({
      boardId: "b1",
      store,
      wsUrl: "ws://localhost:4000/ws",
      draftStorage: storage,
      ticketProvider: {
        createWsTicket: vi.fn(async (boardId: string) => ({
          ticket: "t1",
          expiresAt: "2026-12-27T01:00:00.000Z",
          expiresInSeconds: 60,
          wsPath: "/ws" as const,
          boardId,
          canEdit: false,
        })),
      },
    });

    expect(client.getSnapshot().canEdit).toBe(false);
    expect(client.getSnapshot().canComment).toBe(false);

    store.addObject(makeNote("n1", "premature edit"));
    expect(storage.map.size).toBe(0);
    client.dispose();
  });

  it("blocks outbound updates and offline drafts for read-only users while still applying remote sync updates", async () => {
    const store = createYjsBoardStore({ meta: { id: "b2" }, initialObjects: [] });
    const storage = new MemoryStorage();
    const client = new YjsWsClient({
      boardId: "b2",
      store,
      wsUrl: "ws://localhost:4000/ws",
      draftStorage: storage,
      ticketProvider: {
        createWsTicket: vi.fn(async (boardId: string) => ({
          ticket: "t2",
          expiresAt: "2026-12-27T01:00:00.000Z",
          expiresInSeconds: 60,
          wsPath: "/ws" as const,
          boardId,
          canEdit: false,
        })),
      },
    });

    await client.connect();
    const ws = MockWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMeta({
      type: "connection_ready",
      boardId: "b2",
      version: 1,
      serverTime: "2026-12-27T00:00:00.000Z",
      canEdit: false,
      canComment: true,
      readOnlyReason: "Comment-only access",
      user: { id: "u-commenter", displayName: "Cam", color: "#3b5bfd" },
    });

    const sentAfterOpen = ws.sent.length;
    store.addObject(makeNote("n-local", "should not send"));
    expect(ws.sent.length).toBe(sentAfterOpen);
    expect(storage.map.size).toBe(0);

    // Remote AI/editor updates must still apply cleanly for read-only clients.
    const remoteDoc = createBoardDoc();
    const remoteStore = createYjsBoardStore({
      doc: remoteDoc,
      meta: { id: "b2" },
      initialObjects: [makeNote("n-ai", "AI generated note")],
    });
    const remoteUpdate = Y.encodeStateAsUpdate(remoteStore.doc);
    ws.simulateRemoteUpdate(remoteUpdate);
    expect(store.getObjectById("n-ai")?.type).toBe("sticky_note");
    expect(client.getSnapshot().canEdit).toBe(false);
    expect(client.getSnapshot().canComment).toBe(true);

    // Closing the socket must not start saving offline drafts for read-only users.
    ws.close();
    store.addObject(makeNote("n-offline", "should not draft"));
    expect(storage.map.size).toBe(0);
    expect(TRANSACTION_ORIGINS.REMOTE_SYNC).toBeDefined();
    client.dispose();
  });

  it("allows editors to send/draft updates and clears stale drafts on permission downgrade or READ_ONLY error", async () => {
    const store = createYjsBoardStore({ meta: { id: "b3" }, initialObjects: [] });
    const storage = new MemoryStorage();
    const client = new YjsWsClient({
      boardId: "b3",
      store,
      wsUrl: "ws://localhost:4000/ws",
      draftStorage: storage,
      ticketProvider: {
        createWsTicket: vi.fn(async (boardId: string) => ({
          ticket: "t3",
          expiresAt: "2026-12-27T01:00:00.000Z",
          expiresInSeconds: 60,
          wsPath: "/ws" as const,
          boardId,
          canEdit: true,
        })),
      },
    });

    await client.connect();
    const ws = MockWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMeta({
      type: "connection_ready",
      boardId: "b3",
      version: 1,
      serverTime: "2026-12-27T00:00:00.000Z",
      canEdit: true,
      canComment: true,
      user: { id: "u-editor", displayName: "Ed", color: "#16a34a" },
    });

    const sentBefore = ws.sent.length;
    store.addObject(makeNote("n-ed", "editor edit"));
    expect(ws.sent.length).toBeGreaterThan(sentBefore);
    expect(client.getSnapshot().status).toBe("syncing");

    // Server downgrades editor mid-session.
    ws.simulateMeta({
      type: "permission_changed",
      canEdit: false,
      canComment: false,
      readOnlyReason: "Downgraded to viewer",
    });
    expect(client.getSnapshot().canEdit).toBe(false);
    expect(client.getSnapshot().status).toBe("connected");
    expect(storage.map.size).toBe(0);

    // Offline draft saved while editor must be cleared on READ_ONLY error.
    ws.simulateMeta({
      type: "permission_changed",
      canEdit: true,
      canComment: true,
    });
    ws.readyState = MockWebSocket.CLOSED;
    store.addObject(makeNote("n-draft", "offline editor edit"));
    expect(storage.map.size).toBe(1);

    ws.readyState = MockWebSocket.OPEN;
    ws.simulateMeta({
      type: "error",
      code: "READ_ONLY",
      message: "You do not have permission to edit this board.",
    });
    expect(client.getSnapshot().canEdit).toBe(false);
    expect(storage.map.size).toBe(0);
    client.dispose();
  });

  it("dispatches comments_changed, notification_created, and reconnect callbacks", async () => {
    const store = createYjsBoardStore({ meta: { id: "b4" }, initialObjects: [] });
    const onCommentsChanged = vi.fn();
    const onNotificationCreated = vi.fn();
    const onReconnected = vi.fn();
    const client = new YjsWsClient({
      boardId: "b4",
      store,
      wsUrl: "ws://localhost:4000/ws",
      draftStorage: null,
      onCommentsChanged,
      onNotificationCreated,
      onReconnected,
      ticketProvider: {
        createWsTicket: vi.fn(async (boardId: string) => ({
          ticket: "t4",
          expiresAt: "2026-12-27T01:00:00.000Z",
          expiresInSeconds: 60,
          wsPath: "/ws" as const,
          boardId,
          canEdit: true,
        })),
      },
    });

    await client.connect();
    const ws = MockWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateMeta({
      type: "connection_ready",
      boardId: "b4",
      version: 1,
      serverTime: "2026-12-27T00:00:00.000Z",
      canEdit: true,
      canComment: true,
      user: { id: "u1", displayName: "Alice", color: "#2563eb" },
    });
    expect(onReconnected).not.toHaveBeenCalled();

    ws.simulateMeta({
      type: "comments_changed",
      boardId: "b4",
      action: "created",
      commentId: "c1",
      parentId: null,
    });
    expect(onCommentsChanged).toHaveBeenCalledWith({
      boardId: "b4",
      action: "created",
      commentId: "c1",
      parentId: null,
    });

    ws.simulateMeta({
      type: "notification_created",
      serverTime: "2026-12-27T00:01:00.000Z",
    });
    expect(onNotificationCreated).toHaveBeenCalledTimes(1);

    ws.simulateMeta({
      type: "connection_ready",
      boardId: "b4",
      version: 2,
      serverTime: "2026-12-27T00:02:00.000Z",
      canEdit: true,
      canComment: true,
      user: { id: "u1", displayName: "Alice", color: "#2563eb" },
    });
    expect(onReconnected).toHaveBeenCalledTimes(1);

    client.dispose();
  });
});
