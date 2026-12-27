import { createStickyNote, exportBoardToSvg, serializeBoardSnapshot } from "@mirro/canvas-engine";
import {
  compactBoardDocState,
  createBoardDoc,
  createObjects,
  encodeBoardDocSnapshot,
  hydrateBoardDoc,
  listBoardObjectsFromDoc,
  upsertBoardObjectInDoc,
} from "@mirro/crdt";
import { createPrismaClient } from "@mirro/database";
import { WS_MESSAGE_TYPE } from "@mirro/shared";
import dotenv from "dotenv";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { resolve } from "node:path";
import request from "supertest";
import WebSocket from "ws";
import * as syncProtocol from "y-protocols/sync";
import type * as Y from "yjs";
import { loadApiConfig } from "../../apps/api/src/config/env.js";
import { createMirroServer } from "../../apps/api/src/server.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../.env") });
dotenv.config();

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

async function main() {
  const runId = `load-${Date.now()}`;
  const config = loadApiConfig({
    ...process.env,
    NODE_ENV: "test",
    API_PORT: "4000",
    AUTH_TOKEN_SECRET: "load-test-secret-with-at-least-32-chars",
    AUTH_RATE_LIMIT_MAX: "500",
    REFRESH_RATE_LIMIT_MAX: "500",
    API_RATE_LIMIT_MAX: "5000",
    WS_TICKET_RATE_LIMIT_MAX: "500",
    WS_MAX_MESSAGES_PER_SECOND: "200",
    WS_MAX_AWARENESS_PER_SECOND: "200",
  });

  const prisma = createPrismaClient(config.databaseUrl);
  const server = await createMirroServer({ prisma, config, enableRedis: false });
  const port = await server.start(0);
  const baseUrl = `http://127.0.0.1:${port}`;

  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  try {
    // 1. 2,000-object Yjs doc, encoding, compaction, and export benchmark
    const objects2k = Array.from({ length: 2000 }, (_, i) =>
      createStickyNote(
        {
          id: `obj-${i}`,
          x: (i % 50) * 190,
          y: Math.floor(i / 50) * 155,
          width: 160,
          height: 120,
          text: `Item #${i} — Collaborative whiteboard benchmark note`,
        },
        { now: () => "2026-12-25T12:00:00.000Z", updatedBy: "bench" },
      ),
    );

    const tDocStart = performance.now();
    const doc = createBoardDoc();
    createObjects(doc, objects2k, "api");
    const encoded = encodeBoardDocSnapshot(doc);
    const docBuildMs = performance.now() - tDocStart;

    const tIncStart = performance.now();
    const updates: Uint8Array[] = [];
    for (let i = 0; i < 50; i += 1) {
      updates.push(
        upsertBoardObjectInDoc(doc, { ...objects2k[i]!, x: objects2k[i]!.x + 15 }, "browser"),
      );
    }
    const incAvgMs = (performance.now() - tIncStart) / 50;

    const tCompactStart = performance.now();
    const compacted = compactBoardDocState(encoded.snapshot, updates);
    const compactMs = performance.now() - tCompactStart;

    const tSvgStart = performance.now();
    const svgOut = exportBoardToSvg(objects2k);
    const svgMs = performance.now() - tSvgStart;

    const tJsonStart = performance.now();
    const jsonOut = serializeBoardSnapshot({
      version: 1,
      meta: {
        id: "bench",
        title: "2K Bench",
        createdAt: "2026-12-25T12:00:00.000Z",
        updatedAt: "2026-12-25T12:00:00.000Z",
      },
      objects: objects2k,
    });
    const jsonMs = performance.now() - tJsonStart;
    doc.destroy();

    // 2. Real multi-user WebSocket test (10 concurrent editors)
    const reg = await request(baseUrl)
      .post("/api/auth/register")
      .send({
        email: `${runId}-owner@mirro.test`,
        password: "MirroTestPassword!2026",
        displayName: "Load Owner",
      });
    createdUserIds.push(reg.body.user.id);
    const token = reg.body.accessToken as string;

    const wsRes = await request(baseUrl)
      .post("/api/workspaces")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "Load Workspace" });
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const boardRes = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/boards`)
      .set("Authorization", `Bearer ${token}`)
      .send({ title: "10-User Load Board" });
    const boardId = boardRes.body.board.id as string;

    const clientCount = 10;
    const clients: Array<{
      id: number;
      ws: WebSocket;
      doc: Y.Doc;
      acks: number[];
    }> = [];

    for (let i = 0; i < clientCount; i += 1) {
      const ticketRes = await request(baseUrl)
        .post(`/api/boards/${boardId}/ws-ticket`)
        .set("Authorization", `Bearer ${token}`);
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/ws?boardId=${boardId}&ticket=${ticketRes.body.ticket}`,
        { headers: { Origin: "http://localhost:5173" } },
      );
      const clientDoc = createBoardDoc();
      const acks: number[] = [];
      clients.push({ id: i, ws, doc: clientDoc, acks });

      ws.on("message", (raw: WebSocket.RawData, isBinary: boolean) => {
        if (!isBinary) return;
        const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
        const dec = decoding.createDecoder(data);
        const msgType = decoding.readVarUint(dec);
        if (msgType === WS_MESSAGE_TYPE.SYNC) {
          const enc = encoding.createEncoder();
          encoding.writeVarUint(enc, WS_MESSAGE_TYPE.SYNC);
          syncProtocol.readSyncMessage(dec, enc, clientDoc, "remote");
          if (encoding.length(enc) > 1) {
            ws.send(encoding.toUint8Array(enc));
          }
        }
      });

      await new Promise<void>((resolveOpen, rejectOpen) => {
        ws.once("open", () => resolveOpen());
        ws.once("error", rejectOpen);
      });
    }

    // Each of the 10 clients submits 5 concurrent edits (50 total persisted Yjs ops)
    const editsPerClient = 5;
    const latencies: number[] = [];
    const tMultiStart = performance.now();
    await Promise.all(
      clients.map(async (client) => {
        for (let e = 0; e < editsPerClient; e += 1) {
          const id = `c${client.id}-e${e}`;
          const t0 = performance.now();
          const update = upsertBoardObjectInDoc(
            client.doc,
            createStickyNote({ id, x: client.id * 200, y: e * 140, text: `C${client.id} E${e}` }),
            "browser",
          );
          const enc = encoding.createEncoder();
          encoding.writeVarUint(enc, WS_MESSAGE_TYPE.SYNC);
          syncProtocol.writeUpdate(enc, update);
          client.ws.send(encoding.toUint8Array(enc));
          latencies.push(performance.now() - t0);
          await new Promise((r) => setTimeout(r, 15));
        }
      }),
    );

    // Wait for server write queue to drain all 50 persisted ops (up to 10s)
    const waitStart = performance.now();
    let persistedCount = 0;
    while (performance.now() - waitStart < 10_000) {
      const checkRes = await request(baseUrl)
        .get(`/api/boards/${boardId}/document`)
        .set("Authorization", `Bearer ${token}`);
      persistedCount = checkRes.body.objects.length as number;
      if (persistedCount >= clientCount * editsPerClient) {
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    const multiTotalMs = performance.now() - tMultiStart;

    // 3. Reconnection & offline merge test
    const reconnecting = clients[0]!;
    reconnecting.ws.close();
    await new Promise((r) => setTimeout(r, 200));
    const offlineUpdate = upsertBoardObjectInDoc(
      reconnecting.doc,
      createStickyNote({ id: "offline-note", x: 500, y: 500, text: "Offline edit" }),
      "browser",
    );
    const beforeOfflineRes = await request(baseUrl)
      .get(`/api/boards/${boardId}/document`)
      .set("Authorization", `Bearer ${token}`);
    const serverOfflineId = "server-offline-note";
    const serverOfflineRes = await request(baseUrl)
      .put(`/api/boards/${boardId}/document`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        expectedVersion: beforeOfflineRes.body.version,
        objects: [
          ...beforeOfflineRes.body.objects,
          createStickyNote({
            id: serverOfflineId,
            x: 600,
            y: 600,
            text: "Server while offline",
          }),
        ],
      });
    expectIdPresent(serverOfflineRes.status === 200 ? serverOfflineId : undefined);

    const tRecon = await request(baseUrl)
      .post(`/api/boards/${boardId}/ws-ticket`)
      .set("Authorization", `Bearer ${token}`);
    const wsRecon = new WebSocket(
      `ws://127.0.0.1:${port}/ws?boardId=${boardId}&ticket=${tRecon.body.ticket}`,
      { headers: { Origin: "http://localhost:5173" } },
    );
    await new Promise<void>((resolveOpen, rejectOpen) => {
      wsRecon.once("open", () => resolveOpen());
      wsRecon.once("error", rejectOpen);
    });
    const encOff = encoding.createEncoder();
    encoding.writeVarUint(encOff, WS_MESSAGE_TYPE.SYNC);
    syncProtocol.writeUpdate(encOff, offlineUpdate);
    wsRecon.send(encoding.toUint8Array(encOff));

    // Wait up to 5s for offline merge to persist
    const reconWaitStart = performance.now();
    let afterReconRes = await request(baseUrl)
      .get(`/api/boards/${boardId}/document`)
      .set("Authorization", `Bearer ${token}`);
    let afterReconIds = new Set(afterReconRes.body.objects.map((o: { id: string }) => o.id));
    while (
      performance.now() - reconWaitStart < 5_000 &&
      !(afterReconIds.has("offline-note") && afterReconIds.has(serverOfflineId))
    ) {
      await new Promise((r) => setTimeout(r, 150));
      afterReconRes = await request(baseUrl)
        .get(`/api/boards/${boardId}/document`)
        .set("Authorization", `Bearer ${token}`);
      afterReconIds = new Set(afterReconRes.body.objects.map((o: { id: string }) => o.id));
    }
    wsRecon.close();
    const offlineMerged =
      afterReconIds.has("offline-note") && afterReconIds.has(serverOfflineId);

    // 4. Snapshot generation & restoration latency on 2,000-object persisted board
    const snapBoardRes = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/boards`)
      .set("Authorization", `Bearer ${token}`)
      .send({ title: "2K Snapshot Bench" });
    const snapBoardId = snapBoardRes.body.board.id as string;

    const tSeedStart = performance.now();
    await server.persistence.appendUpdate(snapBoardId, {
      update: encoded.snapshot,
      origin: "api",
      actorId: reg.body.user.id,
    });
    const seedDbMs = performance.now() - tSeedStart;

    const tSnapStart = performance.now();
    await server.persistence.createSnapshot(snapBoardId, {
      actorId: reg.body.user.id,
      label: "2K benchmark snapshot",
    });
    const snapshotCreateMs = performance.now() - tSnapStart;

    const tReloadStart = performance.now();
    const reloaded = await server.persistence.loadState(snapBoardId);
    const rDoc = hydrateBoardDoc(reloaded.snapshot, reloaded.updates);
    const reloadedCount = listBoardObjectsFromDoc(rDoc).length;
    rDoc.destroy();
    const snapshotReloadMs = performance.now() - tReloadStart;

    for (const client of clients) {
      if (client.ws.readyState === WebSocket.OPEN) client.ws.close();
      client.doc.destroy();
    }

    const report = {
      timestamp: new Date().toISOString(),
      twoThousandObjects: {
        docBuildAndEncodeMs: Number(docBuildMs.toFixed(2)),
        snapshotBytes: encoded.snapshot.byteLength,
        snapshotKB: Number((encoded.snapshot.byteLength / 1024).toFixed(1)),
        avgIncrementalUpdateMs: Number(incAvgMs.toFixed(2)),
        compaction50UpdatesMs: Number(compactMs.toFixed(2)),
        compactedKB: Number((compacted.snapshot.byteLength / 1024).toFixed(1)),
        svgExportMs: Number(svgMs.toFixed(2)),
        svgKB: Number((svgOut.svg.length / 1024).toFixed(1)),
        jsonExportMs: Number(jsonMs.toFixed(2)),
        jsonKB: Number((jsonOut.length / 1024).toFixed(1)),
        dbPersistMs: Number(seedDbMs.toFixed(2)),
        dbSnapshotCreateMs: Number(snapshotCreateMs.toFixed(2)),
        dbReloadAndHydrateMs: Number(snapshotReloadMs.toFixed(2)),
        reloadedObjectCount: reloadedCount,
      },
      tenConcurrentEditors: {
        clients: clientCount,
        expectedObjects: clientCount * editsPerClient,
        persistedObjects: persistedCount,
        allConverged: persistedCount === clientCount * editsPerClient,
        totalElapsedMs: Number(multiTotalMs.toFixed(2)),
        clientSendP50Ms: percentile(latencies, 50),
        clientSendP95Ms: percentile(latencies, 95),
        clientSendMaxMs: percentile(latencies, 100),
      },
      reconnectionOfflineMerge: {
        offlineMerged,
        finalObjectsAfterReconnect: afterReconRes.body.objects.length,
      },
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await server.close();
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  }
}

function expectIdPresent(id: unknown) {
  if (typeof id !== "string" || !id) {
    throw new Error("Expected created object id during offline merge test");
  }
}

void main();
