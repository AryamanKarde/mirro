import { createPrismaClient, type PrismaClient } from "@mirro/database";
import { WS_MESSAGE_TYPE } from "@mirro/shared";
import dotenv from "dotenv";
import * as encoding from "lib0/encoding";
import { resolve } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { loadApiConfig } from "./config/env.js";
import { createMirroServer, type MirroServer } from "./server.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const RUN_ID = `prod-${Date.now()}`;
const TEST_PASSWORD = "MirroTestPassword!2026";
const ORIGIN = "http://localhost:5173";

function email(tag: string) {
  return `${RUN_ID}-${tag}@mirro.test`.toLowerCase();
}
function bearer(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe("Production features, templates, exports, org, readiness & WS hardening", () => {
  let prisma: PrismaClient;
  let server: MirroServer;
  let baseUrl: string;
  let port: number;
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  beforeAll(async () => {
    const config = loadApiConfig({
      ...process.env,
      NODE_ENV: "test",
      API_PORT: "4000",
      AUTH_TOKEN_SECRET: "prod-features-test-secret-at-least-32-chars",
      AUTH_RATE_LIMIT_MAX: "500",
      REFRESH_RATE_LIMIT_MAX: "500",
      API_RATE_LIMIT_MAX: "1000",
      WS_MAX_MESSAGES_PER_SECOND: "3",
      WS_MAX_AWARENESS_PER_SECOND: "3",
    });
    prisma = createPrismaClient(config.databaseUrl);
    server = await createMirroServer({ prisma, config, enableRedis: false });
    port = await server.start(0);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await server?.close();
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma?.$disconnect();
  });

  async function registerUser(tag: string) {
    const res = await request(baseUrl)
      .post("/api/auth/register")
      .send({ email: email(tag), password: TEST_PASSWORD, displayName: `User ${tag}` });
    expect(res.status).toBe(201);
    createdUserIds.push(res.body.user.id);
    return { user: res.body.user, token: res.body.accessToken as string };
  }

  it("refuses unsafe production env configurations", () => {
    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@localhost:5432/db",
        AUTH_TOKEN_SECRET: "a-very-strong-production-secret-at-least-32-chars",
        ENABLE_EVAL_API: "true",
      }),
    ).toThrow(/ENABLE_EVAL_API/);

    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@localhost:5432/db",
        AUTH_TOKEN_SECRET: "a-very-strong-production-secret-at-least-32-chars",
        CORS_ORIGIN: "*",
      }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it("exposes /health, /ready, /metrics, and X-Request-Id correlation headers", async () => {
    const health = await request(baseUrl).get("/health");
    expect(health.status).toBe(200);
    expect(health.headers["x-request-id"]).toBeTruthy();

    const ready = await request(baseUrl).get("/ready");
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe("ready");
    expect(ready.body.checks.database.status).toBe("ok");

    const metrics = await request(baseUrl).get("/metrics");
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain("mirro_ws_active_connections");
    expect(metrics.text).toContain("mirro_db_up 1");
  });

  it("supports templates, independent duplication, exports, RBAC, favorites, recents, move, archive, and history", async () => {
    const owner = await registerUser("owner");
    const viewer = await registerUser("viewer");
    const commenter = await registerUser("commenter");

    // 1. Workspaces
    const ws1Res = await request(baseUrl)
      .post("/api/workspaces")
      .set(bearer(owner.token))
      .send({ name: "Workspace One" });
    expect(ws1Res.status).toBe(201);
    const ws1Id = ws1Res.body.workspace.id as string;
    createdWorkspaceIds.push(ws1Id);

    const ws2Res = await request(baseUrl)
      .post("/api/workspaces")
      .set(bearer(owner.token))
      .send({ name: "Workspace Two" });
    expect(ws2Res.status).toBe(201);
    const ws2Id = ws2Res.body.workspace.id as string;
    createdWorkspaceIds.push(ws2Id);

    // Add viewer & commenter to workspace 1 only
    await request(baseUrl)
      .post(`/api/workspaces/${ws1Id}/members`)
      .set(bearer(owner.token))
      .send({ userId: viewer.user.id, roleCodes: ["VIEWER"] })
      .expect(201);
    await request(baseUrl)
      .post(`/api/workspaces/${ws1Id}/members`)
      .set(bearer(owner.token))
      .send({ userId: commenter.user.id, roleCodes: ["COMMENTER"] })
      .expect(201);

    // 2. Templates catalog
    const tplRes = await request(baseUrl).get("/api/templates").set(bearer(owner.token));
    expect(tplRes.status).toBe(200);
    expect(tplRes.body.templates).toHaveLength(6);

    // 3. Create board from template via CRDT layer
    const boardRes = await request(baseUrl)
      .post(`/api/workspaces/${ws1Id}/boards`)
      .set(bearer(owner.token))
      .send({ title: "Sprint Retro", templateId: "retrospective" });
    expect(boardRes.status).toBe(201);
    const boardId = boardRes.body.board.id as string;

    const docRes = await request(baseUrl)
      .get(`/api/boards/${boardId}/document`)
      .set(bearer(owner.token));
    expect(docRes.status).toBe(200);
    expect(docRes.body.objects.length).toBeGreaterThan(8);

    // 4. Independent duplication
    const dupRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/duplicate`)
      .set(bearer(owner.token))
      .send({ title: "Sprint Retro Copy" });
    expect(dupRes.status).toBe(201);
    const dupId = dupRes.body.board.id as string;

    // Mutate duplicate via document API & confirm original is untouched
    const dupDocBefore = await request(baseUrl)
      .get(`/api/boards/${dupId}/document`)
      .set(bearer(owner.token));
    expect(dupDocBefore.status).toBe(200);
    const saveDup = await request(baseUrl)
      .put(`/api/boards/${dupId}/document`)
      .set(bearer(owner.token))
      .send({
        expectedVersion: dupDocBefore.body.version,
        objects: [
          ...dupDocBefore.body.objects,
          {
            id: "dup-only-sticky",
            type: "sticky_note",
            x: 10,
            y: 10,
            width: 180,
            height: 120,
            zIndex: dupDocBefore.body.objects.length,
            text: "Only in copy",
            backgroundColor: "#fef08a",
            textColor: "#1e293b",
            updatedAt: new Date().toISOString(),
            updatedBy: owner.user.id,
          },
        ],
      });
    expect(saveDup.status).toBe(200);

    const origObjs = await request(baseUrl)
      .get(`/api/boards/${boardId}/document`)
      .set(bearer(owner.token));
    const dupObjs = await request(baseUrl)
      .get(`/api/boards/${dupId}/document`)
      .set(bearer(owner.token));
    expect(dupObjs.body.objects.length).toBe(origObjs.body.objects.length + 1);

    // 5. Apply template RBAC: viewer denied, owner allowed
    await request(baseUrl)
      .post(`/api/boards/${boardId}/template`)
      .set(bearer(viewer.token))
      .send({ templateId: "kanban", mode: "append", offsetX: 1500 })
      .expect(403);

    const applyRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/template`)
      .set(bearer(owner.token))
      .send({ templateId: "kanban", mode: "append", offsetX: 1500 });
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.objectCount).toBeGreaterThan(docRes.body.objects.length);

    // 6. Export RBAC: viewer denied, commenter & owner allowed
    await request(baseUrl)
      .get(`/api/boards/${boardId}/export?format=svg`)
      .set(bearer(viewer.token))
      .expect(403);

    const svgExport = await request(baseUrl)
      .get(`/api/boards/${boardId}/export?format=svg`)
      .set(bearer(commenter.token));
    expect(svgExport.status).toBe(200);
    expect(svgExport.headers["content-type"]).toContain("image/svg+xml");
    const svgBody = Buffer.isBuffer(svgExport.body)
      ? svgExport.body.toString("utf8")
      : String(svgExport.text ?? svgExport.body);
    expect(svgBody).toContain("<svg");

    const jsonExport = await request(baseUrl)
      .get(`/api/boards/${boardId}/export?format=json`)
      .set(bearer(owner.token));
    expect(jsonExport.status).toBe(200);
    expect(jsonExport.body.version).toBe(1);

    // 7. Favorites, recents, and search
    await request(baseUrl).put(`/api/boards/${boardId}/favorite`).set(bearer(owner.token)).expect(200);
    await request(baseUrl).post(`/api/boards/${boardId}/visit`).set(bearer(owner.token)).expect(200);

    const favList = await request(baseUrl)
      .get("/api/boards?favorite=true")
      .set(bearer(owner.token));
    expect(favList.status).toBe(200);
    expect(favList.body.boards.some((b: { id: string }) => b.id === boardId)).toBe(true);

    const recentList = await request(baseUrl)
      .get("/api/boards?recent=true&sort=recent")
      .set(bearer(owner.token));
    expect(recentList.status).toBe(200);
    expect(recentList.body.boards[0]?.id).toBe(boardId);

    const searchList = await request(baseUrl)
      .get("/api/boards?search=Retro%20Copy")
      .set(bearer(owner.token));
    expect(searchList.status).toBe(200);
    expect(searchList.body.boards).toHaveLength(1);
    expect(searchList.body.boards[0]?.id).toBe(dupId);

    // 8. Move board RBAC: viewer denied; owner moves to ws2
    await request(baseUrl)
      .post(`/api/boards/${dupId}/move`)
      .set(bearer(viewer.token))
      .send({ targetWorkspaceId: ws2Id })
      .expect(403);

    const moveRes = await request(baseUrl)
      .post(`/api/boards/${dupId}/move`)
      .set(bearer(owner.token))
      .send({ targetWorkspaceId: ws2Id });
    expect(moveRes.status).toBe(200);
    expect(moveRes.body.board.workspaceId).toBe(ws2Id);

    // 9. Comments thread create + reply + resolve
    const rootComment = await request(baseUrl)
      .post(`/api/boards/${boardId}/comments`)
      .set(bearer(commenter.token))
      .send({ content: "Let's discuss this!", position: { x: 100, y: 200 } });
    expect(rootComment.status).toBe(201);
    const threadId = rootComment.body.comment.id as string;

    await request(baseUrl)
      .post(`/api/boards/${boardId}/comments`)
      .set(bearer(owner.token))
      .send({ content: "Good catch!", parentId: threadId })
      .expect(201);

    await request(baseUrl)
      .post(`/api/boards/${boardId}/comments/${threadId}/resolve`)
      .set(bearer(owner.token))
      .expect(200);

    // 10. Archive, restore & history activity events
    await request(baseUrl).post(`/api/boards/${boardId}/archive`).set(bearer(owner.token)).expect(200);
    await request(baseUrl).post(`/api/boards/${boardId}/restore`).set(bearer(owner.token)).expect(200);

    const verRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/versions`)
      .set(bearer(owner.token))
      .send({ label: "Checkpoint 1" });
    expect(verRes.status).toBe(201);

    await request(baseUrl)
      .post(`/api/boards/${boardId}/versions/${verRes.body.version.id}/restore`)
      .set(bearer(owner.token))
      .expect(200);

    const activityRes = await request(baseUrl)
      .get(`/api/boards/${boardId}/activity?limit=50`)
      .set(bearer(owner.token));
    expect(activityRes.status).toBe(200);
    const eventTypes = new Set(activityRes.body.events.map((e: { type: string }) => e.type));
    expect(eventTypes.has("BOARD_CREATED")).toBe(true);
    expect(eventTypes.has("BOARD_ARCHIVED")).toBe(true);
    expect(eventTypes.has("BOARD_RESTORED")).toBe(true);
    expect(eventTypes.has("BOARD_VERSION_RESTORED")).toBe(true);
    expect(eventTypes.has("COMMENT_CREATED")).toBe(true);
    expect(eventTypes.has("COMMENT_REPLIED")).toBe(true);
    expect(eventTypes.has("COMMENT_RESOLVED")).toBe(true);
  });

  it("rejects non-binary spam and handles graceful WebSocket shutdown on single port", async () => {
    const owner = await registerUser("ws-owner");
    const wsRes = await request(baseUrl)
      .post("/api/workspaces")
      .set(bearer(owner.token))
      .send({ name: "WS Test Workspace" });
    const wsId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(wsId);

    const boardRes = await request(baseUrl)
      .post(`/api/workspaces/${wsId}/boards`)
      .set(bearer(owner.token))
      .send({ title: "WS Hardening Board" });
    const boardId = boardRes.body.board.id as string;

    const ticketRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/ws-ticket`)
      .set(bearer(owner.token));
    expect(ticketRes.status).toBe(201);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?boardId=${boardId}&ticket=${ticketRes.body.ticket}`, {
      headers: { Origin: ORIGIN },
    });

    await new Promise<void>((resolveOpen, rejectOpen) => {
      ws.once("open", () => resolveOpen());
      ws.once("error", rejectOpen);
    });

    const closePromise = new Promise<number>((resolveClose) => {
      ws.once("close", (code) => resolveClose(code));
    });

    // Send 3 non-binary text frames -> should close with 1003 Unsupported Data
    ws.send("bad-text-1");
    ws.send("bad-text-2");
    ws.send("bad-text-3");

    const code = await closePromise;
    expect(code).toBe(1003);

    // Confirm binary Yjs sync still connects cleanly
    const t2 = await request(baseUrl)
      .post(`/api/boards/${boardId}/ws-ticket`)
      .set(bearer(owner.token));
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?boardId=${boardId}&ticket=${t2.body.ticket}`, {
      headers: { Origin: ORIGIN },
    });
    await new Promise<void>((resolveOpen, rejectOpen) => {
      ws2.once("open", () => resolveOpen());
      ws2.once("error", rejectOpen);
    });

    const doc = new Y.Doc();
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MESSAGE_TYPE.SYNC);
    syncProtocol.writeSyncStep1(enc, doc);
    ws2.send(encoding.toUint8Array(enc));
    ws2.close();
    doc.destroy();
  });
});
