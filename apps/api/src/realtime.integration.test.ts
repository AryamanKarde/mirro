import {
  TRANSACTION_ORIGINS,
  createBoardDoc,
  createObject,
  deleteObject,
  getBoardObjectFromDoc,
  listBoardObjectsFromDoc,
  moveObjects,
  updateObject,
} from "@mirro/crdt";
import { createPrismaClient, type PrismaClient } from "@mirro/database";
import * as realtimeModule from "@mirro/realtime";
import { WS_MESSAGE_TYPE, type RealtimeMetaMessage, type StickyNoteObject } from "@mirro/shared";
import dotenv from "dotenv";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket, { type RawData } from "ws";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import type * as Y from "yjs";
import { loadApiConfig } from "./config/env.js";
import { createMirroServer, type MirroServer } from "./server.js";
import { PrismaBoardDocumentPersistence } from "./services/board-document.persistence.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const TEST_RUN_ID = `rt-${Date.now()}`;
const TEST_PASSWORD = "MirroRealtimeTest!2026";
const ALLOWED_ORIGIN = "http://localhost:5173";

function testEmail(label: string): string {
  return `${TEST_RUN_ID}-${label}@mirro.test`.toLowerCase();
}

function makeSticky(id: string, text: string, x = 0, y = 0, zIndex = 0): StickyNoteObject {
  return {
    id,
    type: "sticky_note",
    x,
    y,
    width: 180,
    height: 140,
    zIndex,
    text,
    backgroundColor: "#fef08a",
    textColor: "#1e293b",
    updatedAt: "2026-12-25T00:00:00.000Z",
    updatedBy: "test-user",
  };
}

function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 20,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const start = Date.now();
    const check = () => {
      if (predicate()) {
        resolvePromise();
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Timed out waiting for condition after ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function rawDataToUint8(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return new Uint8Array(data);
}

interface TestWsPeer {
  ws: WebSocket;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  metaMessages: RealtimeMetaMessage[];
  synced: boolean;
  waitForSync(): Promise<void>;
  waitForMeta(predicate: (msg: RealtimeMetaMessage) => boolean): Promise<RealtimeMetaMessage>;
  close(): Promise<void>;
}

async function connectWsPeer(
  port: number,
  boardId: string,
  ticket: string,
  options?: { origin?: string; existingDoc?: Y.Doc },
): Promise<TestWsPeer> {
  const doc = options?.existingDoc ?? createBoardDoc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const metaMessages: RealtimeMetaMessage[] = [];
  let synced = false;
  let closed = false;

  const url = `ws://127.0.0.1:${port}/ws?boardId=${encodeURIComponent(boardId)}&ticket=${encodeURIComponent(ticket)}`;
  const ws = new WebSocket(url, {
    headers: options?.origin ? { Origin: options.origin } : {},
  });
  ws.binaryType = "nodebuffer";

  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (closed || origin === "remote" || origin === "hydrate" || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
    syncProtocol.writeUpdate(encoder, update);
    ws.send(encoding.toUint8Array(encoder));
  };

  const onAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (closed || origin !== "local" || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const changed = changes.added.concat(changes.updated, changes.removed);
    if (changed.length === 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(awareness, changed),
    );
    ws.send(encoding.toUint8Array(encoder));
  };

  doc.on("update", onDocUpdate);
  awareness.on("update", onAwarenessUpdate);

  ws.on("message", (raw: RawData, isBinary: boolean) => {
    if (!isBinary) return;
    const decoder = decoding.createDecoder(rawDataToUint8(raw));
    const type = decoding.readVarUint(decoder);

    if (type === WS_MESSAGE_TYPE.SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
      const syncType = syncProtocol.readSyncMessage(decoder, encoder, doc, "remote");
      if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(encoder));
      }
      if (syncType === syncProtocol.messageYjsSyncStep2) {
        synced = true;
      }
    } else if (type === WS_MESSAGE_TYPE.AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(
        awareness,
        decoding.readVarUint8Array(decoder),
        "remote",
      );
    } else if (type === WS_MESSAGE_TYPE.META) {
      metaMessages.push(JSON.parse(decoding.readVarString(decoder)) as RealtimeMetaMessage);
    }
  });

  await new Promise<void>((resolvePromise, reject) => {
    ws.once("open", () => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
      syncProtocol.writeSyncStep1(encoder, doc);
      ws.send(encoding.toUint8Array(encoder));
      resolvePromise();
    });
    ws.once("error", reject);
  });

  return {
    ws,
    doc,
    awareness,
    metaMessages,
    get synced() {
      return synced;
    },
    waitForSync: () => waitForCondition(() => synced),
    waitForMeta: async (predicate) => {
      await waitForCondition(() => metaMessages.some(predicate));
      return metaMessages.find(predicate)!;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      doc.off("update", onDocUpdate);
      awareness.off("update", onAwarenessUpdate);
      awareness.destroy();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        await new Promise<void>((resolveClose) => {
          ws.once("close", () => resolveClose());
          ws.close();
        });
      }
      if (!options?.existingDoc) {
        doc.destroy();
      }
    },
  };
}

