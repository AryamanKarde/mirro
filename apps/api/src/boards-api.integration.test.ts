import { createPrismaClient, type PrismaClient } from "@mirro/database";
import dotenv from "dotenv";
import { resolve } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadApiConfig } from "./config/env.js";
import { PrismaBoardDocumentPersistence } from "./services/board-document.persistence.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const TEST_RUN_ID = `p8-${Date.now()}`;
const TEST_PASSWORD = "MirroTestPassword!2026";

function testEmail(label: string): string {
  return `${TEST_RUN_ID}-${label}@mirro.test`.toLowerCase();
}

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe("Mirro Phase 8 API integration (Boards + Persistence + Eval API)", () => {
  let prisma: PrismaClient;
  let appEvalDisabled: ReturnType<typeof createApp>;
  let appEvalEnabled: ReturnType<typeof createApp>;
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const evalBoardIds: string[] = [];

  beforeAll(async () => {
    const baseEnv = {
      ...process.env,
      NODE_ENV: "test",
      AUTH_TOKEN_SECRET: "integration-test-secret-with-at-least-32-chars",
      AUTH_RATE_LIMIT_MAX: "500",
      REFRESH_RATE_LIMIT_MAX: "500",
    };

    const disabledConfig = loadApiConfig({ ...baseEnv, ENABLE_EVAL_API: "false" });
    const enabledConfig = loadApiConfig({ ...baseEnv, ENABLE_EVAL_API: "true" });

    prisma = createPrismaClient(disabledConfig.databaseUrl);
    appEvalDisabled = createApp({ prisma, config: disabledConfig });
    appEvalEnabled = createApp({ prisma, config: enabledConfig });

    const roleCount = await prisma.role.count();
    const permCount = await prisma.permission.count();
    expect(roleCount).toBe(8);
    expect(permCount).toBe(26);
  });

  afterAll(async () => {
    if (evalBoardIds.length > 0) {
      const boards = await prisma.board.findMany({
        where: { id: { in: evalBoardIds } },
        select: { workspaceId: true },
      });
      const wsIds = boards.map((b) => b.workspaceId);
      const members = await prisma.workspaceMembership.findMany({
        where: { workspaceId: { in: wsIds } },
        select: { userId: true },
      });
      await prisma.workspace.deleteMany({ where: { id: { in: wsIds } } });
      await prisma.user.deleteMany({ where: { id: { in: members.map((m) => m.userId) } } });
    }
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  async function registerUser(label: string) {
    const email = testEmail(label);
    const res = await request(appEvalDisabled).post("/api/auth/register").send({
      email,
      password: TEST_PASSWORD,
      displayName: label,
    });
    expect(res.status).toBe(201);
    createdUserIds.push(res.body.user.id);
    return {
      user: res.body.user as { id: string; email: string; displayName: string },
      token: res.body.accessToken as string,
    };
  }

  it("1. gates POST /api/eval/session and /api/boards/:boardId/objects behind ENABLE_EVAL_API=true", async () => {
    // Disabled by default -> 404 on all evaluation endpoints
    const disabledRes = await request(appEvalDisabled).post("/api/eval/session");
    expect(disabledRes.status).toBe(404);

    const disabledGetObjects = await request(appEvalDisabled).get("/api/boards/any-board-id/objects");
    expect(disabledGetObjects.status).toBe(404);

    const disabledPostObjects = await request(appEvalDisabled)
      .post("/api/boards/any-board-id/objects")
      .send({ type: "sticky", x: 0, y: 0, w: 100, h: 80, text: "Denied" });
    expect(disabledPostObjects.status).toBe(404);

    const disabledPatchObjects = await request(appEvalDisabled)
      .patch("/api/boards/any-board-id/objects/any-id")
      .send({ text: "Denied" });
    expect(disabledPatchObjects.status).toBe(404);

    // Enabled -> creates isolated session with exact keys
    const enabledRes = await request(appEvalEnabled).post("/api/eval/session");
    expect(enabledRes.status).toBe(201);
    expect(Object.keys(enabledRes.body).sort()).toEqual([
      "board_id",
      "commenter_token",
      "editor_token",
      "owner_token",
      "viewer_token",
    ]);
    evalBoardIds.push(enabledRes.body.board_id);

    const { board_id, owner_token, editor_token, commenter_token, viewer_token } = enabledRes.body;

    // Empty initially
    const initialGet = await request(appEvalEnabled)
      .get(`/api/boards/${board_id}/objects`)
      .set(authHeader(viewer_token));
    expect(initialGet.status).toBe(200);
    expect(initialGet.body).toEqual({ objects: [] });

    // Create all 6 supported object types
    const allTypes = ["sticky", "rect", "ellipse", "text", "connector", "frame"] as const;
    const createdIds: Record<string, string> = {};

    for (let i = 0; i < allTypes.length; i += 1) {
      const type = allTypes[i]!;
      const token = i % 2 === 0 ? owner_token : editor_token;
      const postRes = await request(appEvalEnabled)
        .post(`/api/boards/${board_id}/objects`)
        .set(authHeader(token))
        .send({
          type,
          x: i * 10,
          y: i * 20,
          w: 100,
          h: 80,
          text: type === "connector" ? "" : `Example ${type}`,
        });
      expect(postRes.status).toBe(201);
      expect(Object.keys(postRes.body)).toEqual(["id"]);
      createdIds[type] = postRes.body.id;
    }

    // Commenter & viewer cannot create or update objects
    for (const readonlyToken of [commenter_token, viewer_token]) {
      const denyCreate = await request(appEvalEnabled)
        .post(`/api/boards/${board_id}/objects`)
        .set(authHeader(readonlyToken))
        .send({ type: "sticky", x: 0, y: 0, w: 100, h: 100, text: "Denied" });
      expect(denyCreate.status).toBe(403);

      const denyPatch = await request(appEvalEnabled)
        .patch(`/api/boards/${board_id}/objects/${createdIds.sticky}`)
        .set(authHeader(readonlyToken))
        .send({ text: "Denied patch" });
      expect(denyPatch.status).toBe(403);
    }

    // Patch sticky via editor token
    const patchRes = await request(appEvalEnabled)
      .patch(`/api/boards/${board_id}/objects/${createdIds.sticky}`)
      .set(authHeader(editor_token))
      .send({ x: 99, text: "Updated sticky" });
    expect(patchRes.status).toBe(200);
    expect(Object.keys(patchRes.body).sort()).toEqual(["h", "id", "text", "type", "w", "x", "y"]);
    expect(patchRes.body).toMatchObject({
      id: createdIds.sticky,
      type: "sticky",
      x: 99,
      text: "Updated sticky",
    });

    // Verify exact GET response shape when eval API is enabled
    const getRes = await request(appEvalEnabled)
      .get(`/api/boards/${board_id}/objects`)
      .set(authHeader(commenter_token));
    expect(getRes.status).toBe(200);
    expect(Object.keys(getRes.body)).toEqual(["objects"]);
    expect(getRes.body.objects).toHaveLength(6);
    for (const obj of getRes.body.objects as Array<Record<string, unknown>>) {
      expect(Object.keys(obj).sort()).toEqual(["h", "id", "text", "type", "w", "x", "y"]);
    }

    // Invalid payload rejected
    const badPayload = await request(appEvalEnabled)
      .post(`/api/boards/${board_id}/objects`)
      .set(authHeader(owner_token))
      .send({ type: "polygon", x: 0, y: 0, w: -5, h: 100 });
    expect(badPayload.status).toBe(400);

    // Patch missing object -> 404
    const missingObj = await request(appEvalEnabled)
      .patch(`/api/boards/${board_id}/objects/nonexistent-id`)
      .set(authHeader(owner_token))
      .send({ text: "Nope" });
    expect(missingObj.status).toBe(404);
  });

  it("2. supports full board CRUD, pagination, archive/restore, duplicate isolation, and version history", async () => {
    const owner = await registerUser("owner2");
    const wsRes = await request(appEvalDisabled)
      .post("/api/workspaces")
      .set(authHeader(owner.token))
      .send({ name: "Product Design" });
    expect(wsRes.status).toBe(201);
    const wsId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(wsId);

    // Create 3 boards
    const createdBoards: string[] = [];
    for (const title of ["Alpha Board", "Beta Board", "Gamma Board"]) {
      const bRes = await request(appEvalDisabled)
        .post(`/api/workspaces/${wsId}/boards`)
        .set(authHeader(owner.token))
        .send({ title, description: `Description for ${title}` });
      expect(bRes.status).toBe(201);
      expect(bRes.body.board.description).toBe(`Description for ${title}`);
      expect(bRes.body.board.archivedAt).toBeNull();
      createdBoards.push(bRes.body.board.id);
    }

    const alphaId = createdBoards[0]!;

    // Paginated cross-workspace board list
    const page1 = await request(appEvalDisabled)
      .get(`/api/boards?workspaceId=${wsId}&page=1&limit=2`)
      .set(authHeader(owner.token));
    expect(page1.status).toBe(200);
    expect(page1.body.boards).toHaveLength(2);
    expect(page1.body.pagination).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasMore: true,
    });

    // Search filter
    const searchRes = await request(appEvalDisabled)
      .get(`/api/boards?workspaceId=${wsId}&search=alpha`)
      .set(authHeader(owner.token));
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.boards).toHaveLength(1);
    expect(searchRes.body.boards[0].id).toBe(alphaId);

    // Add an object, create snapshot v2, modify, restore v2 as a new forward version
    const obj1 = await request(appEvalEnabled)
      .post(`/api/boards/${alphaId}/objects`)
      .set(authHeader(owner.token))
      .send({ type: "sticky", x: 10, y: 10, w: 120, h: 100, text: "V2 Note" });
    expect(obj1.status).toBe(201);

    const snapRes = await request(appEvalDisabled)
      .post(`/api/boards/${alphaId}/versions`)
      .set(authHeader(owner.token))
      .send({ label: "Checkpoint 1" });
    expect(snapRes.status).toBe(201);
    expect(snapRes.body.version.label).toBe("Checkpoint 1");
    expect(snapRes.body.version.snapshot).toBeUndefined();
    const checkpointId = snapRes.body.version.id as string;

    // Modify object after snapshot
    await request(appEvalEnabled)
      .patch(`/api/boards/${alphaId}/objects/${obj1.body.id}`)
      .set(authHeader(owner.token))
      .send({ text: "Modified Later" });

    // Restore snapshot -> creates new forward version
    const restoreRes = await request(appEvalDisabled)
      .post(`/api/boards/${alphaId}/versions/${checkpointId}/restore`)
      .set(authHeader(owner.token));
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.documentVersion).toBeGreaterThan(snapRes.body.version.version);

    const afterRestore = await request(appEvalEnabled)
      .get(`/api/boards/${alphaId}/objects`)
      .set(authHeader(owner.token));
    expect(afterRestore.body.objects[0].text).toBe("V2 Note");

    // Version history preserved (not deleted)
    const versionsList = await request(appEvalDisabled)
      .get(`/api/boards/${alphaId}/versions?page=1&limit=10`)
      .set(authHeader(owner.token));
    expect(versionsList.status).toBe(200);
    expect(versionsList.body.versions.length).toBeGreaterThanOrEqual(3);

    // Duplicate board -> copies state independently
    const dupRes = await request(appEvalDisabled)
      .post(`/api/boards/${alphaId}/duplicate`)
      .set(authHeader(owner.token))
      .send({ title: "Alpha Copy" });
    expect(dupRes.status).toBe(201);
    const dupId = dupRes.body.board.id as string;

    const dupObjGet = await request(appEvalEnabled)
      .get(`/api/boards/${dupId}/objects`)
      .set(authHeader(owner.token));
    expect(dupObjGet.body.objects).toHaveLength(1);
    expect(dupObjGet.body.objects[0].text).toBe("V2 Note");

    // Mutate duplicate, verify original unchanged
    await request(appEvalEnabled)
      .patch(`/api/boards/${dupId}/objects/${obj1.body.id}`)
      .set(authHeader(owner.token))
      .send({ text: "Only In Copy" });
    const origCheck = await request(appEvalEnabled)
      .get(`/api/boards/${alphaId}/objects`)
      .set(authHeader(owner.token));
    expect(origCheck.body.objects[0].text).toBe("V2 Note");

    // Archive board -> blocks writes with 409 BOARD_ARCHIVED, excluded from default list
    const archiveRes = await request(appEvalDisabled)
      .post(`/api/boards/${alphaId}/archive`)
      .set(authHeader(owner.token));
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.board.archivedAt).not.toBeNull();

    const blockedMutation = await request(appEvalEnabled)
      .post(`/api/boards/${alphaId}/objects`)
      .set(authHeader(owner.token))
      .send({ type: "text", x: 0, y: 0, w: 100, h: 40, text: "Blocked" });
    expect(blockedMutation.status).toBe(409);
    expect(blockedMutation.body.error.code).toBe("BOARD_ARCHIVED");

    const archivedList = await request(appEvalDisabled)
      .get(`/api/boards?workspaceId=${wsId}&archived=true`)
      .set(authHeader(owner.token));
    expect(archivedList.body.boards.map((b: { id: string }) => b.id)).toEqual([alphaId]);

    // Restore archived board -> writes allowed again
    const unarchiveRes = await request(appEvalDisabled)
      .post(`/api/boards/${alphaId}/restore`)
      .set(authHeader(owner.token));
    expect(unarchiveRes.status).toBe(200);
    expect(unarchiveRes.body.board.archivedAt).toBeNull();

    const allowedMutation = await request(appEvalEnabled)
      .post(`/api/boards/${alphaId}/objects`)
      .set(authHeader(owner.token))
      .send({ type: "text", x: 0, y: 0, w: 100, h: 40, text: "Allowed Again" });
    expect(allowedMutation.status).toBe(201);

    // Delete board -> 404 thereafter
    const delRes = await request(appEvalDisabled)
      .delete(`/api/boards/${dupId}`)
      .set(authHeader(owner.token));
    expect(delRes.status).toBe(204);
    const getDeleted = await request(appEvalDisabled)
      .get(`/api/boards/${dupId}`)
      .set(authHeader(owner.token));
    expect(getDeleted.status).toBe(404);
  });

  it("3. enforces external board grants, restricted access, paginated memberships, and share link hygiene", async () => {
    const owner = await registerUser("owner3");
    const external = await registerUser("external3");

    const wsRes = await request(appEvalDisabled)
      .post("/api/workspaces")
      .set(authHeader(owner.token))
      .send({ name: "Shared WS" });
    const wsId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(wsId);

    const b1 = await request(appEvalDisabled)
      .post(`/api/workspaces/${wsId}/boards`)
      .set(authHeader(owner.token))
      .send({ title: "Public In WS" });
    const b2 = await request(appEvalDisabled)
      .post(`/api/workspaces/${wsId}/boards`)
      .set(authHeader(owner.token))
      .send({ title: "Restricted Target" });

    // External user sees nothing before grant
    const beforeGrant = await request(appEvalDisabled)
      .get("/api/boards")
      .set(authHeader(external.token));
    expect(beforeGrant.body.boards).toHaveLength(0);

    // Set b2 to RESTRICTED via PATCH /access
    const accessRes = await request(appEvalDisabled)
      .patch(`/api/boards/${b2.body.board.id}/access`)
      .set(authHeader(owner.token))
      .send({ accessMode: "RESTRICTED" });
    expect(accessRes.status).toBe(200);
    expect(accessRes.body.board.accessMode).toBe("RESTRICTED");

    // Grant external user VIEWER on b2
    const grantRes = await request(appEvalDisabled)
      .post(`/api/boards/${b2.body.board.id}/grants`)
      .set(authHeader(owner.token))
      .send({ userId: external.user.id, roleCodes: ["VIEWER"] });
    expect(grantRes.status).toBe(201);

    // External user sees ONLY b2 (not b1!)
    const afterGrant = await request(appEvalDisabled)
      .get("/api/boards")
      .set(authHeader(external.token));
    expect(afterGrant.body.boards.map((b: { id: string }) => b.id)).toEqual([b2.body.board.id]);

    // External viewer cannot manage share links
    const deniedShare = await request(appEvalDisabled)
      .post(`/api/boards/${b2.body.board.id}/share-links`)
      .set(authHeader(external.token))
      .send({ roleCode: "VIEWER" });
    expect(deniedShare.status).toBe(403);

    // Owner creates, lists (no tokenHash leaked!), and revokes share link
    const linkRes = await request(appEvalDisabled)
      .post(`/api/boards/${b1.body.board.id}/share-links`)
      .set(authHeader(owner.token))
      .send({ roleCode: "COMMENTER", maxUses: 5 });
    expect(linkRes.status).toBe(201);
    expect(linkRes.body.token).toBeTruthy();
    expect(JSON.stringify(linkRes.body)).not.toContain("tokenHash");

    const listLinks = await request(appEvalDisabled)
      .get(`/api/boards/${b1.body.board.id}/share-links?page=1&limit=10`)
      .set(authHeader(owner.token));
    expect(listLinks.status).toBe(200);
    expect(listLinks.body.shareLinks).toHaveLength(1);
    expect(listLinks.body.pagination.total).toBe(1);
    expect(JSON.stringify(listLinks.body)).not.toContain("tokenHash");

    const revokeRes = await request(appEvalDisabled)
      .delete(`/api/boards/${b1.body.board.id}/share-links/${linkRes.body.shareLink.id}`)
      .set(authHeader(owner.token));
    expect(revokeRes.status).toBe(204);

    // Paginated workspace list & members
    const wsList = await request(appEvalDisabled)
      .get("/api/workspaces?page=1&limit=10")
      .set(authHeader(owner.token));
    expect(wsList.status).toBe(200);
    expect(wsList.body.pagination.total).toBeGreaterThanOrEqual(1);

    const membersRes = await request(appEvalDisabled)
      .get(`/api/workspaces/${wsId}/members?page=1&limit=10`)
      .set(authHeader(owner.token));
    expect(membersRes.status).toBe(200);
    expect(membersRes.body.members).toHaveLength(1);
    expect(membersRes.body.pagination.total).toBe(1);
  });

  it("4. rolls back board creation atomically if document initialization fails", async () => {
    const owner = await registerUser("owner4");
    const wsRes = await request(appEvalDisabled)
      .post("/api/workspaces")
      .set(authHeader(owner.token))
      .send({ name: "Tx Rollback WS" });
    const wsId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(wsId);

    const realPersistence = new PrismaBoardDocumentPersistence(prisma);
    const failingPersistence: PrismaBoardDocumentPersistence = Object.create(realPersistence);
    failingPersistence.initialize = async () => {
      throw new Error("Simulated document persistence failure");
    };

    const config = loadApiConfig({
      ...process.env,
      NODE_ENV: "test",
      AUTH_TOKEN_SECRET: "integration-test-secret-with-at-least-32-chars",
      AUTH_RATE_LIMIT_MAX: "500",
      REFRESH_RATE_LIMIT_MAX: "500",
    });
    const failingApp = createApp({
      prisma,
      config,
      boardDocumentPersistence: failingPersistence,
    });

    const res = await request(failingApp)
      .post(`/api/workspaces/${wsId}/boards`)
      .set(authHeader(owner.token))
      .send({ title: "Should Roll Back" });
    expect(res.status).toBe(500);

    const count = await prisma.board.count({
      where: { workspaceId: wsId, title: "Should Roll Back" },
    });
    expect(count).toBe(0);
  });

  it("5. returns 401 on missing/invalid/malformed auth tokens", async () => {
    expect((await request(appEvalDisabled).get("/api/boards")).status).toBe(401);
    expect(
      (
        await request(appEvalDisabled)
          .get("/api/boards")
          .set({ Authorization: "Bearer not-a-real-jwt" })
      ).status,
    ).toBe(401);
  });
});
