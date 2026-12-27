import {
  AiExecutionError,
  executeAiJob,
  type AiCompletionProvider,
  type AiJobProcessorPorts,
  type AiJobQueuePayload,
} from "@mirro/ai";
import { createPrismaClient, type Prisma, type PrismaClient } from "@mirro/database";
import { createYjsBoardStore, hydrateBoardDoc, listBoardObjectsFromDoc } from "@mirro/crdt";
import dotenv from "dotenv";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { resolve } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as syncProtocol from "y-protocols/sync";
import { loadApiConfig } from "./config/env.js";
import { createMirroServer, type MirroServer } from "./server.js";
import type { AiJobQueue } from "./services/ai-queue.js";
import { AuthorizationService } from "./services/authorization.service.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const TEST_RUN_ID = `ai-it-${Date.now()}`;
const TEST_PASSWORD = "MirroAiTestPassword!2026";
const MSG_SYNC = 0;

function testEmail(label: string): string {
  return `${TEST_RUN_ID}-${label}@mirro.test`.toLowerCase();
}

class RecordingAiQueue implements AiJobQueue {
  public readonly enqueued: AiJobQueuePayload[] = [];
  public readonly cancelled: string[] = [];

  async enqueue(payload: AiJobQueuePayload) {
    this.enqueued.push(payload);
    return { bullmqJobId: `bull-${payload.aiJobId}` };
  }

  async cancel(aiJobId: string) {
    this.cancelled.push(aiJobId);
  }

  async close() {
    // No-op
  }
}

function createTestWorkerPorts(
  prisma: PrismaClient,
  authz: AuthorizationService,
  persistence: MirroServer["persistence"],
): AiJobProcessorPorts {
  return {
    async claimJob(jobId) {
      const updated = await prisma.aiJob.updateMany({
        where: { id: jobId, status: "QUEUED" },
        data: { status: "PROCESSING", attempts: { increment: 1 }, startedAt: new Date() },
      });
      if (updated.count === 0) return null;
      return prisma.aiJob.findUnique({
        where: { id: jobId },
        select: {
          id: true,
          boardId: true,
          requestedById: true,
          type: true,
          prompt: true,
          selectedObjectIds: true,
          baseBoardVersion: true,
          attempts: true,
          maxAttempts: true,
        },
      });
    },
    async checkRequesterAccess(boardId, requestedById) {
      try {
        const ctx = await authz.loadBoardAccessContext(requestedById, boardId);
        const decision = authz.evaluateBoardFromContext(requestedById, ctx, "ai.generate");
        return { allowed: decision.allowed && ctx.board.archivedAt === null };
      } catch {
        return { allowed: false, reason: "Access revoked" };
      }
    },
    async loadBoardState(boardId) {
      const board = await prisma.board.findUnique({ where: { id: boardId }, select: { title: true } });
      const state = await persistence.loadState(boardId);
      return {
        boardTitle: board?.title ?? "Untitled board",
        snapshot: state.snapshot,
        updates: state.updates,
      };
    },
    async reportProgress(jobId, message) {
      await prisma.aiJob.updateMany({
        where: { id: jobId, status: "PROCESSING" },
        data: { progressMessage: message },
      });
    },
    async isCancelled(jobId) {
      const row = await prisma.aiJob.findUnique({ where: { id: jobId }, select: { status: true } });
      return !row || row.status === "CANCELLED";
    },
    async saveCompletedResult(jobId, payload) {
      const updated = await prisma.aiJob.updateMany({
        where: { id: jobId, status: "PROCESSING" },
        data: {
          status: "COMPLETED",
          decision: "PENDING_REVIEW",
          result: payload.result as unknown as Prisma.InputJsonValue,
          proposedOperations: payload.proposedOperations as unknown as Prisma.InputJsonValue,
          model: payload.usage.model,
          promptTokens: payload.usage.promptTokens,
          completionTokens: payload.usage.completionTokens,
          totalTokens: payload.usage.totalTokens,
          progressMessage: "Ready for review",
          completedAt: new Date(),
        },
      });
      return updated.count === 1;
    },
    async markRetryPending(jobId, errorCode, errorMessage) {
      await prisma.aiJob.updateMany({
        where: { id: jobId, status: "PROCESSING" },
        data: { status: "QUEUED", errorCode, errorMessage },
      });
    },
    async markFailed(jobId, errorCode, errorMessage) {
      await prisma.aiJob.updateMany({
        where: { id: jobId, status: { in: ["QUEUED", "PROCESSING"] } },
        data: { status: "FAILED", errorCode, errorMessage, completedAt: new Date() },
      });
    },
  };
}

