import { createPrismaClient, type PrismaClient } from "@mirro/database";
import type { AccessRevocationEvent } from "@mirro/shared";
import dotenv from "dotenv";
import { resolve } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadApiConfig } from "./config/env.js";
import type { AccessRevocationNotifier } from "./lib/revocation.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

class RecordingRevocationNotifier implements AccessRevocationNotifier {
  public readonly events: AccessRevocationEvent[] = [];

  async notify(event: AccessRevocationEvent): Promise<void> {
    this.events.push(event);
  }

  clear(): void {
    this.events.length = 0;
  }
}

const TEST_RUN_ID = `p7-${Date.now()}`;
const TEST_PASSWORD = "MirroTestPassword!2026";

function testEmail(label: string): string {
  return `${TEST_RUN_ID}-${label}@mirro.test`.toLowerCase();
}

describe("Mirro Phase 7 API integration (Auth + Workspaces + RBAC)", () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let revocationNotifier: RecordingRevocationNotifier;
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  beforeAll(async () => {
    const config = loadApiConfig({
      ...process.env,
      NODE_ENV: "test",
      AUTH_TOKEN_SECRET: "integration-test-secret-with-at-least-32-chars",
      AUTH_RATE_LIMIT_MAX: "500",
      REFRESH_RATE_LIMIT_MAX: "500",
    });

    prisma = createPrismaClient(config.databaseUrl);
    revocationNotifier = new RecordingRevocationNotifier();
    app = createApp({ prisma, config, revocationNotifier });

    // Confirm system RBAC seed is present before running integration tests.
    const roleCount = await prisma.role.count();
    const permCount = await prisma.permission.count();
    expect(roleCount).toBe(8);
    expect(permCount).toBe(26);
  });

  afterAll(async () => {
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  async function registerUser(label: string, displayName = label) {
    const email = testEmail(label);
    const res = await request(app).post("/api/auth/register").send({
      email,
      password: TEST_PASSWORD,
      displayName,
    });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email);
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.user.tokenHash).toBeUndefined();
    createdUserIds.push(res.body.user.id);
    return {
      user: res.body.user as { id: string; email: string; displayName: string },
      accessToken: res.body.accessToken as string,
      refreshToken: res.body.refreshToken as string,
    };
  }

  function authHeader(token: string) {
    return { Authorization: `Bearer ${token}` };
  }

  it("1. handles registration, duplicate rejection, login, and profile endpoints without leaking secrets", async () => {
    const email = testEmail("alice");
    const reg = await request(app)
      .post("/api/auth/register")
      .send({
        email: `  ${email.toUpperCase()}  `,
        password: TEST_PASSWORD,
        displayName: "Alice",
      });

    expect(reg.status).toBe(201);
    expect(reg.body.user.email).toBe(email);
    expect(reg.body.accessToken).toBeTruthy();
    expect(reg.body.refreshToken).toBeTruthy();
    expect(reg.headers["set-cookie"]).toBeDefined();
    expect(JSON.stringify(reg.body)).not.toContain("passwordHash");
    expect(JSON.stringify(reg.body)).not.toContain("tokenHash");
    createdUserIds.push(reg.body.user.id);

    // Duplicate email rejected
    const dup = await request(app).post("/api/auth/register").send({
      email,
      password: TEST_PASSWORD,
      displayName: "Alice Dup",
    });
    expect(dup.status).toBe(409);

    // Invalid password rejected with generic error
    const badLogin = await request(app).post("/api/auth/login").send({
      email,
      password: "wrong-password-123",
    });
    expect(badLogin.status).toBe(401);
    expect(badLogin.body.error.code).toBe("INVALID_CREDENTIALS");

    // Unknown user returns same generic error
    const missingUser = await request(app).post("/api/auth/login").send({
      email: testEmail("does-not-exist"),
      password: TEST_PASSWORD,
    });
    expect(missingUser.status).toBe(401);
    expect(missingUser.body.error.code).toBe("INVALID_CREDENTIALS");

    // Valid login succeeds
    const login = await request(app).post("/api/auth/login").send({
      email,
      password: TEST_PASSWORD,
    });
    expect(login.status).toBe(200);

    // Profile read & update
    const me = await request(app).get("/api/auth/me").set(authHeader(login.body.accessToken));
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.user.passwordHash).toBeUndefined();

    const updated = await request(app)
      .patch("/api/auth/me")
      .set(authHeader(login.body.accessToken))
      .send({ displayName: "Alice Cooper" });
    expect(updated.status).toBe(200);
    expect(updated.body.user.displayName).toBe("Alice Cooper");

    // System roles/permissions catalog is read-only
    const rolesRes = await request(app).get("/api/roles").set(authHeader(login.body.accessToken));
    expect(rolesRes.status).toBe(200);
    expect(rolesRes.body.roles).toHaveLength(8);

    const mutateRole = await request(app)
      .post("/api/roles")
      .set(authHeader(login.body.accessToken))
      .send({ scope: "WORKSPACE", code: "CUSTOM" });
    expect(mutateRole.status).toBe(404);
  });

  it("2. enforces session invalidation, refresh rotation, reuse detection, and logout-all", async () => {
    const bob = await registerUser("bob", "Bob");

    // Refresh rotates token pair
    const refreshed = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken: bob.refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refreshToken).not.toBe(bob.refreshToken);

    // Old access token is immediately rejected because its session was rotated/revoked
    const oldAccessCheck = await request(app).get("/api/auth/me").set(authHeader(bob.accessToken));
    expect(oldAccessCheck.status).toBe(401);

    // New access token works
    const newAccessCheck = await request(app)
      .get("/api/auth/me")
      .set(authHeader(refreshed.body.accessToken));
    expect(newAccessCheck.status).toBe(200);

    // Reusing the already-rotated refresh token triggers session family revocation
    const reuseAttempt = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken: bob.refreshToken });
    expect(reuseAttempt.status).toBe(401);
    expect(reuseAttempt.body.error.code).toBe("REFRESH_TOKEN_REUSED");

    // Even the rotated successor access token is now invalidated
    const revokedAfterReuse = await request(app)
      .get("/api/auth/me")
      .set(authHeader(refreshed.body.accessToken));
    expect(revokedAfterReuse.status).toBe(401);

    // Two fresh sessions -> logout-all invalidates both
    const s1 = await request(app)
      .post("/api/auth/login")
      .send({ email: bob.user.email, password: TEST_PASSWORD });
    const s2 = await request(app)
      .post("/api/auth/login")
      .send({ email: bob.user.email, password: TEST_PASSWORD });
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200);

    const listSessions = await request(app)
      .get("/api/auth/sessions")
      .set(authHeader(s1.body.accessToken));
    expect(listSessions.status).toBe(200);
    expect(listSessions.body.sessions.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(listSessions.body)).not.toContain("tokenHash");

    const logoutAll = await request(app)
      .post("/api/auth/logout-all")
      .set(authHeader(s1.body.accessToken));
    expect(logoutAll.status).toBe(200);
    expect(logoutAll.body.revokedCount).toBeGreaterThanOrEqual(2);

    expect(
      (await request(app).get("/api/auth/me").set(authHeader(s1.body.accessToken))).status,
    ).toBe(401);
    expect(
      (await request(app).get("/api/auth/me").set(authHeader(s2.body.accessToken))).status,
    ).toBe(401);

    // Single logout invalidates immediately
    const s3 = await request(app)
      .post("/api/auth/login")
      .send({ email: bob.user.email, password: TEST_PASSWORD });
    const logout = await request(app)
      .post("/api/auth/logout")
      .set(authHeader(s3.body.accessToken));
    expect(logout.status).toBe(204);
    expect(
      (await request(app).get("/api/auth/me").set(authHeader(s3.body.accessToken))).status,
    ).toBe(401);
  });

  it("3-13. validates workspaces, memberships, multi-role union, INHERIT/RESTRICTED boards, external grants, owner/admin rules, revocation, and privilege escalation", async () => {
    const owner = await registerUser("owner", "Owner");
    const admin = await registerUser("admin", "Admin");
    const editor = await registerUser("editor", "Editor");
    const viewer = await registerUser("viewer", "Viewer");
    const multi = await registerUser("multi", "MultiRole");
    const external = await registerUser("external", "External");
    const outsider = await registerUser("outsider", "Outsider");

    // 3. Workspace creation -> creator becomes OWNER
    const wsRes = await request(app)
      .post("/api/workspaces")
      .set(authHeader(owner.accessToken))
      .send({ name: "Core Product" });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);
    expect(wsRes.body.workspace.myRoles).toEqual(["OWNER"]);

    // Non-member cannot access workspace
    expect(
      (await request(app).get(`/api/workspaces/${workspaceId}`).set(authHeader(outsider.accessToken)))
        .status,
    ).toBe(403);

    // 4 & 5. Workspace membership creation and role assignment
    const addAdmin = await request(app)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ email: admin.user.email, roleCodes: ["ADMIN"] });
    expect(addAdmin.status).toBe(201);
    const adminMembershipId = addAdmin.body.member.id as string;

    const addEditor = await request(app)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(admin.accessToken))
      .send({ userId: editor.user.id, roleCodes: ["EDITOR"] });
    expect(addEditor.status).toBe(201);
    const editorMembershipId = addEditor.body.member.id as string;

    const addViewer = await request(app)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(admin.accessToken))
      .send({ userId: viewer.user.id, roleCodes: ["VIEWER"] });
    expect(addViewer.status).toBe(201);
    const viewerMembershipId = addViewer.body.member.id as string;

    // Duplicate membership rejected
    const dupMember = await request(app)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: editor.user.id, roleCodes: ["EDITOR"] });
    expect(dupMember.status).toBe(409);

    // Reject invalid / wrong-scope role code
    const badRole = await request(app)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: outsider.user.id, roleCodes: ["SUPER_ADMIN"] });
    expect(badRole.status).toBe(400);

    // 6 & 7. Multiple roles on one membership + permission union
    const addMulti = await request(app)
      .post(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken))
      .send({ userId: multi.user.id, roleCodes: ["COMMENTER", "EDITOR"] });
    expect(addMulti.status).toBe(201);
    expect(addMulti.body.member.roleCodes).toEqual(["COMMENTER", "EDITOR"]);

    // Create INHERIT and RESTRICTED boards
    const inheritBoardRes = await request(app)
      .post(`/api/workspaces/${workspaceId}/boards`)
      .set(authHeader(owner.accessToken))
      .send({ title: "Team Brainstorm", accessMode: "INHERIT" });
    expect(inheritBoardRes.status).toBe(201);
    const inheritBoardId = inheritBoardRes.body.board.id as string;

    const restrictedBoardRes = await request(app)
      .post(`/api/workspaces/${workspaceId}/boards`)
      .set(authHeader(admin.accessToken))
      .send({ title: "Exec Strategy", accessMode: "RESTRICTED" });
    expect(restrictedBoardRes.status).toBe(201);
    const restrictedBoardId = restrictedBoardRes.body.board.id as string;

    // Verify permission union for multi-role member on INHERIT board
    const multiAccess = await request(app)
      .get(`/api/boards/${inheritBoardId}/access`)
      .set(authHeader(multi.accessToken));
    expect(multiAccess.status).toBe(200);
    expect(multiAccess.body.access.effectivePermissions).toContain("comment.create");
    expect(multiAccess.body.access.effectivePermissions).toContain("object.create");
    expect(multiAccess.body.access.effectivePermissions).toContain("ai.apply");
    expect(multiAccess.body.access.effectivePermissions).toContain("comment.resolve");
    expect(multiAccess.body.access.effectivePermissions).not.toContain("board.delete");

    // 8. Inherited board access
    expect(
      (await request(app).get(`/api/boards/${inheritBoardId}`).set(authHeader(viewer.accessToken)))
        .status,
    ).toBe(200);
    // Viewer cannot modify board title
    expect(
      (
        await request(app)
          .patch(`/api/boards/${inheritBoardId}`)
          .set(authHeader(viewer.accessToken))
          .send({ title: "Hacked" })
      ).status,
    ).toBe(403);
    // Editor can modify board title, cannot change accessMode (board.share)
    expect(
      (
        await request(app)
          .patch(`/api/boards/${inheritBoardId}`)
          .set(authHeader(editor.accessToken))
          .send({ title: "Team Brainstorm v2" })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .patch(`/api/boards/${inheritBoardId}`)
          .set(authHeader(editor.accessToken))
          .send({ accessMode: "RESTRICTED" })
      ).status,
    ).toBe(403);
    // Outsider denied on INHERIT board
    expect(
      (
        await request(app)
          .get(`/api/boards/${inheritBoardId}`)
          .set(authHeader(outsider.accessToken))
      ).status,
    ).toBe(403);

    // 9. Restricted board access
    expect(
      (
        await request(app)
          .get(`/api/boards/${restrictedBoardId}`)
          .set(authHeader(editor.accessToken))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/boards/${restrictedBoardId}`)
          .set(authHeader(viewer.accessToken))
      ).status,
    ).toBe(403);

    // 11. Workspace OWNER and ADMIN retain access on RESTRICTED boards
    expect(
      (
        await request(app)
          .get(`/api/boards/${restrictedBoardId}`)
          .set(authHeader(owner.accessToken))
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .get(`/api/boards/${restrictedBoardId}`)
          .set(authHeader(admin.accessToken))
      ).status,
    ).toBe(200);

    // Only OWNER can delete workspace; ADMIN cannot
    expect(
      (
        await request(app)
          .delete(`/api/workspaces/${workspaceId}`)
          .set(authHeader(admin.accessToken))
      ).status,
    ).toBe(403);

    // 10. External board grants (no workspace membership required)
    const extGrantRes = await request(app)
      .post(`/api/boards/${restrictedBoardId}/grants`)
      .set(authHeader(admin.accessToken))
      .send({ email: external.user.email, roleCodes: ["VIEWER", "COMMENTER"] });
    expect(extGrantRes.status).toBe(201);
    expect(extGrantRes.body.grant.isWorkspaceMember).toBe(false);
    expect(extGrantRes.body.grant.roleCodes).toEqual(["COMMENTER", "VIEWER"]);
    const extGrantId = extGrantRes.body.grant.id as string;

    // External user CANNOT access workspace or other boards, CAN access granted board with unioned perms
    expect(
      (
        await request(app)
          .get(`/api/workspaces/${workspaceId}`)
          .set(authHeader(external.accessToken))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/boards/${inheritBoardId}`)
          .set(authHeader(external.accessToken))
      ).status,
    ).toBe(403);

    const extAccess = await request(app)
      .get(`/api/boards/${restrictedBoardId}/access`)
      .set(authHeader(external.accessToken));
    expect(extAccess.status).toBe(200);
    expect(extAccess.body.access.effectivePermissions).toContain("board.read");
    expect(extAccess.body.access.effectivePermissions).toContain("comment.create");
    expect(extAccess.body.access.effectivePermissions).not.toContain("object.create");

    // External user sees ONLY the granted board in workspace boards listing
    const extBoardsList = await request(app)
      .get(`/api/workspaces/${workspaceId}/boards`)
      .set(authHeader(external.accessToken));
    expect(extBoardsList.status).toBe(200);
    expect(extBoardsList.body.boards.map((b: { id: string }) => b.id)).toEqual([restrictedBoardId]);

    // OWNER cannot be passed to board grants (strict BOARD scope)
    const badBoardRole = await request(app)
      .post(`/api/boards/${restrictedBoardId}/grants`)
      .set(authHeader(owner.accessToken))
      .send({ userId: outsider.user.id, roleCodes: ["OWNER"] });
    expect(badBoardRole.status).toBe(400);

    // 12. Role & grant revocation take effect immediately + notify revocation hook
    revocationNotifier.clear();

    // Downgrade editor -> viewer
    const downgrade = await request(app)
      .patch(`/api/workspaces/${workspaceId}/members/${editorMembershipId}/roles`)
      .set(authHeader(admin.accessToken))
      .send({ roleCodes: ["VIEWER"] });
    expect(downgrade.status).toBe(200);
    expect(
      (
        await request(app)
          .patch(`/api/boards/${inheritBoardId}`)
          .set(authHeader(editor.accessToken))
          .send({ title: "Should fail now" })
      ).status,
    ).toBe(403);

    // Remove external board grant
    const revokeGrant = await request(app)
      .delete(`/api/boards/${restrictedBoardId}/grants/${extGrantId}`)
      .set(authHeader(owner.accessToken));
    expect(revokeGrant.status).toBe(204);
    expect(
      (
        await request(app)
          .get(`/api/boards/${restrictedBoardId}`)
          .set(authHeader(external.accessToken))
      ).status,
    ).toBe(403);

    // Remove viewer workspace membership -> inherited board access revoked immediately
    const removeViewer = await request(app)
      .delete(`/api/workspaces/${workspaceId}/members/${viewerMembershipId}`)
      .set(authHeader(admin.accessToken));
    expect(removeViewer.status).toBe(204);
    expect(
      (await request(app).get(`/api/boards/${inheritBoardId}`).set(authHeader(viewer.accessToken)))
        .status,
    ).toBe(403);

    expect(revocationNotifier.events.some((e) => e.type === "board_grant_removed")).toBe(true);
    expect(revocationNotifier.events.some((e) => e.type === "workspace_membership_removed")).toBe(
      true,
    );
    expect(revocationNotifier.events.some((e) => e.type === "role_assignment_changed")).toBe(true);

    // 13. Privilege escalation prevention
    const membersRes = await request(app)
      .get(`/api/workspaces/${workspaceId}/members`)
      .set(authHeader(owner.accessToken));
    const ownerMembership = (
      membersRes.body.members as Array<{ id: string; user: { id: string } }>
    ).find((m) => m.user.id === owner.user.id);
    expect(ownerMembership).toBeDefined();

    // ADMIN cannot assign OWNER
    expect(
      (
        await request(app)
          .patch(`/api/workspaces/${workspaceId}/members/${editorMembershipId}/roles`)
          .set(authHeader(admin.accessToken))
          .send({ roleCodes: ["OWNER"] })
      ).status,
    ).toBe(403);

    // Even OWNER cannot assign OWNER via normal role assignment endpoint
    expect(
      (
        await request(app)
          .patch(`/api/workspaces/${workspaceId}/members/${adminMembershipId}/roles`)
          .set(authHeader(owner.accessToken))
          .send({ roleCodes: ["OWNER"] })
      ).status,
    ).toBe(403);

    // ADMIN cannot modify or remove OWNER
    expect(
      (
        await request(app)
          .patch(`/api/workspaces/${workspaceId}/members/${ownerMembership!.id}/roles`)
          .set(authHeader(admin.accessToken))
          .send({ roleCodes: ["VIEWER"] })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(`/api/workspaces/${workspaceId}/members/${ownerMembership!.id}`)
          .set(authHeader(admin.accessToken))
      ).status,
    ).toBe(403);

    // ADMIN cannot promote another user to ADMIN
    expect(
      (
        await request(app)
          .patch(`/api/workspaces/${workspaceId}/members/${editorMembershipId}/roles`)
          .set(authHeader(admin.accessToken))
          .send({ roleCodes: ["ADMIN"] })
      ).status,
    ).toBe(403);

    // EDITOR cannot manage members or transfer ownership
    expect(
      (
        await request(app)
          .post(`/api/workspaces/${workspaceId}/members`)
          .set(authHeader(editor.accessToken))
          .send({ userId: outsider.user.id, roleCodes: ["VIEWER"] })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/workspaces/${workspaceId}/transfer-ownership`)
          .set(authHeader(admin.accessToken))
          .send({ targetUserId: editor.user.id })
      ).status,
    ).toBe(403);

    // Controlled ownership transfer succeeds for OWNER and demotes previous owner to ADMIN
    const transfer = await request(app)
      .post(`/api/workspaces/${workspaceId}/transfer-ownership`)
      .set(authHeader(owner.accessToken))
      .send({ targetUserId: admin.user.id });
    expect(transfer.status).toBe(200);

    // Previous owner (now ADMIN) can no longer delete the workspace; new owner can
    expect(
      (
        await request(app)
          .delete(`/api/workspaces/${workspaceId}`)
          .set(authHeader(owner.accessToken))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(`/api/workspaces/${workspaceId}`)
          .set(authHeader(admin.accessToken))
      ).status,
    ).toBe(204);
  });

  it("enforces DB-level role scope CHECK constraints on join tables", async () => {
    const owner = await registerUser("dbcheck", "DBCheck");
    const ws = await request(app)
      .post("/api/workspaces")
      .set(authHeader(owner.accessToken))
      .send({ name: "Constraint Check WS" });
    const workspaceId = ws.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const membership = await prisma.workspaceMembership.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId, userId: owner.user.id } },
    });
    const boardViewerRole = await prisma.role.findUniqueOrThrow({
      where: { scope_code: { scope: "BOARD", code: "VIEWER" } },
    });

    // Attempting to insert a BOARD-scoped role into workspace_membership_roles must fail at DB layer
    await expect(
      prisma.$executeRaw`
        INSERT INTO workspace_membership_roles ("id", "workspaceMembershipId", "roleId", "roleScope", "createdAt")
        VALUES (${`bad-${TEST_RUN_ID}`}, ${membership.id}, ${boardViewerRole.id}, 'BOARD'::"RoleScope", NOW())
      `,
    ).rejects.toThrow();
  });

  it("enforces rate limiting on authentication endpoints", async () => {
    const rlConfig = loadApiConfig({
      ...process.env,
      NODE_ENV: "test",
      AUTH_TOKEN_SECRET: "rate-limit-test-secret-with-at-least-32-chars",
      AUTH_RATE_LIMIT_MAX: "2",
      AUTH_RATE_LIMIT_WINDOW_MS: "60000",
    });
    const rlApp = createApp({ prisma, config: rlConfig });

    const r1 = await request(rlApp).post("/api/auth/login").send({
      email: testEmail("rl-nobody"),
      password: "wrong",
    });
    const r2 = await request(rlApp).post("/api/auth/login").send({
      email: testEmail("rl-nobody"),
      password: "wrong",
    });
    const r3 = await request(rlApp).post("/api/auth/login").send({
      email: testEmail("rl-nobody"),
      password: "wrong",
    });

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe("RATE_LIMITED");
  });
});
