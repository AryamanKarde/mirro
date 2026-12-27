import {
  TRANSACTION_ORIGINS,
  createBoardDoc,
  createObject,
  getBoardObjectFromDoc,
} from "@mirro/crdt";
import { createPrismaClient, type PrismaClient } from "@mirro/database";
import {
  WS_MESSAGE_TYPE,
  type RealtimeMetaMessage,
  type StickyNoteObject,
} from "@mirro/shared";
import dotenv from "dotenv";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { resolve } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket, { type RawData } from "ws";
import * as syncProtocol from "y-protocols/sync";
import type * as Y from "yjs";
import { loadApiConfig } from "./config/env.js";
import { createMirroServer, type MirroServer } from "./server.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const TEST_RUN_ID = `authz-${Date.now()}`;
const TEST_PASSWORD = "MirroAuthzTestPassword!2026";
const ALLOWED_ORIGIN = "http://localhost:5173";

function testEmail(label: string): string {
  return `${TEST_RUN_ID}-${label}@mirro.test`.toLowerCase();
}

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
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

function rawDataToUint8(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return new Uint8Array(data);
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

interface WsClient {
  ws: WebSocket;
  doc: Y.Doc;
  metaMessages: RealtimeMetaMessage[];
  closeEvent: { code: number; reason: string } | null;
  waitForSync(): Promise<void>;
  waitForMeta(predicate: (msg: RealtimeMetaMessage) => boolean): Promise<RealtimeMetaMessage>;
  waitForClose(timeoutMs?: number): Promise<{ code: number; reason: string }>;
  close(): Promise<void>;
}

async function connectWs(port: number, boardId: string, ticket: string): Promise<WsClient> {
  const doc = createBoardDoc();
  const metaMessages: RealtimeMetaMessage[] = [];
  let synced = false;
  let closed = false;
  let closeEvent: { code: number; reason: string } | null = null;
  const closeWaiters: Array<(event: { code: number; reason: string }) => void> = [];

  const url = `ws://127.0.0.1:${port}/ws?boardId=${encodeURIComponent(boardId)}&ticket=${encodeURIComponent(ticket)}`;
  const ws = new WebSocket(url, { headers: { Origin: ALLOWED_ORIGIN } });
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
  doc.on("update", onDocUpdate);

  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (!isBinary) return;
    const decoder = decoding.createDecoder(rawDataToUint8(data));
    const type = decoding.readVarUint(decoder);
    if (type === WS_MESSAGE_TYPE.SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);
      const syncType = syncProtocol.readSyncMessage(decoder, encoder, doc, "remote");
      if (syncType === syncProtocol.messageYjsSyncStep2) {
        synced = true;
      }
      if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(encoder));
      }
    } else if (type === WS_MESSAGE_TYPE.META) {
      const msg = JSON.parse(decoding.readVarString(decoder)) as RealtimeMetaMessage;
      metaMessages.push(msg);
    }
  });

  ws.on("close", (code, reasonBuf) => {
    closed = true;
    closeEvent = { code, reason: reasonBuf.toString("utf8") };
    while (closeWaiters.length > 0) {
      closeWaiters.shift()!(closeEvent);
    }
  });

  await new Promise<void>((resolvePromise, reject) => {
    ws.once("open", () => resolvePromise());
    ws.once("error", (err) => reject(err));
  });

  // Send client SyncStep1 so server responds with SyncStep2 (marking synced=true).
  const step1 = encoding.createEncoder();
  encoding.writeVarUint(step1, WS_MESSAGE_TYPE.SYNC);
  syncProtocol.writeSyncStep1(step1, doc);
  ws.send(encoding.toUint8Array(step1));

  return {
    ws,
    doc,
    metaMessages,
    get closeEvent() {
      return closeEvent;
    },
    waitForSync: () => waitForCondition(() => synced),
    waitForMeta: async (predicate) => {
      await waitForCondition(() => metaMessages.some(predicate));
      return metaMessages.find(predicate)!;
    },
    waitForClose: (timeoutMs = 5000) => {
      if (closeEvent) return Promise.resolve(closeEvent);
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for WS close after ${timeoutMs}ms`)),
          timeoutMs,
        );
        closeWaiters.push((evt) => {
          clearTimeout(timer);
          resolvePromise(evt);
        });
      });
    },
    close: async () => {
      doc.off("update", onDocUpdate);
      if (!closed && ws.readyState !== WebSocket.CLOSED) {
        await new Promise<void>((resolvePromise) => {
          ws.once("close", () => resolvePromise());
          ws.close();
        });
      }
      doc.destroy();
    },
  };
}

describe("Mirro Complete Authorization & Collaboration Workflows", () => {
  let prisma: PrismaClient;
  let server: MirroServer;
  let port: number;
  let baseUrl: string;
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  beforeAll(async () => {
    const config = loadApiConfig({
      ...process.env,
      NODE_ENV: "test",
      AUTH_TOKEN_SECRET: "authz-workflows-secret-with-at-least-32-chars",
      CORS_ORIGIN: ALLOWED_ORIGIN,
      AUTH_RATE_LIMIT_MAX: "1000",
      REFRESH_RATE_LIMIT_MAX: "1000",
      WS_TICKET_TTL_SECONDS: "30",
    });

    prisma = createPrismaClient(config.databaseUrl);
    server = await createMirroServer({
      prisma,
      config,
      enableRedis: false,
      heartbeatIntervalMs: 60_000,
      idleRoomTtlMs: 60_000,
    });
    port = await server.start(0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await server.close();
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  async function registerUser(label: string, displayName = label) {
    const res = await request(baseUrl).post("/api/auth/register").send({
      email: testEmail(label),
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

  async function createWorkspaceAndBoard(
    ownerToken: string,
    title: string,
    accessMode: "INHERIT" | "RESTRICTED" = "INHERIT",
  ) {
    const wsRes = await request(baseUrl)
      .post("/api/workspaces")
      .set(authHeader(ownerToken))
      .send({ name: `${title} WS` });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const boardRes = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/boards`)
      .set(authHeader(ownerToken))
      .send({ title, accessMode });
    expect(boardRes.status).toBe(201);
    const boardId = boardRes.body.board.id as string;
    return { workspaceId, boardId };
  }

  async function issueWsTicket(bearerToken: string, boardId: string) {
    const res = await request(baseUrl)
      .post(`/api/boards/${boardId}/ws-ticket`)
      .set(authHeader(bearerToken));
    expect(res.status).toBe(201);
    return res.body as { ticket: string; canEdit: boolean };
  }

  it("PART 1 & 2: enforces incremental role add/remove, union semantics, hierarchy guards, collaborators directory, and transactional mode switch", async () => {
    const owner = await registerUser("p1-owner", "Owner");
    const admin = await registerUser("p1-admin", "Admin");
    const member = await registerUser("p1-member", "Member");
    const external = await registerUser("p1-ext", "External");
    const { workspaceId, boardId } = await createWorkspaceAndBoard(owner.accessToken, "RBAC Board");

    const addAdmin = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: admin.user.id, roleCodes: ["ADMIN"] });
    expect(addAdmin.status).toBe(201);

    const addMember = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(admin.accessToken))
      .send({ userId: member.user.id, roleCodes: ["VIEWER"] });
    expect(addMember.status).toBe(201);
    const memberMembershipId = addMember.body.member.id as string;

    // Incremental role add (VIEWER + COMMENTER union)
    const addCommenter = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members/${memberMembershipId}/roles`)
      .set(authHeader(admin.accessToken))
      .send({ roleCodes: ["COMMENTER"] });
    expect(addCommenter.status).toBe(200);
    expect(addCommenter.body.member.roleCodes).toEqual(["COMMENTER", "VIEWER"]);

    // Add EDITOR incrementally -> gets object.create & comment.resolve
    const addEditor = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members/${memberMembershipId}/roles`)
      .set(authHeader(admin.accessToken))
      .send({ roleCodes: ["EDITOR"] });
    expect(addEditor.status).toBe(200);
    expect(addEditor.body.member.roleCodes).toEqual(["COMMENTER", "EDITOR", "VIEWER"]);

    let access = await request(baseUrl)
      .get(`/api/boards/${boardId}/access`)
      .set(authHeader(member.accessToken));
    expect(access.body.access.effectivePermissions).toContain("object.create");
    expect(access.body.access.effectivePermissions).toContain("comment.resolve");
    expect(access.body.access.canEdit).toBe(true);
    expect(access.body.access.canComment).toBe(true);

    // ADMIN cannot add OWNER or ADMIN via incremental endpoint
    expect(
      (
        await request(baseUrl)
          .post(`/api/workspaces/${workspaceId}/members/${memberMembershipId}/roles`)
          .set(authHeader(admin.accessToken))
          .send({ roleCodes: ["OWNER"] })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(baseUrl)
          .post(`/api/workspaces/${workspaceId}/members/${memberMembershipId}/roles`)
          .set(authHeader(admin.accessToken))
          .send({ roleCodes: ["ADMIN"] })
      ).status,
    ).toBe(403);

    // Remove EDITOR incrementally -> loses object.create & comment.resolve, keeps COMMENTER
    const removeEditor = await request(baseUrl)
      .delete(`/api/workspaces/${workspaceId}/members/${memberMembershipId}/roles/EDITOR`)
      .set(authHeader(admin.accessToken));
    expect(removeEditor.status).toBe(200);
    expect(removeEditor.body.member.roleCodes).toEqual(["COMMENTER", "VIEWER"]);

    access = await request(baseUrl)
      .get(`/api/boards/${boardId}/access`)
      .set(authHeader(member.accessToken));
    expect(access.body.access.effectivePermissions).not.toContain("object.create");
    expect(access.body.access.effectivePermissions).not.toContain("comment.resolve");
    expect(access.body.access.effectivePermissions).toContain("comment.create");
    expect(access.body.access.canEdit).toBe(false);
    expect(access.body.access.canComment).toBe(true);

    // Cannot remove the last remaining role
    await request(baseUrl)
      .delete(`/api/workspaces/${workspaceId}/members/${memberMembershipId}/roles/COMMENTER`)
      .set(authHeader(admin.accessToken));
    const removeLast = await request(baseUrl)
      .delete(`/api/workspaces/${workspaceId}/members/${memberMembershipId}/roles/VIEWER`)
      .set(authHeader(admin.accessToken));
    expect(removeLast.status).toBe(400);
    expect(removeLast.body.error.code).toBe("CANNOT_REMOVE_LAST_ROLE");

    // External collaborator board grant with incremental role add/remove
    const extGrant = await request(baseUrl)
      .post(`/api/boards/${boardId}/grants`)
      .set(authHeader(owner.accessToken))
      .send({ userId: external.user.id, roleCodes: ["VIEWER"] });
    expect(extGrant.status).toBe(201);
    const grantId = extGrant.body.grant.id as string;

    const addGrantEditor = await request(baseUrl)
      .post(`/api/boards/${boardId}/grants/${grantId}/roles`)
      .set(authHeader(owner.accessToken))
      .send({ roleCodes: ["EDITOR"] });
    expect(addGrantEditor.status).toBe(200);
    expect(addGrantEditor.body.grant.roleCodes).toEqual(["EDITOR", "VIEWER"]);

    const removeGrantViewer = await request(baseUrl)
      .delete(`/api/boards/${boardId}/grants/${grantId}/roles/VIEWER`)
      .set(authHeader(owner.accessToken));
    expect(removeGrantViewer.status).toBe(200);
    expect(removeGrantViewer.body.grant.roleCodes).toEqual(["EDITOR"]);

    // Cannot remove last board grant role
    const removeLastGrantRole = await request(baseUrl)
      .delete(`/api/boards/${boardId}/grants/${grantId}/roles/EDITOR`)
      .set(authHeader(owner.accessToken));
    expect(removeLastGrantRole.status).toBe(400);
    expect(removeLastGrantRole.body.error.code).toBe("CANNOT_REMOVE_LAST_ROLE");

    // Create active share link on INHERIT board
    const linkRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/share-links`)
      .set(authHeader(owner.accessToken))
      .send({ readOnly: true });
    expect(linkRes.status).toBe(201);
    expect(linkRes.body.shareLink.roleCode).toBe("VIEWER");
    expect(linkRes.body.shareLink.isReadOnly).toBe(true);
    const shareToken = linkRes.body.token as string;
    const shareLinkId = linkRes.body.shareLink.id as string;

    // Unified collaborators list on INHERIT board
    const collabInherit = await request(baseUrl)
      .get(`/api/boards/${boardId}/collaborators`)
      .set(authHeader(owner.accessToken));
    expect(collabInherit.status).toBe(200);
    const memberEntry = (collabInherit.body.collaborators as Array<{ user: { id: string }; hasAccess: boolean }>)
      .find((c) => c.user.id === member.user.id);
    expect(memberEntry?.hasAccess).toBe(true);

    // Transactional switch INHERIT -> RESTRICTED auto-revokes active share link!
    const switchRes = await request(baseUrl)
      .patch(`/api/boards/${boardId}/access`)
      .set(authHeader(owner.accessToken))
      .send({ accessMode: "RESTRICTED" });
    expect(switchRes.status).toBe(200);
    expect(switchRes.body.board.accessMode).toBe("RESTRICTED");

    const dbLink = await prisma.shareLink.findUniqueOrThrow({ where: { id: shareLinkId } });
    expect(dbLink.revokedAt).not.toBeNull();

    // Share link cannot resolve after RESTRICTED switch
    expect(
      (await request(baseUrl).post("/api/share-links/resolve").send({ token: shareToken })).status,
    ).toBe(403);

    // Collaborators list reflects restricted exclusion accurately
    const collabRestricted = await request(baseUrl)
      .get(`/api/boards/${boardId}/collaborators`)
      .set(authHeader(owner.accessToken));
    const list = collabRestricted.body.collaborators as Array<{
      user: { id: string };
      hasAccess: boolean;
      matchedSources: string[];
    }>;
    expect(list.find((c) => c.user.id === owner.user.id)?.matchedSources).toEqual([
      "workspace_admin_override",
    ]);
    expect(list.find((c) => c.user.id === admin.user.id)?.matchedSources).toEqual([
      "workspace_admin_override",
    ]);
    expect(list.find((c) => c.user.id === external.user.id)?.hasAccess).toBe(true);
    expect(list.find((c) => c.user.id === member.user.id)?.hasAccess).toBe(false);

    // Role & sharing notifications persisted for member
    const memberNotifs = await request(baseUrl)
      .get("/api/notifications")
      .set(authHeader(member.accessToken));
    expect(memberNotifs.status).toBe(200);
    expect(
      (memberNotifs.body.notifications as Array<{ type: string }>).some(
        (n) => n.type === "ROLE_CHANGED",
      ),
    ).toBe(true);
    expect(
      (memberNotifs.body.notifications as Array<{ type: string }>).some(
        (n) => n.type === "BOARD_SHARING_CHANGED",
      ),
    ).toBe(true);
  });

  it("PART 3: enforces workspace & board invitations (hashed tokens, expiry, revocation, email match, double-accept race) and scoped anonymous share links", async () => {
    const owner = await registerUser("p3-owner", "Owner");
    const admin = await registerUser("p3-admin", "Admin");
    const invitee = await registerUser("p3-invitee", "Invitee");
    const wrongUser = await registerUser("p3-wrong", "Wrong");
    const { workspaceId, boardId } = await createWorkspaceAndBoard(owner.accessToken, "Share Board");

    await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: admin.user.id, roleCodes: ["ADMIN"] });

    // Unauthorized invitation creation denied for non-member / wrong role hierarchy
    expect(
      (
        await request(baseUrl)
          .post(`/api/workspaces/${workspaceId}/invitations`)
          .set(authHeader(wrongUser.accessToken))
          .send({ email: invitee.user.email, roleCode: "VIEWER" })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(baseUrl)
          .post(`/api/workspaces/${workspaceId}/invitations`)
          .set(authHeader(admin.accessToken))
          .send({ email: invitee.user.email, roleCode: "ADMIN" })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(baseUrl)
          .post(`/api/workspaces/${workspaceId}/invitations`)
          .set(authHeader(owner.accessToken))
          .send({ email: invitee.user.email, roleCode: "OWNER" })
      ).status,
    ).toBe(403);

    // Valid workspace invitation stores SHA-256 hash only (never raw token)
    const wsInviteRes = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/invitations`)
      .set(authHeader(admin.accessToken))
      .send({ email: invitee.user.email, roleCode: "COMMENTER" });
    expect(wsInviteRes.status).toBe(201);
    const wsInviteId = wsInviteRes.body.invitation.id as string;
    const wsInviteToken = wsInviteRes.body.token as string;
    expect(JSON.stringify(wsInviteRes.body)).not.toContain("tokenHash");

    const dbInvite = await prisma.invitation.findUniqueOrThrow({ where: { id: wsInviteId } });
    expect(dbInvite.tokenHash).not.toBe(wsInviteToken);
    expect(dbInvite.tokenHash).toMatch(/^[0-9a-f]{64}$/);

    // Invitee sees pending invitation in inbox AND received notification (no raw token!)
    const myInvites = await request(baseUrl)
      .get("/api/invitations/me")
      .set(authHeader(invitee.accessToken));
    expect(myInvites.status).toBe(200);
    expect((myInvites.body.invitations as Array<{ id: string }>).some((i) => i.id === wsInviteId)).toBe(true);

    const inviteeNotifs = await request(baseUrl)
      .get("/api/notifications")
      .set(authHeader(invitee.accessToken));
    expect(JSON.stringify(inviteeNotifs.body)).not.toContain(wsInviteToken);
    expect(JSON.stringify(inviteeNotifs.body)).not.toContain("tokenHash");

    // Wrong user cannot accept invitee's token
    const mismatchAccept = await request(baseUrl)
      .post("/api/invitations/accept")
      .set(authHeader(wrongUser.accessToken))
      .send({ token: wsInviteToken });
    expect(mismatchAccept.status).toBe(403);
    expect(mismatchAccept.body.error.code).toBe("INVITATION_EMAIL_MISMATCH");

    // Concurrent double-accept allows exactly ONE winner
    const [a1, a2] = await Promise.all([
      request(baseUrl)
        .post("/api/invitations/accept")
        .set(authHeader(invitee.accessToken))
        .send({ token: wsInviteToken }),
      request(baseUrl)
        .post("/api/invitations/accept")
        .set(authHeader(invitee.accessToken))
        .send({ token: wsInviteToken }),
    ]);
    const statuses = [a1.status, a2.status].sort();
    expect(statuses).toEqual([200, 409]);

    // Expired invitation rejected with 410
    const expInviteRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/invitations`)
      .set(authHeader(owner.accessToken))
      .send({ email: wrongUser.user.email, roleCode: "VIEWER" });
    expect(expInviteRes.status).toBe(201);
    const expInviteId = expInviteRes.body.invitation.id as string;
    const expToken = expInviteRes.body.token as string;
    await prisma.invitation.update({
      where: { id: expInviteId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expAccept = await request(baseUrl)
      .post("/api/invitations/accept")
      .set(authHeader(wrongUser.accessToken))
      .send({ token: expToken });
    expect(expAccept.status).toBe(410);
    expect(expAccept.body.error.code).toBe("INVITATION_EXPIRED");

    // Revoked invitation rejected with 410
    const revInviteRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/invitations`)
      .set(authHeader(owner.accessToken))
      .send({ email: wrongUser.user.email, roleCode: "EDITOR" });
    expect(revInviteRes.status).toBe(201);
    const revInviteId = revInviteRes.body.invitation.id as string;
    const revToken = revInviteRes.body.token as string;
    expect(
      (
        await request(baseUrl)
          .delete(`/api/boards/${boardId}/invitations/${revInviteId}`)
          .set(authHeader(owner.accessToken))
      ).status,
    ).toBe(204);
    const revAccept = await request(baseUrl)
      .post("/api/invitations/accept")
      .set(authHeader(wrongUser.accessToken))
      .send({ token: revToken });
    expect(revAccept.status).toBe(410);
    expect(revAccept.body.error.code).toBe("INVITATION_REVOKED");

    // Share link with readOnly:true & maxUses:1
    const roLinkRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/share-links`)
      .set(authHeader(owner.accessToken))
      .send({ readOnly: true, maxUses: 1 });
    expect(roLinkRes.status).toBe(201);
    const roToken = roLinkRes.body.token as string;
    const roLinkId = roLinkRes.body.shareLink.id as string;

    // Anonymous resolve succeeds once, second resolve fails due to maxUses=1
    const resolved = await request(baseUrl).post("/api/share-links/resolve").send({ token: roToken });
    expect(resolved.status).toBe(200);
    expect(resolved.body.isReadOnly).toBe(true);
    expect(resolved.body.roleCode).toBe("VIEWER");
    const guestJwt = resolved.body.accessToken as string;

    const exhausted = await request(baseUrl).post("/api/share-links/resolve").send({ token: roToken });
    expect(exhausted.status).toBe(403);
    expect(exhausted.body.error.code).toBe("SHARE_LINK_EXHAUSTED");

    // Guest can read board & objects & comments, CANNOT mutate, CANNOT access user/workspace/mgmt endpoints
    expect((await request(baseUrl).get(`/api/boards/${boardId}`).set(authHeader(guestJwt))).status).toBe(200);
    expect((await request(baseUrl).get(`/api/boards/${boardId}/objects`).set(authHeader(guestJwt))).status).toBe(200);
    expect((await request(baseUrl).get(`/api/boards/${boardId}/comments`).set(authHeader(guestJwt))).status).toBe(200);
    expect(
      (
        await request(baseUrl)
          .post(`/api/boards/${boardId}/objects`)
          .set(authHeader(guestJwt))
          .send({ type: "sticky", x: 0, y: 0, w: 100, h: 100, text: "Guest edit" })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(baseUrl)
          .post(`/api/boards/${boardId}/comments`)
          .set(authHeader(guestJwt))
          .send({ content: "Guest comment" })
      ).status,
    ).toBe(401);
    expect((await request(baseUrl).get(`/api/workspaces/${workspaceId}`).set(authHeader(guestJwt))).status).toBe(401);
    expect((await request(baseUrl).get("/api/boards").set(authHeader(guestJwt))).status).toBe(401);
    expect((await request(baseUrl).get("/api/notifications").set(authHeader(guestJwt))).status).toBe(401);
    expect((await request(baseUrl).get(`/api/boards/${boardId}/share-links`).set(authHeader(guestJwt))).status).toBe(401);

    // Revoking share link immediately invalidates the already-minted guest JWT!
    expect(
      (
        await request(baseUrl)
          .delete(`/api/boards/${boardId}/share-links/${roLinkId}`)
          .set(authHeader(owner.accessToken))
      ).status,
    ).toBe(204);
    expect(
      (await request(baseUrl).get(`/api/boards/${boardId}/objects`).set(authHeader(guestJwt))).status,
    ).toBe(403);

    // Share link created on RESTRICTED board cannot be resolved
    const { boardId: restrictedBoardId } = await createWorkspaceAndBoard(
      owner.accessToken,
      "Secret Board",
      "RESTRICTED",
    );
    const resLink = await request(baseUrl)
      .post(`/api/boards/${restrictedBoardId}/share-links`)
      .set(authHeader(owner.accessToken))
      .send({ roleCode: "EDITOR" });
    expect(resLink.status).toBe(201);
    const resResolve = await request(baseUrl)
      .post("/api/share-links/resolve")
      .send({ token: resLink.body.token });
    expect(resResolve.status).toBe(403);
    expect(resResolve.body.error.code).toBe("RESTRICTED_BOARD_NO_GRANT");
  });

  it("PART 4: disconnects active WebSockets on revocation/delete/share-link-revoke AND checks live permissions before every mutation", async () => {
    const owner = await registerUser("p4-owner", "Owner");
    const wsEditor = await registerUser("p4-ws-ed", "WsEditor");
    const extGrantUser = await registerUser("p4-ext", "ExtGrant");
    const commenter = await registerUser("p4-commenter", "Commenter");
    const { workspaceId, boardId } = await createWorkspaceAndBoard(owner.accessToken, "Live Authz Board");

    const addEd = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: wsEditor.user.id, roleCodes: ["EDITOR"] });
    const edMembershipId = addEd.body.member.id as string;

    await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: commenter.user.id, roleCodes: ["COMMENTER"] });

    const extGrantRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/grants`)
      .set(authHeader(owner.accessToken))
      .send({ userId: extGrantUser.user.id, roleCodes: ["EDITOR"] });
    const extGrantId = extGrantRes.body.grant.id as string;

    // Anonymous EDITOR share link
    const linkRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/share-links`)
      .set(authHeader(owner.accessToken))
      .send({ roleCode: "EDITOR" });
    const guestResolved = await request(baseUrl)
      .post("/api/share-links/resolve")
      .send({ token: linkRes.body.token });
    const guestJwt = guestResolved.body.accessToken as string;

    // Connect all peers concurrently
    const [tOwner, tEd, tExt, tComm, tGuest] = await Promise.all([
      issueWsTicket(owner.accessToken, boardId),
      issueWsTicket(wsEditor.accessToken, boardId),
      issueWsTicket(extGrantUser.accessToken, boardId),
      issueWsTicket(commenter.accessToken, boardId),
      issueWsTicket(guestJwt, boardId),
    ]);
    expect(tComm.canEdit).toBe(false);
    expect(tGuest.canEdit).toBe(true);

    const [pOwner, pEd, pExt, pComm, pGuest] = await Promise.all([
      connectWs(port, boardId, tOwner.ticket),
      connectWs(port, boardId, tEd.ticket),
      connectWs(port, boardId, tExt.ticket),
      connectWs(port, boardId, tComm.ticket),
      connectWs(port, boardId, tGuest.ticket),
    ]);
    await Promise.all([
      pOwner.waitForSync(),
      pEd.waitForSync(),
      pExt.waitForSync(),
      pComm.waitForSync(),
      pGuest.waitForSync(),
    ]);

    // 1. COMMENTER mutation rejected via WS AND REST
    createObject(pComm.doc, makeSticky("comm-bad", "Illegal"), TRANSACTION_ORIGINS.LOCAL_USER);
    const commErr = await pComm.waitForMeta((m) => m.type === "error");
    expect(commErr).toMatchObject({ type: "error", code: "READ_ONLY" });
    expect(
      (
        await request(baseUrl)
          .post(`/api/boards/${boardId}/objects`)
          .set(authHeader(commenter.accessToken))
          .send({ type: "sticky", x: 0, y: 0, w: 120, h: 120, text: "Illegal REST" })
      ).status,
    ).toBe(403);

    // 2. Revoking share link disconnects active anonymous guest WS (4403)
    const guestClosePromise = pGuest.waitForClose();
    await request(baseUrl)
      .delete(`/api/boards/${boardId}/share-links/${linkRes.body.shareLink.id}`)
      .set(authHeader(owner.accessToken));
    const guestClose = await guestClosePromise;
    expect(guestClose.code).toBe(4403);

    // 3. Downgrading workspace EDITOR -> VIEWER pushes permission_changed & rejects next WS edit
    await request(baseUrl)
      .patch(`/api/workspaces/${workspaceId}/members/${edMembershipId}/roles`)
      .set(authHeader(owner.accessToken))
      .send({ roleCodes: ["VIEWER"] });
    const permMsg = await pEd.waitForMeta(
      (m) => m.type === "permission_changed" && m.canEdit === false,
    );
    expect(permMsg.type).toBe("permission_changed");

    createObject(pEd.doc, makeSticky("ed-downgraded", "Nope"), TRANSACTION_ORIGINS.LOCAL_USER);
    const edErr = await pEd.waitForMeta((m) => m.type === "error");
    expect(edErr).toMatchObject({ type: "error", code: "READ_ONLY" });

    // 4. Removing board grant disconnects external collaborator WS (4403)
    const extClosePromise = pExt.waitForClose();
    await request(baseUrl)
      .delete(`/api/boards/${boardId}/grants/${extGrantId}`)
      .set(authHeader(owner.accessToken));
    expect((await extClosePromise).code).toBe(4403);

    // 5. Switching board to RESTRICTED disconnects non-admin workspace members (4403) while keeping OWNER open
    const edClosePromise = pEd.waitForClose();
    const commClosePromise = pComm.waitForClose();
    await request(baseUrl)
      .patch(`/api/boards/${boardId}/access`)
      .set(authHeader(owner.accessToken))
      .send({ accessMode: "RESTRICTED" });
    expect((await edClosePromise).code).toBe(4403);
    expect((await commClosePromise).code).toBe(4403);
    expect(pOwner.ws.readyState).toBe(WebSocket.OPEN);

    // 6. Direct DB revocation WITHOUT firing revocation notifier still rejects next WS mutation & closes socket!
    const stealthEd = await registerUser("p4-stealth", "Stealth");
    const stealthGrant = await request(baseUrl)
      .post(`/api/boards/${boardId}/grants`)
      .set(authHeader(owner.accessToken))
      .send({ userId: stealthEd.user.id, roleCodes: ["EDITOR"] });
    const tStealth = await issueWsTicket(stealthEd.accessToken, boardId);
    const pStealth = await connectWs(port, boardId, tStealth.ticket);
    await pStealth.waitForSync();

    // Bypass API & notifier completely by deleting the grant directly in PostgreSQL
    await prisma.boardAccessGrant.delete({ where: { id: stealthGrant.body.grant.id } });

    const stealthClosePromise = pStealth.waitForClose();
    createObject(pStealth.doc, makeSticky("stealth-bad", "Should be blocked"), TRANSACTION_ORIGINS.LOCAL_USER);
    const stealthClose = await stealthClosePromise;
    expect(stealthClose.code).toBe(4403);

    // Verify none of the rejected objects exist in PostgreSQL or owner's doc
    await new Promise((r) => setTimeout(r, 80));
    expect(getBoardObjectFromDoc(pOwner.doc, "comm-bad")).toBeUndefined();
    expect(getBoardObjectFromDoc(pOwner.doc, "ed-downgraded")).toBeUndefined();
    expect(getBoardObjectFromDoc(pOwner.doc, "stealth-bad")).toBeUndefined();

    // 7. Deleting the board closes owner's remaining WS (4403)
    const ownerClosePromise = pOwner.waitForClose();
    expect(
      (
        await request(baseUrl)
          .delete(`/api/boards/${boardId}`)
          .set(authHeader(owner.accessToken))
      ).status,
    ).toBe(204);
    expect((await ownerClosePromise).code).toBe(4403);

    await Promise.all([pOwner.close(), pEd.close(), pExt.close(), pComm.close(), pGuest.close(), pStealth.close()]);
  });

  it("PART 5 & 6: enforces relational comments (anchors, replies, own edit/delete, resolve, mention validation), notifications isolation, and restricted activity filtering", async () => {
    const owner = await registerUser("p5-owner", "Owner");
    const editor = await registerUser("p5-editor", "Editor");
    const commenter = await registerUser("p5-commenter", "Commenter");
    const viewer = await registerUser("p5-viewer", "Viewer");
    const outsider = await registerUser("p5-outsider", "Outsider");

    const { workspaceId, boardId } = await createWorkspaceAndBoard(owner.accessToken, "Comments Board");
    const secretBoardRes = await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/boards`)
      .set(authHeader(owner.accessToken))
      .send({ title: "Restricted Secret", accessMode: "RESTRICTED" });
    expect(secretBoardRes.status).toBe(201);
    const secretBoardId = secretBoardRes.body.board.id as string;

    await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: editor.user.id, roleCodes: ["EDITOR"] });
    await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: commenter.user.id, roleCodes: ["COMMENTER"] });
    await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: viewer.user.id, roleCodes: ["VIEWER"] });

    // VIEWER cannot create comments
    expect(
      (
        await request(baseUrl)
          .post(`/api/boards/${boardId}/comments`)
          .set(authHeader(viewer.accessToken))
          .send({ content: "Viewer cannot comment" })
      ).status,
    ).toBe(403);

    // Mentioning an unauthorized outsider is rejected
    const badMention = await request(baseUrl)
      .post(`/api/boards/${boardId}/comments`)
      .set(authHeader(commenter.accessToken))
      .send({ content: "Hey @outsider", mentionedUserIds: [outsider.user.id] });
    expect(badMention.status).toBe(400);
    expect(badMention.body.error.code).toBe("INVALID_MENTION_TARGET");

    // COMMENTER creates a comment anchored to object + position mentioning editor
    const createRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/comments`)
      .set(authHeader(commenter.accessToken))
      .send({
        content: "Check alignment here",
        objectId: "sticky-42",
        position: { x: 120, y: 240 },
        mentionedUserIds: [editor.user.id],
      });
    expect(createRes.status).toBe(201);
    const commentId = createRes.body.comment.id as string;
    expect(createRes.body.comment.objectId).toBe("sticky-42");
    expect(createRes.body.comment.position).toEqual({ x: 120, y: 240 });
    expect(createRes.body.comment.mentions).toEqual([
      { userId: editor.user.id, displayName: "Editor" },
    ]);

    // Editor replies -> triggers COMMENT_REPLY notification to commenter
    const replyRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/comments`)
      .set(authHeader(editor.accessToken))
      .send({
        content: "Good catch, fixing now",
        parentId: commentId,
      });
    expect(replyRes.status).toBe(201);

    // Neither OWNER nor EDITOR can edit or delete COMMENTER's comment
    expect(
      (
        await request(baseUrl)
          .patch(`/api/boards/${boardId}/comments/${commentId}`)
          .set(authHeader(owner.accessToken))
          .send({ content: "Owner tamper" })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(baseUrl)
          .delete(`/api/boards/${boardId}/comments/${commentId}`)
          .set(authHeader(editor.accessToken))
      ).status,
    ).toBe(403);

    // Commenter CAN edit own comment
    const editOwn = await request(baseUrl)
      .patch(`/api/boards/${boardId}/comments/${commentId}`)
      .set(authHeader(commenter.accessToken))
      .send({ content: "Check alignment & color here" });
    expect(editOwn.status).toBe(200);
    expect(editOwn.body.comment.editedAt).not.toBeNull();

    // COMMENTER cannot resolve (lacks comment.resolve); EDITOR can resolve & reopen
    expect(
      (
        await request(baseUrl)
          .post(`/api/boards/${boardId}/comments/${commentId}/resolve`)
          .set(authHeader(commenter.accessToken))
      ).status,
    ).toBe(403);
    const resolved = await request(baseUrl)
      .post(`/api/boards/${boardId}/comments/${commentId}/resolve`)
      .set(authHeader(editor.accessToken));
    expect(resolved.status).toBe(200);
    expect(resolved.body.comment.resolvedAt).not.toBeNull();

    const reopened = await request(baseUrl)
      .post(`/api/boards/${boardId}/comments/${commentId}/reopen`)
      .set(authHeader(editor.accessToken));
    expect(reopened.status).toBe(200);
    expect(reopened.body.comment.resolvedAt).toBeNull();

    // Commenter can delete own comment
    expect(
      (
        await request(baseUrl)
          .delete(`/api/boards/${boardId}/comments/${commentId}`)
          .set(authHeader(commenter.accessToken))
      ).status,
    ).toBe(204);

    // Verify notifications: editor got COMMENT_MENTION, commenter got COMMENT_REPLY
    const editorNotifs = await request(baseUrl)
      .get("/api/notifications")
      .set(authHeader(editor.accessToken));
    expect(editorNotifs.status).toBe(200);
    const mentionNotif = (editorNotifs.body.notifications as Array<{ id: string; type: string }>)
      .find((n) => n.type === "COMMENT_MENTION");
    expect(mentionNotif).toBeDefined();

    // User isolation: commenter cannot mark editor's notification as read
    expect(
      (
        await request(baseUrl)
          .post(`/api/notifications/${mentionNotif!.id}/read`)
          .set(authHeader(commenter.accessToken))
      ).status,
    ).toBe(404);

    // Editor can mark own notification read
    expect(
      (
        await request(baseUrl)
          .post(`/api/notifications/${mentionNotif!.id}/read`)
          .set(authHeader(editor.accessToken))
      ).status,
    ).toBe(200);

    const commenterNotifs = await request(baseUrl)
      .get("/api/notifications")
      .set(authHeader(commenter.accessToken));
    expect(
      (commenterNotifs.body.notifications as Array<{ type: string }>).some(
        (n) => n.type === "COMMENT_REPLY",
      ),
    ).toBe(true);

    // Restricted board activity is hidden from non-admin workspace members
    await request(baseUrl)
      .post(`/api/boards/${secretBoardId}/comments`)
      .set(authHeader(owner.accessToken))
      .send({ content: "Top secret executive note" });

    const ownerActivity = await request(baseUrl)
      .get(`/api/workspaces/${workspaceId}/activity?limit=100`)
      .set(authHeader(owner.accessToken));
    expect(
      (ownerActivity.body.events as Array<{ boardId: string | null }>).some(
        (e) => e.boardId === secretBoardId,
      ),
    ).toBe(true);

    const viewerActivity = await request(baseUrl)
      .get(`/api/workspaces/${workspaceId}/activity?limit=100`)
      .set(authHeader(viewer.accessToken));
    expect(
      (viewerActivity.body.events as Array<{ boardId: string | null }>).some(
        (e) => e.boardId === secretBoardId,
      ),
    ).toBe(false);

    // DB CHECK constraints: comments_position_pair_check & ws_tickets_principal_check
    await expect(
      prisma.$executeRaw`
        INSERT INTO "comments" ("id", "boardId", "content", "positionX", "positionY", "createdAt", "updatedAt")
        VALUES (${`bad-pos-${TEST_RUN_ID}`}, ${boardId}, 'bad', 10, NULL, NOW(), NOW())
      `,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`
        INSERT INTO "ws_tickets" ("id", "tokenHash", "userId", "sessionId", "shareLinkId", "boardId", "expiresAt", "createdAt")
        VALUES (${`bad-ticket-${TEST_RUN_ID}`}, ${`hash-${TEST_RUN_ID}`}, ${owner.user.id}, NULL, NULL, ${boardId}, NOW() + interval '1 minute', NOW())
      `,
    ).rejects.toThrow();
  });

  it("PART 5 (realtime): broadcasts comments_changed to board peers and notification_created strictly to targeted authenticated users", async () => {
    const owner = await registerUser("p5rt-owner", "Owner");
    const mentioned = await registerUser("p5rt-mentioned", "Mentioned");
    const bystander = await registerUser("p5rt-bystander", "Bystander");
    const { workspaceId, boardId } = await createWorkspaceAndBoard(
      owner.accessToken,
      "Realtime Comments Board",
    );

    await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: mentioned.user.id, roleCodes: ["EDITOR"] })
      .expect(201);
    await request(baseUrl)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: bystander.user.id, roleCodes: ["VIEWER"] })
      .expect(201);

    const shareLinkRes = await request(baseUrl)
      .post(`/api/boards/${boardId}/share-links`)
      .set(authHeader(owner.accessToken))
      .send({ readOnly: true })
      .expect(201);
    const resolvedShare = await request(baseUrl)
      .post("/api/share-links/resolve")
      .send({ token: shareLinkRes.body.token })
      .expect(200);

    const mentionedTicket = await issueWsTicket(mentioned.accessToken, boardId);
    const bystanderTicket = await issueWsTicket(bystander.accessToken, boardId);
    const guestTicket = await issueWsTicket(resolvedShare.body.accessToken, boardId);

    const mentionedClient = await connectWs(port, boardId, mentionedTicket.ticket);
    const bystanderClient = await connectWs(port, boardId, bystanderTicket.ticket);
    const guestClient = await connectWs(port, boardId, guestTicket.ticket);

    try {
      await Promise.all([
        mentionedClient.waitForSync(),
        bystanderClient.waitForSync(),
        guestClient.waitForSync(),
      ]);

      // Create comment mentioning only `mentioned` user
      const createRes = await request(baseUrl)
        .post(`/api/boards/${boardId}/comments`)
        .set(authHeader(owner.accessToken))
        .send({ content: "@Mentioned check this", mentionedUserIds: [mentioned.user.id] })
        .expect(201);
      const commentId = createRes.body.comment.id as string;

      await mentionedClient.waitForMeta(
        (m) => m.type === "comments_changed" && m.action === "created" && m.commentId === commentId,
      );
      await bystanderClient.waitForMeta(
        (m) => m.type === "comments_changed" && m.action === "created" && m.commentId === commentId,
      );
      await mentionedClient.waitForMeta((m) => m.type === "notification_created");

      // Neither bystander nor share-link guest should receive notification_created
      expect(bystanderClient.metaMessages.some((m) => m.type === "notification_created")).toBe(
        false,
      );
      expect(guestClient.metaMessages.some((m) => m.type === "notification_created")).toBe(false);

      // Update, resolve, reopen, delete all emit comments_changed
      await request(baseUrl)
        .patch(`/api/boards/${boardId}/comments/${commentId}`)
        .set(authHeader(owner.accessToken))
        .send({ content: "@Mentioned updated text" })
        .expect(200);
      await bystanderClient.waitForMeta(
        (m) => m.type === "comments_changed" && m.action === "updated" && m.commentId === commentId,
      );

      await request(baseUrl)
        .post(`/api/boards/${boardId}/comments/${commentId}/resolve`)
        .set(authHeader(owner.accessToken))
        .expect(200);
      await bystanderClient.waitForMeta(
        (m) => m.type === "comments_changed" && m.action === "resolved" && m.commentId === commentId,
      );

      await request(baseUrl)
        .post(`/api/boards/${boardId}/comments/${commentId}/reopen`)
        .set(authHeader(owner.accessToken))
        .expect(200);
      await bystanderClient.waitForMeta(
        (m) => m.type === "comments_changed" && m.action === "reopened" && m.commentId === commentId,
      );

      await request(baseUrl)
        .delete(`/api/boards/${boardId}/comments/${commentId}`)
        .set(authHeader(owner.accessToken))
        .expect(204);
      await bystanderClient.waitForMeta(
        (m) => m.type === "comments_changed" && m.action === "deleted" && m.commentId === commentId,
      );
    } finally {
      await Promise.all([
        mentionedClient.close(),
        bystanderClient.close(),
        guestClient.close(),
      ]);
    }
  });
});