async function waitForCondition(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for condition");
}

describe("Mirro AI jobs API + Worker + CRDT + Realtime integration", () => {
  let prisma: PrismaClient;
  let server: MirroServer;
  let port: number;
  let aiQueue: RecordingAiQueue;
  let ports: AiJobProcessorPorts;
  const createdWorkspaceIds: string[] = [];
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const config = loadApiConfig({
      ...process.env,
      NODE_ENV: "test",
      AUTH_TOKEN_SECRET: "ai-integration-test-secret-with-at-least-32-chars",
      AUTH_RATE_LIMIT_MAX: "500",
      REFRESH_RATE_LIMIT_MAX: "500",
      AI_RATE_LIMIT_MAX_PER_USER: "50",
      AI_RATE_LIMIT_MAX_PER_BOARD: "100",
      AI_MAX_ACTIVE_JOBS_PER_USER_BOARD: "3",
      CORS_ORIGIN: "http://localhost:5173",
      WS_ALLOW_MISSING_ORIGIN: "true",
    });

    prisma = createPrismaClient(config.databaseUrl);
    aiQueue = new RecordingAiQueue();
    server = await createMirroServer({
      prisma,
      config,
      aiQueue,
      enableRedis: false,
      heartbeatIntervalMs: 60_000,
    });
    port = await server.start(0, "127.0.0.1");
    ports = createTestWorkerPorts(prisma, new AuthorizationService(prisma), server.persistence);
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

  async function registerUser(label: string) {
    const res = await request(server.app).post("/api/auth/register").send({
      email: testEmail(label),
      password: TEST_PASSWORD,
      displayName: label,
    });
    expect(res.status).toBe(201);
    createdUserIds.push(res.body.user.id);
    return {
      userId: res.body.user.id as string,
      email: res.body.user.email as string,
      token: res.body.accessToken as string,
    };
  }

  async function createWorkspaceAndBoard(token: string, title = "AI Test Board") {
    const wsRes = await request(server.app)
      .post("/api/workspaces")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: `WS ${TEST_RUN_ID}` });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const boardRes = await request(server.app)
      .post(`/api/workspaces/${workspaceId}/boards`)
      .set("Authorization", `Bearer ${token}`)
      .send({ title, accessMode: "INHERIT" });
    expect(boardRes.status).toBe(201);
    const boardId = boardRes.body.board.id as string;

    const n1 = await request(server.app)
      .post(`/api/boards/${boardId}/objects`)
      .set("Authorization", `Bearer ${token}`)
      .send({ type: "sticky", text: "Fix checkout crash", x: 100, y: 100, w: 200, h: 160 });
    const n2 = await request(server.app)
      .post(`/api/boards/${boardId}/objects`)
      .set("Authorization", `Bearer ${token}`)
      .send({ type: "sticky", text: "Speed up payment API", x: 340, y: 100, w: 200, h: 160 });

    expect(n1.status).toBe(201);
    expect(n2.status).toBe(201);

    return {
      workspaceId,
      boardId,
      noteIds: [n1.body.id as string, n2.body.id as string],
    };
  }

  it("enforces permissions, idempotency, cancellation, revocation, staleness, and live WS sync", async () => {
    const owner = await registerUser("owner");
    const viewer = await registerUser("viewer");
    const editor = await registerUser("editor");
    const { boardId, noteIds } = await createWorkspaceAndBoard(owner.token);

    // Grant viewer and editor board access
    await request(server.app)
      .post(`/api/boards/${boardId}/grants`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ userId: viewer.userId, roleCodes: ["VIEWER"] })
      .expect(201);

    const editorGrantRes = await request(server.app)
      .post(`/api/boards/${boardId}/grants`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ userId: editor.userId, roleCodes: ["EDITOR"] })
      .expect(201);
    const editorGrantId = editorGrantRes.body.grant.id as string;

    // Share link guest cannot access AI endpoints
    const shareRes = await request(server.app)
      .post(`/api/boards/${boardId}/share-links`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ roleCode: "EDITOR" })
      .expect(201);
    const anonToken = (
      await request(server.app)
        .post("/api/share-links/resolve")
        .send({ token: shareRes.body.token })
        .expect(200)
    ).body.shareToken;

    await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${anonToken}`)
      .send({ type: "SUMMARIZE_BOARD" })
      .expect(401);

    // Viewer denied ai.generate
    await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${viewer.token}`)
      .send({ type: "SUMMARIZE_BOARD" })
      .expect(403);

    // Idempotent job creation
    const createRes1 = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${owner.token}`)
      .set("Idempotency-Key", "idem-cluster-1")
      .send({ type: "CLUSTER_NOTES", selectedObjectIds: noteIds })
      .expect(202);
    const createRes2 = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${owner.token}`)
      .set("Idempotency-Key", "idem-cluster-1")
      .send({ type: "CLUSTER_NOTES", selectedObjectIds: noteIds })
      .expect(200);
    expect(createRes2.body.replayed).toBe(true);
    expect(createRes2.body.job.id).toBe(createRes1.body.job.id);
    const clusterJobId = createRes1.body.job.id as string;

    // Transient retry then success
    const retryProvider: AiCompletionProvider = {
      generateStructured: vi
        .fn()
        .mockRejectedValueOnce(new AiExecutionError("AI_PROVIDER_TIMEOUT", "Timeout", true))
        .mockResolvedValueOnce({
          output: {
            type: "CLUSTER_NOTES",
            clusters: [
              {
                id: "c-payments",
                label: "Payments & Checkout",
                summary: "Payment reliability and latency",
                colorHex: "#6366f1",
                noteIds,
              },
            ],
            unclusteredNoteIds: [],
          },
          usage: { model: "gpt-4o-mini", promptTokens: 50, completionTokens: 40, totalTokens: 90 },
        }),
    };

    const attempt1 = await executeAiJob({ jobId: clusterJobId, provider: retryProvider, ports });
    expect(attempt1.status).toBe("retry");
    const attempt2 = await executeAiJob({ jobId: clusterJobId, provider: retryProvider, ports });
    expect(attempt2.status).toBe("completed");

    // Viewer cannot apply completed proposal
    await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${clusterJobId}/apply`)
      .set("Authorization", `Bearer ${viewer.token}`)
      .send({})
      .expect(403);

    // Connect a live WebSocket client to confirm real-time propagation of AI changes
    const ticketRes = await request(server.app)
      .post(`/api/boards/${boardId}/ws-ticket`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(201);
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/ws?boardId=${boardId}&ticket=${encodeURIComponent(ticketRes.body.ticket)}`,
    );
    await new Promise<void>((resolveOpen, rejectOpen) => {
      ws.once("open", resolveOpen);
      ws.once("error", rejectOpen);
    });
    const clientStore = createYjsBoardStore();
    ws.on("message", (raw: WebSocket.RawData) => {
      const buf = new Uint8Array(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer));
      const decoder = decoding.createDecoder(buf);
      const msgType = decoding.readVarUint(decoder);
      if (msgType === MSG_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, clientStore.getDoc(), "remote-sync");
      }
    });
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, clientStore.getDoc());
    ws.send(encoding.toUint8Array(enc));
    await waitForCondition(() => clientStore.getObjects().length === 2);

    // Apply AI proposal and verify idempotent double-apply + live WS delivery
    const apply1 = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${clusterJobId}/apply`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({})
      .expect(200);
    expect(apply1.body.replayed).toBe(false);
    expect(apply1.body.createdObjectIds).toHaveLength(1);
    expect(apply1.body.updatedObjectIds).toEqual(noteIds);

    await waitForCondition(() => clientStore.getObjects().some((o) => o.type === "frame"));
    const frameOnClient = clientStore.getObjects().find((o) => o.type === "frame");
    expect(frameOnClient && frameOnClient.type === "frame" ? frameOnClient.title : null).toBe(
      "Payments & Checkout",
    );

    const apply2 = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${clusterJobId}/apply`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({})
      .expect(200);
    expect(apply2.body.replayed).toBe(true);

    // REST object read matches CRDT state
    const objectsRes = await request(server.app)
      .get(`/api/boards/${boardId}/objects`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(200);
    expect(objectsRes.body.objects.some((o: { type: string }) => o.type === "frame")).toBe(true);

    ws.close();
    clientStore.dispose();

    // Revocation during processing: editor queues job, grant revoked before worker runs
    const revokedJobRes = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${editor.token}`)
      .send({ type: "SUMMARIZE_BOARD" })
      .expect(202);
    const revokedJobId = revokedJobRes.body.job.id as string;

    await request(server.app)
      .delete(`/api/boards/${boardId}/grants/${editorGrantId}`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(204);

    const neverCalledProvider: AiCompletionProvider = { generateStructured: vi.fn() };
    const revokedOutcome = await executeAiJob({
      jobId: revokedJobId,
      provider: neverCalledProvider,
      ports,
    });
    expect(revokedOutcome).toEqual({
      status: "failed",
      jobId: revokedJobId,
      errorCode: "AI_AUTHORIZATION_REVOKED",
      retryable: false,
    });
    expect(neverCalledProvider.generateStructured).not.toHaveBeenCalled();

    // Revocation before apply: editor granted again, generates job, then downgraded before apply
    const regrantRes = await request(server.app)
      .post(`/api/boards/${boardId}/grants`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ userId: editor.userId, roleCodes: ["EDITOR"] })
      .expect(201);
    const regrantId = regrantRes.body.grant.id as string;

    const applyRevokeJobRes = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${editor.token}`)
      .send({ type: "SUMMARIZE_BOARD" })
      .expect(202);
    const applyRevokeJobId = applyRevokeJobRes.body.job.id as string;
    const summaryProvider: AiCompletionProvider = {
      generateStructured: vi.fn().mockResolvedValue({
        output: {
          type: "SUMMARIZE_BOARD",
          title: "Board Summary",
          overview: "Checkout reliability focus.",
          keyPoints: ["Fix checkout"],
          openQuestions: [],
          boardSections: [],
        },
        usage: { model: "gpt-4o-mini", promptTokens: 20, completionTokens: 20, totalTokens: 40 },
      }),
    };
    await executeAiJob({ jobId: applyRevokeJobId, provider: summaryProvider, ports });

    await request(server.app)
      .patch(`/api/boards/${boardId}/grants/${regrantId}/roles`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ roleCodes: ["VIEWER"] })
      .expect(200);

    await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${applyRevokeJobId}/apply`)
      .set("Authorization", `Bearer ${editor.token}`)
      .send({})
      .expect(403);

    // Cancellation prevents completion
    const cancelJobRes = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ type: "DETECT_THEMES" })
      .expect(202);
    const cancelJobId = cancelJobRes.body.job.id as string;

    await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${cancelJobId}/cancel`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(200);
    expect(aiQueue.cancelled).toContain(cancelJobId);

    // Stale AI proposal detection
    const staleJobRes = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ type: "GENERATE_DIAGRAM", prompt: "Simple login flow" })
      .expect(202);
    const staleJobId = staleJobRes.body.job.id as string;

    const diagramProvider: AiCompletionProvider = {
      generateStructured: vi.fn().mockResolvedValue({
        output: {
          type: "GENERATE_DIAGRAM",
          title: "Login Flow",
          direction: "LR",
          nodes: [
            { key: "n1", label: "User", kind: "start_end", column: 0, row: 0, description: null },
            { key: "n2", label: "Auth", kind: "service", column: 1, row: 0, description: null },
          ],
          edges: [{ fromKey: "n1", toKey: "n2", label: null, lineStyle: "solid" }],
        },
        usage: { model: "gpt-4o-mini", promptTokens: 20, completionTokens: 30, totalTokens: 50 },
      }),
    };
    await executeAiJob({ jobId: staleJobId, provider: diagramProvider, ports });

    await request(server.app)
      .post(`/api/boards/${boardId}/objects`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ type: "sticky", text: "Concurrent edit", x: 500, y: 200, w: 200, h: 160 })
      .expect(201);

    const staleApply = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${staleJobId}/apply`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({});
    expect(staleApply.status).toBe(409);
    expect(staleApply.body.error.code).toBe("STALE_AI_PROPOSAL");

    // Reject flow
    const rejectRes = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${staleJobId}/reject`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ reason: "Outdated after board edit" })
      .expect(200);
    expect(rejectRes.body.job.decision).toBe("REJECTED");

    // DESIGN_CRITIQUE posts anchored relational comments atomically & idempotently
    const critiqueJobRes = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ type: "DESIGN_CRITIQUE" })
      .expect(202);
    const critiqueJobId = critiqueJobRes.body.job.id as string;

    const critiqueProvider: AiCompletionProvider = {
      generateStructured: vi.fn().mockResolvedValue({
        output: {
          type: "DESIGN_CRITIQUE",
          overallScore: 6,
          summary: "Needs redundancy",
          strengths: ["Simple layout"],
          issues: [
            {
              id: "iss-1",
              severity: "critical",
              category: "Reliability",
              title: "Single point of failure",
              description: "Checkout note has no fallback",
              recommendation: "Add retry and fallback queue",
              affectedObjectIds: [noteIds[0]!],
            },
          ],
        },
        usage: { model: "gpt-4o-mini", promptTokens: 20, completionTokens: 30, totalTokens: 50 },
      }),
    };
    await executeAiJob({ jobId: critiqueJobId, provider: critiqueProvider, ports });

    const critiqueApply1 = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${critiqueJobId}/apply`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ applyMode: "both" })
      .expect(200);
    expect(critiqueApply1.body.replayed).toBe(false);
    expect(critiqueApply1.body.createdCommentIds).toHaveLength(1);
    expect(critiqueApply1.body.createdObjectIds.length).toBeGreaterThan(0);

    const critiqueCommentsRes = await request(server.app)
      .get(`/api/boards/${boardId}/comments`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(200);
    const createdComment = critiqueCommentsRes.body.comments.find(
      (c: { id: string }) => c.id === critiqueApply1.body.createdCommentIds[0],
    );
    expect(createdComment).toBeDefined();
    expect(createdComment.objectId).toBe(noteIds[0]);
    expect(createdComment.content).toContain("Single point of failure");

    // Re-applying critique must NOT duplicate comments
    const critiqueApply2 = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${critiqueJobId}/apply`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ applyMode: "both" })
      .expect(200);
    expect(critiqueApply2.body.replayed).toBe(true);
    expect(critiqueApply2.body.createdCommentIds).toEqual([]);

    const persisted = await server.persistence.loadState(boardId);
    const hydrated = hydrateBoardDoc(persisted.snapshot, persisted.updates);
    try {
      expect(listBoardObjectsFromDoc(hydrated).length).toBeGreaterThanOrEqual(4);
    } finally {
      hydrated.destroy();
    }

    // Collaborative undo: re-grant EDITOR to `editor`, verify viewer/commenter cannot undo
    await request(server.app)
      .patch(`/api/boards/${boardId}/grants/${regrantId}/roles`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ roleCodes: ["VIEWER"] })
      .expect(200);
    await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${clusterJobId}/undo`)
      .set("Authorization", `Bearer ${editor.token}`)
      .send({})
      .expect(403);

    await request(server.app)
      .patch(`/api/boards/${boardId}/grants/${regrantId}/roles`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ roleCodes: ["EDITOR"] })
      .expect(200);

    // Concurrent edit on a clustered sticky note BEFORE undoing the cluster job
    await request(server.app)
      .patch(`/api/boards/${boardId}/objects/${noteIds[0]}`)
      .set("Authorization", `Bearer ${editor.token}`)
      .send({ text: "Updated after AI cluster" })
      .expect(200);

    // Editor (different user than owner who requested & applied) undoes the cluster job
    const undoCluster1 = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${clusterJobId}/undo`)
      .set("Authorization", `Bearer ${editor.token}`)
      .send({})
      .expect(200);
    expect(undoCluster1.body.replayed).toBe(false);
    expect(undoCluster1.body.job.decision).toBe("REVERTED");
    expect(undoCluster1.body.job.canUndo).toBe(false);
    expect(undoCluster1.body.deletedObjectIds).toEqual(apply1.body.createdObjectIds);
    expect(undoCluster1.body.restoredObjectIds.sort()).toEqual([...noteIds].sort());

    const afterClusterUndo = await request(server.app)
      .get(`/api/boards/${boardId}/objects`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(200);
    const restoredNote = afterClusterUndo.body.objects.find(
      (o: { id: string }) => o.id === noteIds[0],
    );
    expect(restoredNote).toBeDefined();
    expect(restoredNote.text).toBe("Updated after AI cluster");
    expect(
      afterClusterUndo.body.objects.some(
        (o: { id: string }) => o.id === apply1.body.createdObjectIds[0],
      ),
    ).toBe(false);

    // Idempotent undo
    const undoCluster2 = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${clusterJobId}/undo`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({})
      .expect(200);
    expect(undoCluster2.body.replayed).toBe(true);

    // Undoing DESIGN_CRITIQUE removes both critique cards AND relational comments
    const undoCritique = await request(server.app)
      .post(`/api/boards/${boardId}/ai/jobs/${critiqueJobId}/undo`)
      .set("Authorization", `Bearer ${editor.token}`)
      .send({})
      .expect(200);
    expect(undoCritique.body.replayed).toBe(false);
    expect(undoCritique.body.deletedCommentIds).toEqual(critiqueApply1.body.createdCommentIds);
    expect(undoCritique.body.deletedObjectIds).toEqual(critiqueApply1.body.createdObjectIds);

    const commentsAfterUndo = await request(server.app)
      .get(`/api/boards/${boardId}/comments`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(200);
    expect(
      commentsAfterUndo.body.comments.some(
        (c: { id: string }) => c.id === critiqueApply1.body.createdCommentIds[0],
      ),
    ).toBe(false);
  }, 30_000);
});