function attemptRawWsUpgrade(
  port: number,
  pathAndQuery: string,
  origin?: string,
): Promise<{ accepted: boolean; statusCode?: number }> {
  return new Promise((resolvePromise) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${pathAndQuery}`, {
      headers: origin ? { Origin: origin } : {},
    });
    ws.once("open", () => {
      ws.close();
      resolvePromise({ accepted: true });
    });
    ws.once("unexpected-response", (_req, res) => {
      res.resume();
      resolvePromise({ accepted: false, statusCode: res.statusCode });
    });
    ws.once("error", () => {
      // Handled via unexpected-response or close.
    });
  });
}

describe("Mirro Real-Time Collaboration (single-port HTTP + WS + Yjs + PostgreSQL)", () => {
  let prisma: PrismaClient;
  let server: MirroServer;
  let port: number;
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  const baseEnv = {
    ...process.env,
    NODE_ENV: "test",
    CORS_ORIGIN: ALLOWED_ORIGIN,
    AUTH_TOKEN_SECRET: "realtime-integration-test-secret-with-32-chars",
    AUTH_RATE_LIMIT_MAX: "500",
    REFRESH_RATE_LIMIT_MAX: "500",
    WS_TICKET_TTL_SECONDS: "30",
    WS_MAX_CONNECTIONS_PER_USER_PER_BOARD: "2",
    WS_MAX_CONNECTIONS_PER_BOARD: "10",
    WS_COMPACTION_INTERVAL_MS: "0",
    WS_ALLOW_MISSING_ORIGIN: "true",
    ENABLE_EVAL_API: "false",
  };

  beforeAll(async () => {
    const config = loadApiConfig(baseEnv);
    prisma = createPrismaClient(config.databaseUrl);
    server = await createMirroServer({
      prisma,
      config,
      enableRedis: false,
      heartbeatIntervalMs: 60_000,
    });
    port = await server.start(0, "127.0.0.1");
  });

  afterAll(async () => {
    await server?.close();
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  async function registerUser(label: string, displayName = `User ${label}`) {
    const email = testEmail(label);
    const res = await request(`http://127.0.0.1:${port}`).post("/api/auth/register").send({
      email,
      password: TEST_PASSWORD,
      displayName,
    });
    expect(res.status).toBe(201);
    createdUserIds.push(res.body.user.id);
    return {
      user: res.body.user as { id: string; email: string; displayName: string },
      accessToken: res.body.accessToken as string,
      refreshToken: res.body.refreshToken as string,
    };
  }

  async function createWorkspaceAndBoard(token: string, title = "Collab Board") {
    const wsRes = await request(`http://127.0.0.1:${port}`)
      .post("/api/workspaces")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: `WS-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const boardRes = await request(`http://127.0.0.1:${port}`)
      .post(`/api/workspaces/${workspaceId}/boards`)
      .set("Authorization", `Bearer ${token}`)
      .send({ title });
    expect(boardRes.status).toBe(201);
    return {
      workspaceId,
      boardId: boardRes.body.board.id as string,
    };
  }

  async function issueTicket(token: string, boardId: string) {
    const res = await request(`http://127.0.0.1:${port}`)
      .post(`/api/boards/${boardId}/ws-ticket`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(201);
    return res.body as { ticket: string; expiresAt: string; expiresInSeconds: number; wsPath: string; canEdit: boolean };
  }

  it("serves REST (/api, /health) and WebSocket (/ws) on the SAME port with NO independent realtime listener", async () => {
    // 1. Verify @mirro/realtime exposes NO HTTP listener / WS_PORT startup
    expect(typeof realtimeModule.attachRealtimeWebSocketServer).toBe("function");
    expect("listen" in realtimeModule).toBe(false);
    const realtimeIndexSrc = readFileSync(
      resolve(import.meta.dirname, "../../realtime/src/index.ts"),
      "utf8",
    );
    const realtimeWsSrc = readFileSync(
      resolve(import.meta.dirname, "../../realtime/src/ws-server.ts"),
      "utf8",
    );
    expect(realtimeIndexSrc).not.toMatch(/\.listen\(/);
    expect(realtimeWsSrc).not.toMatch(/\.listen\(/);
    expect(realtimeWsSrc).not.toMatch(/WS_PORT|REALTIME_PORT/);

    // 2. Same port serves /health, /api, and /ws
    const health = await request(`http://127.0.0.1:${port}`).get("/health");
    expect(health.status).toBe(200);
    expect(health.body.status).toBe("ok");

    const owner = await registerUser("sameport");
    const { boardId } = await createWorkspaceAndBoard(owner.accessToken);
    const { ticket } = await issueTicket(owner.accessToken, boardId);

    const peer = await connectWsPeer(port, boardId, ticket, { origin: ALLOWED_ORIGIN });
    await peer.waitForSync();
    expect(peer.synced).toBe(true);
    await peer.close();
  });

  it("rejects unknown WS paths, JWT-in-URL, disallowed origins, invalid tickets, wrong board, reuse, expiry, revoked sessions, and excess connections", async () => {
    const owner = await registerUser("sec-owner");
    const outsider = await registerUser("sec-outsider");
    const { boardId } = await createWorkspaceAndBoard(owner.accessToken);
    const { boardId: otherBoardId } = await createWorkspaceAndBoard(owner.accessToken, "Other Board");

    // Unknown upgrade paths -> 404
    expect(await attemptRawWsUpgrade(port, "/unknown")).toEqual({ accepted: false, statusCode: 404 });
    expect(await attemptRawWsUpgrade(port, "/ws/extra")).toEqual({ accepted: false, statusCode: 404 });

    // JWT in URL rejected -> 400
    expect(
      await attemptRawWsUpgrade(port, `/ws?boardId=${boardId}&token=${owner.accessToken}`),
    ).toEqual({ accepted: false, statusCode: 400 });

    // Missing ticket -> 400
    expect(await attemptRawWsUpgrade(port, `/ws?boardId=${boardId}`)).toEqual({
      accepted: false,
      statusCode: 400,
    });

    // Disallowed Origin -> 403
    const badOriginTicket = await issueTicket(owner.accessToken, boardId);
    expect(
      await attemptRawWsUpgrade(
        port,
        `/ws?boardId=${boardId}&ticket=${badOriginTicket.ticket}`,
        "https://evil.example.com",
      ),
    ).toEqual({ accepted: false, statusCode: 403 });

    // Outsider cannot obtain ticket -> 403
    const outsiderTicketRes = await request(`http://127.0.0.1:${port}`)
      .post(`/api/boards/${boardId}/ws-ticket`)
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(outsiderTicketRes.status).toBe(403);

    // Wrong boardId -> 401
    const wrongBoardTicket = await issueTicket(owner.accessToken, boardId);
    expect(
      await attemptRawWsUpgrade(
        port,
        `/ws?boardId=${otherBoardId}&ticket=${wrongBoardTicket.ticket}`,
        ALLOWED_ORIGIN,
      ),
    ).toEqual({ accepted: false, statusCode: 401 });

    // Atomic single-use ticket reuse under concurrent double-connect
    const singleUse = await issueTicket(owner.accessToken, boardId);
    const [first, second] = await Promise.all([
      attemptRawWsUpgrade(
        port,
        `/ws?boardId=${boardId}&ticket=${singleUse.ticket}`,
        ALLOWED_ORIGIN,
      ),
      attemptRawWsUpgrade(
        port,
        `/ws?boardId=${boardId}&ticket=${singleUse.ticket}`,
        ALLOWED_ORIGIN,
      ),
    ]);
    const acceptedCount = [first, second].filter((r) => r.accepted).length;
    const rejectedCount = [first, second].filter((r) => !r.accepted && r.statusCode === 401).length;
    expect(acceptedCount).toBe(1);
    expect(rejectedCount).toBe(1);

    // Ticket expiration -> 401
    const expiredConfig = loadApiConfig({ ...baseEnv, WS_TICKET_TTL_SECONDS: "1" });
    const expiredServer = await createMirroServer({ prisma, config: expiredConfig, enableRedis: false });
    const expiredPort = await expiredServer.start(0, "127.0.0.1");
    try {
      const expiring = await request(`http://127.0.0.1:${expiredPort}`)
        .post(`/api/boards/${boardId}/ws-ticket`)
        .set("Authorization", `Bearer ${owner.accessToken}`);
      expect(expiring.status).toBe(201);
      await new Promise((r) => setTimeout(r, 1250));
      expect(
        await attemptRawWsUpgrade(
          expiredPort,
          `/ws?boardId=${boardId}&ticket=${expiring.body.ticket}`,
          ALLOWED_ORIGIN,
        ),
      ).toEqual({ accepted: false, statusCode: 401 });
    } finally {
      await expiredServer.close();
    }

    // Revoked session invalidates ticket before upgrade -> 401
    const tempUser = await registerUser("sec-revoked");
    await request(`http://127.0.0.1:${port}`)
      .post(`/api/boards/${boardId}/grants`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ email: tempUser.user.email, roleCodes: ["EDITOR"] });
    const revTicket = await issueTicket(tempUser.accessToken, boardId);
    await request(`http://127.0.0.1:${port}`)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${tempUser.accessToken}`)
      .send({ refreshToken: tempUser.refreshToken });
    expect(
      await attemptRawWsUpgrade(
        port,
        `/ws?boardId=${boardId}&ticket=${revTicket.ticket}`,
        ALLOWED_ORIGIN,
      ),
    ).toEqual({ accepted: false, statusCode: 401 });

    // Connection limit (max 2 per user per board) -> 3rd gets 429
    const t1 = await issueTicket(owner.accessToken, boardId);
    const t2 = await issueTicket(owner.accessToken, boardId);
    const t3 = await issueTicket(owner.accessToken, boardId);
    const p1 = await connectWsPeer(port, boardId, t1.ticket, { origin: ALLOWED_ORIGIN });
    const p2 = await connectWsPeer(port, boardId, t2.ticket, { origin: ALLOWED_ORIGIN });
    await p1.waitForSync();
    await p2.waitForSync();
    expect(
      await attemptRawWsUpgrade(
        port,
        `/ws?boardId=${boardId}&ticket=${t3.ticket}`,
        ALLOWED_ORIGIN,
      ),
    ).toEqual({ accepted: false, statusCode: 429 });
    await p1.close();
    await p2.close();
  });

  it("synchronizes concurrent creation, movement, Y.Text edits, delete-vs-update conflicts, presence, and disconnect cleanup", async () => {
    const alice = await registerUser("alice", "Alice");
    const bob = await registerUser("bob", "Bob");
    const { boardId } = await createWorkspaceAndBoard(alice.accessToken, "Sync Test");

    await request(`http://127.0.0.1:${port}`)
      .post(`/api/boards/${boardId}/grants`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({ email: bob.user.email, roleCodes: ["EDITOR"] });

    const ticketA = await issueTicket(alice.accessToken, boardId);
    const ticketB = await issueTicket(bob.accessToken, boardId);
    const peerA = await connectWsPeer(port, boardId, ticketA.ticket, { origin: ALLOWED_ORIGIN });
    const peerB = await connectWsPeer(port, boardId, ticketB.ticket, { origin: ALLOWED_ORIGIN });
    await Promise.all([peerA.waitForSync(), peerB.waitForSync()]);

    // Simultaneous creation
    createObject(peerA.doc, makeSticky("a-1", "Hello world", 0, 0, 0), TRANSACTION_ORIGINS.LOCAL_USER);
    createObject(peerB.doc, makeSticky("b-1", "Bob note", 200, 0, 1), TRANSACTION_ORIGINS.LOCAL_USER);

    await waitForCondition(
      () =>
        listBoardObjectsFromDoc(peerA.doc).length === 2 &&
        listBoardObjectsFromDoc(peerB.doc).length === 2,
    );

    // Concurrent movement + disjoint Y.Text edits on a-1
    moveObjects(peerA.doc, [{ id: "a-1", x: 150, y: 75 }], TRANSACTION_ORIGINS.LOCAL_USER);
    updateObject(peerA.doc, "a-1", { text: "Hi world" }, TRANSACTION_ORIGINS.LOCAL_USER);
    updateObject(peerB.doc, "a-1", { text: "Hello world!" }, TRANSACTION_ORIGINS.LOCAL_USER);

    await waitForCondition(() => {
      const a = getBoardObjectFromDoc(peerA.doc, "a-1") as StickyNoteObject | undefined;
      const b = getBoardObjectFromDoc(peerB.doc, "a-1") as StickyNoteObject | undefined;
      return (
        a?.x === 150 &&
        b?.x === 150 &&
        a?.text === "Hi world!" &&
        b?.text === "Hi world!"
      );
    });

    // Delete vs update conflict converges cleanly
    deleteObject(peerA.doc, "b-1", TRANSACTION_ORIGINS.LOCAL_USER);
    moveObjects(peerB.doc, [{ id: "b-1", x: 999, y: 999 }], TRANSACTION_ORIGINS.LOCAL_USER);

    await waitForCondition(
      () =>
        getBoardObjectFromDoc(peerA.doc, "b-1") === undefined &&
        getBoardObjectFromDoc(peerB.doc, "b-1") === undefined,
    );

    // Presence awareness: Bob attempts to spoof Alice's name; server enforces "Bob"
    peerB.awareness.setLocalState({
      user: { id: "spoofed", displayName: "FAKE ALICE", color: "#000000" },
      cursor: { x: 42, y: 84 },
      selectedIds: ["a-1"],
    });
    await waitForCondition(() => {
      const states = Array.from(peerA.awareness.getStates().values()) as {
        user?: { id: string; displayName: string };
        cursor?: { x: number; y: number };
      }[];
      return states.some(
        (s) =>
          s.user?.id === bob.user.id &&
          s.user?.displayName === "Bob" &&
          s.cursor?.x === 42 &&
          s.cursor?.y === 84,
      );
    });

    // Disconnect cleanup removes Bob's presence state from Alice
    await peerB.close();
    await waitForCondition(() => {
      const states = Array.from(peerA.awareness.getStates().values()) as {
        user?: { id: string };
      }[];
      return !states.some((s) => s.user?.id === bob.user.id);
    });

    // WS edits are immediately reflected in REST GET /api/boards/:boardId/document
    const restDocument = await request(`http://127.0.0.1:${port}`)
      .get(`/api/boards/${boardId}/document`)
      .set("Authorization", `Bearer ${alice.accessToken}`);
    expect(restDocument.status).toBe(200);
    expect(restDocument.body.objects).toHaveLength(1);
    expect(restDocument.body.objects[0]).toMatchObject({
      id: "a-1",
      x: 150,
      y: 75,
      text: "Hi world!",
    });

    await peerA.close();
  });

  it("enforces read-only access for viewers and propagates REST mutations live to WS clients", async () => {
    const owner = await registerUser("ro-owner");
    const viewer = await registerUser("ro-viewer");
    const { boardId } = await createWorkspaceAndBoard(owner.accessToken, "RBAC Board");

    await request(`http://127.0.0.1:${port}`)
      .post(`/api/boards/${boardId}/grants`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ email: viewer.user.email, roleCodes: ["VIEWER"] });

    const viewerTicket = await issueTicket(viewer.accessToken, boardId);
    expect(viewerTicket.canEdit).toBe(false);

    const viewerPeer = await connectWsPeer(port, boardId, viewerTicket.ticket, {
      origin: ALLOWED_ORIGIN,
    });
    await viewerPeer.waitForSync();

    // Viewer attempts unauthorized mutation -> rejected server-side with READ_ONLY
    createObject(
      viewerPeer.doc,
      makeSticky("illegal-note", "Should not persist"),
      TRANSACTION_ORIGINS.LOCAL_USER,
    );
    const errMsg = await viewerPeer.waitForMeta((m) => m.type === "error");
    expect(errMsg).toMatchObject({ type: "error", code: "READ_ONLY" });

    // Owner creates object via REST document API -> viewer receives it live via WS
    const createdId = "rest-created-note";
    const restSticky = makeSticky(createdId, "From REST", 10, 20, 0);
    const restCreate = await request(`http://127.0.0.1:${port}`)
      .put(`/api/boards/${boardId}/document`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ objects: [restSticky] });
    expect(restCreate.status).toBe(200);

    await waitForCondition(
      () => getBoardObjectFromDoc(viewerPeer.doc, createdId) !== undefined,
    );

    // Owner updates via REST document API -> viewer receives patch live
    const restPatch = await request(`http://127.0.0.1:${port}`)
      .put(`/api/boards/${boardId}/document`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({
        expectedVersion: restCreate.body.version,
        objects: [{ ...restSticky, x: 333, text: "Patched REST" }],
      });
    expect(restPatch.status).toBe(200);

    await waitForCondition(() => {
      const obj = getBoardObjectFromDoc(viewerPeer.doc, createdId) as StickyNoteObject | undefined;
      return obj?.x === 333 && obj?.text === "Patched REST";
    });

    // Verify viewer's illegal object was never persisted
    const persisted = await request(`http://127.0.0.1:${port}`)
      .get(`/api/boards/${boardId}/document`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(persisted.body.objects.map((o: { id: string }) => o.id)).toEqual([createdId]);

    await viewerPeer.close();
  });

  it("merges offline edits on reconnect, survives server restart, compacts safely, and converges on snapshot restore", async () => {
    const owner = await registerUser("dur-owner");
    const { boardId } = await createWorkspaceAndBoard(owner.accessToken, "Durability Board");

    const t1 = await issueTicket(owner.accessToken, boardId);
    const peer = await connectWsPeer(port, boardId, t1.ticket, { origin: ALLOWED_ORIGIN });
    await peer.waitForSync();

    createObject(peer.doc, makeSticky("initial", "Saved before offline"), TRANSACTION_ORIGINS.LOCAL_USER);
    await peer.waitForMeta((m) => m.type === "sync_ack");

    // Take snapshot v1
    const snapRes = await request(`http://127.0.0.1:${port}`)
      .post(`/api/boards/${boardId}/versions`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ label: "Checkpoint 1" });
    expect(snapRes.status).toBe(201);
    const snapshotId = snapRes.body.version.id as string;

    // Go offline, keep doc, edit locally while disconnected
    const offlineDoc = peer.doc;
    await peer.close();
    createObject(offlineDoc, makeSticky("offline-note", "Created offline", 50, 50), TRANSACTION_ORIGINS.LOCAL_USER);

    // Reconnect with same doc -> offline edit merges via state-vector sync and persists
    const t2 = await issueTicket(owner.accessToken, boardId);
    const reconnected = await connectWsPeer(port, boardId, t2.ticket, {
      origin: ALLOWED_ORIGIN,
      existingDoc: offlineDoc,
    });
    await reconnected.waitForSync();
    await reconnected.waitForMeta((m) => m.type === "sync_ack");

    // Trigger compaction with low threshold to verify zero lost updates
    const lowCompact = new PrismaBoardDocumentPersistence(prisma, { compactionThreshold: 1 });
    await lowCompact.compact(boardId, owner.user.id);
    const updateRowsAfterCompact = await prisma.boardDocumentUpdate.count({ where: { boardId } });
    expect(updateRowsAfterCompact).toBe(0);

    // Restore snapshot while client is connected -> client converges to only "initial"
    const restoreRes = await request(`http://127.0.0.1:${port}`)
      .post(`/api/boards/${boardId}/versions/${snapshotId}/restore`)
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(restoreRes.status).toBe(200);
    await reconnected.waitForMeta((m) => m.type === "version_restored");
    await waitForCondition(() => listBoardObjectsFromDoc(reconnected.doc).map((o) => o.id).join(",") === "initial");
    await reconnected.close();
    offlineDoc.destroy();

    // Server restart and full PostgreSQL recovery
    const restartConfig = loadApiConfig(baseEnv);
    const restarted = await createMirroServer({ prisma, config: restartConfig, enableRedis: false });
    const restartedPort = await restarted.start(0, "127.0.0.1");
    try {
      const t3 = await request(`http://127.0.0.1:${restartedPort}`)
        .post(`/api/boards/${boardId}/ws-ticket`)
        .set("Authorization", `Bearer ${owner.accessToken}`);
      expect(t3.status).toBe(201);
      const recoveredPeer = await connectWsPeer(restartedPort, boardId, t3.body.ticket, {
        origin: ALLOWED_ORIGIN,
      });
      await recoveredPeer.waitForSync();
      expect(listBoardObjectsFromDoc(recoveredPeer.doc).map((o) => o.id)).toEqual(["initial"]);
      await recoveredPeer.close();
    } finally {
      await restarted.close();
    }
  });
});
