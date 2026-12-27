import { applyAiResultToDoc, revertAiResultInDoc } from "@mirro/ai";
import { hydrateBoardDoc, listBoardObjectsFromDoc } from "@mirro/crdt";
import type { Prisma, PrismaClient } from "@mirro/database";
import {
  AI_JOB_METADATA,
  AiJobResultSchema,
  AiJobUndoDataSchema,
  AiProposedOperationsSummarySchema,
  type AiJobListQuery,
  type AiJobRealtimeAction,
  type AiJobSummary,
  type ApplyAiJobRequest,
  type ApplyAiJobResponse,
  type CreateAiJobRequest,
  type CritiqueIssue,
  type PaginationMeta,
  type RejectAiJobRequest,
  type UndoAiJobRequest,
  type UndoAiJobResponse,
} from "@mirro/shared";
import type { ApiConfig } from "../config/env.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  TooManyRequestsError,
} from "../lib/errors.js";
import { buildPaginationMeta, toSkipTake } from "../lib/pagination.js";
import type { ActivityService } from "./activity.service.js";
import type { AiJobQueue } from "./ai-queue.js";
import type { AuthorizationService } from "./authorization.service.js";
import {
  VersionConflictError,
  type BoardDocumentPersistence,
} from "./board-document.persistence.js";
import type { BoardDocumentChangeNotifier } from "./board-document.service.js";
import type { BoardCommentChangeNotifier } from "./comment.service.js";

const AI_JOB_SELECT = {
  id: true,
  boardId: true,
  type: true,
  status: true,
  decision: true,
  prompt: true,
  selectedObjectIds: true,
  baseBoardVersion: true,
  progressMessage: true,
  bullmqJobId: true,
  attempts: true,
  maxAttempts: true,
  result: true,
  proposedOperations: true,
  model: true,
  promptTokens: true,
  completionTokens: true,
  totalTokens: true,
  errorCode: true,
  errorMessage: true,
  appliedVersion: true,
  appliedObjectIds: true,
  appliedUndoData: true,
  appliedAt: true,
  revertedVersion: true,
  revertedAt: true,
  revertReason: true,
  rejectedAt: true,
  rejectionReason: true,
  cancelledAt: true,
  startedAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  requestedById: true,
  requestedBy: { select: { id: true, displayName: true } },
  appliedBy: { select: { id: true, displayName: true } },
  revertedBy: { select: { id: true, displayName: true } },
  rejectedBy: { select: { id: true, displayName: true } },
} as const;

type AiJobRow = Prisma.AiJobGetPayload<{ select: typeof AI_JOB_SELECT }>;

function toDbBytes(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
  copy.set(data);
  return copy;
}

function formatCritiqueIssueComment(issue: CritiqueIssue): string {
  const lines = [
    `[AI Critique · ${issue.severity.toUpperCase()}] ${issue.category}: ${issue.title}`,
    issue.description,
    "",
    `Recommendation: ${issue.recommendation}`,
  ];
  return lines.join("\n").slice(0, 5000);
}

function toAiJobSummary(row: AiJobRow, currentBoardVersion: number | null): AiJobSummary {
  const parsedResult = row.result ? AiJobResultSchema.safeParse(row.result) : null;
  const parsedOps = row.proposedOperations
    ? AiProposedOperationsSummarySchema.safeParse(row.proposedOperations)
    : null;
  const parsedUndoData = row.appliedUndoData
    ? AiJobUndoDataSchema.safeParse(row.appliedUndoData)
    : null;
  const canUndo =
    row.status === "COMPLETED" &&
    row.decision === "APPLIED" &&
    Boolean(parsedUndoData?.success);
  const requiresApproval = AI_JOB_METADATA[row.type].requiresApproval;
  const isStale =
    row.status === "COMPLETED" &&
    row.decision === "PENDING_REVIEW" &&
    currentBoardVersion !== null &&
    currentBoardVersion !== row.baseBoardVersion;

  return {
    id: row.id,
    boardId: row.boardId,
    requestedBy: row.requestedBy ? { id: row.requestedBy.id, displayName: row.requestedBy.displayName } : null,
    type: row.type,
    status: row.status,
    decision: row.decision,
    prompt: row.prompt,
    selectedObjectIds: row.selectedObjectIds,
    baseBoardVersion: row.baseBoardVersion,
    currentBoardVersion,
    isStale,
    requiresApproval,
    progressMessage: row.progressMessage,
    result: parsedResult?.success ? parsedResult.data : null,
    proposedOperations: parsedOps?.success ? parsedOps.data : null,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    tokenUsage: {
      model: row.model,
      promptTokens: row.promptTokens,
      completionTokens: row.completionTokens,
      totalTokens: row.totalTokens,
    },
    appliedVersion: row.appliedVersion,
    appliedObjectIds: row.appliedObjectIds,
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
    appliedBy: row.appliedBy ? { id: row.appliedBy.id, displayName: row.appliedBy.displayName } : null,
    canUndo,
    revertedVersion: row.revertedVersion,
    revertedAt: row.revertedAt ? row.revertedAt.toISOString() : null,
    revertedBy: row.revertedBy ? { id: row.revertedBy.id, displayName: row.revertedBy.displayName } : null,
    revertReason: row.revertReason,
    rejectedAt: row.rejectedAt ? row.rejectedAt.toISOString() : null,
    rejectedBy: row.rejectedBy ? { id: row.rejectedBy.id, displayName: row.rejectedBy.displayName } : null,
    rejectionReason: row.rejectionReason,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface BoardAiJobChangeNotifier {
  onAiJobsChanged(
    boardId: string,
    event: {
      action: AiJobRealtimeAction;
      jobId: string;
    },
  ): Promise<void>;
}

export interface AiJobServiceDeps {
  prisma: PrismaClient;
  authz: AuthorizationService;
  persistence: BoardDocumentPersistence;
  aiQueue: AiJobQueue;
  activityService: ActivityService;
  config: ApiConfig;
  changeNotifier?: BoardDocumentChangeNotifier;
  commentChangeNotifier?: BoardCommentChangeNotifier;
  aiJobChangeNotifier?: BoardAiJobChangeNotifier;
}

/**
 * Orchestrates asynchronous AI job creation, cancellation, inspection,
 * rejection, CRDT-safe idempotent application, and collaborative undo with live RBAC enforcement.
 */
export class AiJobService {
  private readonly prisma: PrismaClient;
  private readonly authz: AuthorizationService;
  private readonly persistence: BoardDocumentPersistence;
  private readonly aiQueue: AiJobQueue;
  private readonly activityService: ActivityService;
  private readonly config: ApiConfig;
  private readonly changeNotifier: BoardDocumentChangeNotifier | undefined;
  private readonly commentChangeNotifier: BoardCommentChangeNotifier | undefined;
  private readonly aiJobChangeNotifier: BoardAiJobChangeNotifier | undefined;

  constructor(deps: AiJobServiceDeps) {
    this.prisma = deps.prisma;
    this.authz = deps.authz;
    this.persistence = deps.persistence;
    this.aiQueue = deps.aiQueue;
    this.activityService = deps.activityService;
    this.config = deps.config;
    this.changeNotifier = deps.changeNotifier;
    this.commentChangeNotifier = deps.commentChangeNotifier;
    this.aiJobChangeNotifier = deps.aiJobChangeNotifier;
  }

  private async getCurrentBoardVersion(boardId: string): Promise<number | null> {
    const doc = await this.prisma.boardDocument.findUnique({
      where: { boardId },
      select: { version: true },
    });
    return doc?.version ?? null;
  }

  async createJob(
    userId: string,
    boardId: string,
    input: CreateAiJobRequest,
    headerIdempotencyKey?: string,
  ): Promise<{ job: AiJobSummary; replayed: boolean }> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "ai.generate");
    if (context.board.archivedAt !== null) {
      throw new ConflictError(
        "Archived boards are read-only. Restore the board before running AI actions.",
        "BOARD_ARCHIVED",
      );
    }

    const idempotencyKey = (headerIdempotencyKey?.trim() || input.idempotencyKey?.trim() || undefined);

    // Idempotent job creation: return the existing record without re-enqueuing.
    if (idempotencyKey) {
      const existing = await this.prisma.aiJob.findUnique({
        where: {
          boardId_requestedById_idempotencyKey: {
            boardId,
            requestedById: userId,
            idempotencyKey,
          },
        },
        select: AI_JOB_SELECT,
      });
      if (existing) {
        const currentVersion = await this.getCurrentBoardVersion(boardId);
        return { job: toAiJobSummary(existing, currentVersion), replayed: true };
      }
    }

    const activeCount = await this.prisma.aiJob.count({
      where: {
        boardId,
        requestedById: userId,
        status: { in: ["QUEUED", "PROCESSING"] },
      },
    });
    if (activeCount >= this.config.aiMaxActiveJobsPerUserBoard) {
      throw new TooManyRequestsError(
        `You already have ${activeCount} active AI jobs on this board. Wait for one to finish or cancel it first.`,
        "AI_CONCURRENCY_LIMIT",
      );
    }

    const docState = await this.persistence.loadState(boardId);

    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.aiJob.create({
        data: {
          boardId,
          requestedById: userId,
          type: input.type,
          status: "QUEUED",
          decision: "NONE",
          idempotencyKey: idempotencyKey ?? null,
          prompt: input.prompt?.trim() ? input.prompt.trim() : null,
          selectedObjectIds: input.selectedObjectIds ?? [],
          baseBoardVersion: docState.version,
          ...(docState.stateVector ? { baseStateVector: toDbBytes(docState.stateVector) } : {}),
          progressMessage: "Queued for processing…",
          maxAttempts: this.config.aiJobMaxAttempts,
        },
        select: AI_JOB_SELECT,
      });

      await this.activityService.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: "AI_JOB_CREATED",
          entityType: "ai_job",
          entityId: row.id,
          metadata: { jobType: input.type, baseBoardVersion: docState.version },
        },
        tx,
      );

      return row;
    });

    try {
      const enqueued = await this.aiQueue.enqueue(
        {
          aiJobId: created.id,
          boardId,
          requestedById: userId,
          type: created.type,
        },
        {
          attempts: this.config.aiJobMaxAttempts,
          backoffDelayMs: this.config.aiJobBackoffDelayMs,
        },
      );

      const withBullId = await this.prisma.aiJob.update({
        where: { id: created.id },
        data: { bullmqJobId: enqueued.bullmqJobId },
        select: AI_JOB_SELECT,
      });
      return { job: toAiJobSummary(withBullId, docState.version), replayed: false };
    } catch (error) {
      await this.prisma.aiJob.updateMany({
        where: { id: created.id, status: "QUEUED" },
        data: {
          status: "FAILED",
          errorCode: "AI_QUEUE_UNAVAILABLE",
          errorMessage: "Unable to enqueue AI job because the background queue is unavailable.",
          progressMessage: null,
          completedAt: new Date(),
        },
      });
      throw error;
    }
  }

  async listJobs(
    userId: string,
    boardId: string,
    query: AiJobListQuery,
  ): Promise<{ jobs: AiJobSummary[]; pagination: PaginationMeta }> {
    await this.authz.requireBoardPermission(userId, boardId, "board.read");

    const where: Prisma.AiJobWhereInput = {
      boardId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.type ? { type: query.type } : {}),
    };

    const { skip, take } = toSkipTake(query);
    const [rows, total, currentVersion] = await Promise.all([
      this.prisma.aiJob.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take,
        select: AI_JOB_SELECT,
      }),
      this.prisma.aiJob.count({ where }),
      this.getCurrentBoardVersion(boardId),
    ]);

    return {
      jobs: rows.map((row) => toAiJobSummary(row, currentVersion)),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async getJob(userId: string, boardId: string, jobId: string): Promise<AiJobSummary> {
    await this.authz.requireBoardPermission(userId, boardId, "board.read");
    const [row, currentVersion] = await Promise.all([
      this.prisma.aiJob.findFirst({
        where: { id: jobId, boardId },
        select: AI_JOB_SELECT,
      }),
      this.getCurrentBoardVersion(boardId),
    ]);

    if (!row) {
      throw new NotFoundError("AI job not found", "AI_JOB_NOT_FOUND");
    }

    return toAiJobSummary(row, currentVersion);
  }

  async cancelJob(userId: string, boardId: string, jobId: string): Promise<AiJobSummary> {
    const { context, decision } = await this.authz.requireBoardPermission(
      userId,
      boardId,
      "board.read",
    );

    const existing = await this.prisma.aiJob.findFirst({
      where: { id: jobId, boardId },
      select: AI_JOB_SELECT,
    });
    if (!existing) {
      throw new NotFoundError("AI job not found", "AI_JOB_NOT_FOUND");
    }

    const canCancel =
      existing.requestedById === userId || decision.effectivePermissions.has("board.share");
    if (!canCancel) {
      throw new ForbiddenError(
        "Only the job requester or a board admin can cancel this AI job.",
        "MISSING_PERMISSION",
      );
    }

    if (existing.status === "CANCELLED") {
      const currentVersion = await this.getCurrentBoardVersion(boardId);
      return toAiJobSummary(existing, currentVersion);
    }

    if (existing.status !== "QUEUED" && existing.status !== "PROCESSING") {
      throw new ConflictError(
        `Cannot cancel an AI job in status ${existing.status}.`,
        "AI_JOB_NOT_CANCELLABLE",
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.aiJob.updateMany({
        where: {
          id: jobId,
          boardId,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: {
          status: "CANCELLED",
          cancelledAt: new Date(),
          cancelledById: userId,
          progressMessage: "Cancelled",
          completedAt: new Date(),
        },
      });

      if (result.count > 0) {
        await this.activityService.record(
          {
            workspaceId: context.board.workspaceId,
            boardId,
            actorId: userId,
            type: "AI_JOB_CANCELLED",
            entityType: "ai_job",
            entityId: jobId,
            metadata: { jobType: existing.type },
          },
          tx,
        );
      }

      return tx.aiJob.findUniqueOrThrow({
        where: { id: jobId },
        select: AI_JOB_SELECT,
      });
    });

    await this.aiQueue.cancel(jobId, existing.bullmqJobId);

    const currentVersion = await this.getCurrentBoardVersion(boardId);
    return toAiJobSummary(updated, currentVersion);
  }

  async rejectJob(
    userId: string,
    boardId: string,
    jobId: string,
    input: RejectAiJobRequest,
  ): Promise<AiJobSummary> {
    const { context } = await this.authz.requireBoardPermission(userId, boardId, "ai.apply");

    const updated = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "ai_jobs" WHERE "id" = ${jobId} AND "boardId" = ${boardId} FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundError("AI job not found", "AI_JOB_NOT_FOUND");
      }

      const existing = await tx.aiJob.findUniqueOrThrow({
        where: { id: jobId },
        select: AI_JOB_SELECT,
      });

      if (existing.status !== "COMPLETED") {
        throw new ConflictError(
          `Only COMPLETED AI proposals can be rejected (current status: ${existing.status}).`,
          "AI_JOB_NOT_REVIEWABLE",
        );
      }
      if (existing.decision === "APPLIED") {
        throw new ConflictError(
          "This AI proposal has already been applied to the board.",
          "AI_JOB_ALREADY_APPLIED",
        );
      }
      if (existing.decision === "REVERTED") {
        throw new ConflictError(
          "This AI proposal was already applied and undone.",
          "AI_JOB_ALREADY_REVERTED",
        );
      }
      if (existing.decision === "REJECTED") {
        return existing;
      }

      const row = await tx.aiJob.update({
        where: { id: jobId },
        data: {
          decision: "REJECTED",
          rejectedAt: new Date(),
          rejectedById: userId,
          rejectionReason: input.reason ?? null,
        },
        select: AI_JOB_SELECT,
      });

      await this.activityService.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: "AI_JOB_REJECTED",
          entityType: "ai_job",
          entityId: jobId,
          metadata: { jobType: row.type },
        },
        tx,
      );

      return row;
    });

    const currentVersion = await this.getCurrentBoardVersion(boardId);
    return toAiJobSummary(updated, currentVersion);
  }

  /**
   * Re-verifies live permissions (`ai.apply`, `object.create`, and `object.update`
   * for clustering), locks both `ai_jobs` and `board_documents`, checks against
   * `baseBoardVersion` to prevent silent stale overwrites, applies validated
   * operations atomically through `packages/crdt`, and notifies live WS clients.
   */
  async applyJob(
    userId: string,
    boardId: string,
    jobId: string,
    input: ApplyAiJobRequest,
    headerIdempotencyKey?: string,
  ): Promise<ApplyAiJobResponse> {
    const { context, decision } = await this.authz.requireBoardPermission(
      userId,
      boardId,
      "ai.apply",
    );

    if (context.board.archivedAt !== null) {
      throw new ConflictError(
        "Archived boards are read-only. Restore the board before applying AI changes.",
        "BOARD_ARCHIVED",
      );
    }

    const applyIdempotencyKey =
      headerIdempotencyKey?.trim() || input.idempotencyKey?.trim() || undefined;

    try {
      const committed = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "ai_jobs" WHERE "id" = ${jobId} AND "boardId" = ${boardId} FOR UPDATE
        `;
        if (locked.length === 0) {
          throw new NotFoundError("AI job not found", "AI_JOB_NOT_FOUND");
        }

        const jobRow = await tx.aiJob.findUniqueOrThrow({
          where: { id: jobId },
          select: AI_JOB_SELECT,
        });

        const isCritique = jobRow.type === "DESIGN_CRITIQUE";
        const effectiveApplyMode = isCritique ? (input.applyMode ?? "both") : "board";
        const shouldAddToBoard = effectiveApplyMode !== "comments";
        const shouldCreateComments = isCritique && effectiveApplyMode !== "board";

        if (shouldAddToBoard && !decision.effectivePermissions.has("object.create")) {
          throw new ForbiddenError(
            "Missing required board permission: object.create",
            "MISSING_PERMISSION",
          );
        }
        if (shouldCreateComments && !decision.effectivePermissions.has("comment.create")) {
          throw new ForbiddenError(
            "Missing required board permission: comment.create",
            "MISSING_PERMISSION",
          );
        }

        if (jobRow.type === "CLUSTER_NOTES" && !decision.effectivePermissions.has("object.update")) {
          throw new ForbiddenError(
            "Missing required board permission: object.update",
            "MISSING_PERMISSION",
          );
        }

        // Idempotent apply: re-applying an already-applied job returns the prior outcome.
        if (jobRow.decision === "APPLIED") {
          const docVersion =
            (await tx.boardDocument.findUnique({ where: { boardId }, select: { version: true } }))
              ?.version ?? jobRow.appliedVersion ?? jobRow.baseBoardVersion;
          return {
            job: jobRow,
            update: null as Uint8Array | null,
            documentVersion: docVersion,
            createdObjectIds: jobRow.appliedObjectIds,
            updatedObjectIds: [] as string[],
            createdCommentIds: [] as string[],
            replayed: true,
          };
        }

        if (jobRow.status !== "COMPLETED") {
          throw new ConflictError(
            `Only COMPLETED AI proposals can be applied (current status: ${jobRow.status}).`,
            "AI_JOB_NOT_READY",
          );
        }

        if (jobRow.decision === "REJECTED") {
          throw new ConflictError(
            "This AI proposal was rejected and cannot be applied.",
            "AI_JOB_ALREADY_REJECTED",
          );
        }

        if (jobRow.decision === "REVERTED") {
          throw new ConflictError(
            "This AI proposal was already applied and undone. Re-run it on the latest board state.",
            "AI_JOB_ALREADY_REVERTED",
          );
        }

        const parsedResult = AiJobResultSchema.safeParse(jobRow.result);
        if (!parsedResult.success) {
          throw new ConflictError(
            "Stored AI proposal failed validation and cannot be applied.",
            "AI_INVALID_OUTPUT",
          );
        }

        // Lock board_documents via SELECT ... FOR UPDATE by appending only after version check.
        await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "board_documents" WHERE "boardId" = ${boardId} FOR UPDATE
        `;
        const currentState = await this.persistence.loadState(boardId, tx);

        if (currentState.version !== jobRow.baseBoardVersion) {
          throw new ConflictError(
            "The board changed after this AI proposal was generated. Re-run the AI action on the latest board state.",
            "STALE_AI_PROPOSAL",
            {
              baseBoardVersion: jobRow.baseBoardVersion,
              currentBoardVersion: currentState.version,
            },
          );
        }

        const doc = hydrateBoardDoc(currentState.snapshot, currentState.updates);
        let applied: {
          update: Uint8Array;
          createdObjectIds: string[];
          updatedObjectIds: string[];
          previousObjects: {
            id: string;
            x: number;
            y: number;
            parentId: string | null;
            updatedAt: string;
            updatedBy: string;
          }[];
        } = {
          update: new Uint8Array(0),
          createdObjectIds: [],
          updatedObjectIds: [],
          previousObjects: [],
        };
        let existingObjectIds = new Set<string>();
        try {
          if (shouldCreateComments) {
            existingObjectIds = new Set(listBoardObjectsFromDoc(doc).map((obj) => obj.id));
          }
          if (shouldAddToBoard) {
            applied = applyAiResultToDoc(doc, parsedResult.data, {
              appliedById: userId,
              jobId,
              ...(input.selectedItemIds ? { selectedItemIds: input.selectedItemIds } : {}),
            });
          }
        } finally {
          doc.destroy();
        }

        let nextVersion = currentState.version;
        if (shouldAddToBoard && applied.update.byteLength > 0) {
          const appended = await this.persistence.appendUpdate(
            boardId,
            {
              update: applied.update,
              origin: "ai-worker",
              actorId: userId,
              expectedVersion: jobRow.baseBoardVersion,
            },
            tx,
          );
          nextVersion = appended.version;

          await tx.board.update({
            where: { id: boardId },
            data: { updatedAt: new Date() },
          });
        }

        const createdCommentIds: string[] = [];
        if (shouldCreateComments && parsedResult.data.type === "DESIGN_CRITIQUE") {
          const filterSet =
            input.selectedItemIds && input.selectedItemIds.length > 0
              ? new Set(input.selectedItemIds)
              : null;
          const issues = filterSet
            ? parsedResult.data.issues.filter((issue) => filterSet.has(issue.id))
            : parsedResult.data.issues;

          const commentsToCreate =
            issues.length > 0
              ? issues.map((issue, idx) => {
                  const anchorObjectId =
                    issue.affectedObjectIds.find((id) => existingObjectIds.has(id)) ?? null;
                  return {
                    content: formatCritiqueIssueComment(issue),
                    objectId: anchorObjectId,
                    positionX: anchorObjectId ? null : 80,
                    positionY: anchorObjectId ? null : 80 + idx * 56,
                  };
                })
              : [
                  {
                    content: `[AI Critique · Score ${parsedResult.data.overallScore}/10]\n${parsedResult.data.summary}`.slice(
                      0,
                      5000,
                    ),
                    objectId: null,
                    positionX: 80,
                    positionY: 80,
                  },
                ];

          for (const draft of commentsToCreate) {
            const comment = await tx.comment.create({
              data: {
                boardId,
                parentId: null,
                authorId: userId,
                content: draft.content,
                objectId: draft.objectId,
                positionX: draft.positionX,
                positionY: draft.positionY,
              },
              select: { id: true },
            });
            createdCommentIds.push(comment.id);
            await this.activityService.record(
              {
                workspaceId: context.board.workspaceId,
                boardId,
                actorId: userId,
                type: "COMMENT_CREATED",
                entityType: "comment",
                entityId: comment.id,
                metadata: {
                  parentId: null,
                  objectId: draft.objectId,
                  source: "ai_critique",
                  aiJobId: jobId,
                },
              },
              tx,
            );
          }
        }

        const undoData = {
          createdObjectIds: applied.createdObjectIds,
          previousObjects: applied.previousObjects,
          createdCommentIds,
        };

        const updatedJob = await tx.aiJob.update({
          where: { id: jobId },
          data: {
            decision: "APPLIED",
            appliedAt: new Date(),
            appliedById: userId,
            appliedVersion: nextVersion,
            appliedObjectIds: [...applied.createdObjectIds, ...applied.updatedObjectIds],
            appliedUndoData: undoData as unknown as Prisma.InputJsonValue,
            applyIdempotencyKey: applyIdempotencyKey ?? null,
          },
          select: AI_JOB_SELECT,
        });

        await this.activityService.record(
          {
            workspaceId: context.board.workspaceId,
            boardId,
            actorId: userId,
            type: "AI_JOB_APPLIED",
            entityType: "ai_job",
            entityId: jobId,
            metadata: {
              jobType: updatedJob.type,
              applyMode: effectiveApplyMode,
              appliedVersion: nextVersion,
              createdCount: applied.createdObjectIds.length,
              updatedCount: applied.updatedObjectIds.length,
              createdCommentCount: createdCommentIds.length,
            },
          },
          tx,
        );

        return {
          job: updatedJob,
          update: shouldAddToBoard ? applied.update : null,
          documentVersion: nextVersion,
          createdObjectIds: applied.createdObjectIds,
          updatedObjectIds: applied.updatedObjectIds,
          createdCommentIds,
          replayed: false,
        };
      });

      if (committed.update && committed.update.byteLength > 0 && this.changeNotifier) {
        await this.changeNotifier.onIncrementalUpdate(
          boardId,
          committed.update,
          committed.documentVersion,
          "ai-worker",
        );
      }
      if (committed.createdCommentIds.length > 0 && this.commentChangeNotifier) {
        try {
          await this.commentChangeNotifier.onCommentsChanged(boardId, {
            action: "ai_created",
            ...(committed.createdCommentIds[0]
              ? { commentId: committed.createdCommentIds[0] }
              : {}),
          });
        } catch {
          // Realtime fan-out failures must not fail an already-committed AI apply.
        }
      }
      if (!committed.replayed && this.aiJobChangeNotifier) {
        try {
          await this.aiJobChangeNotifier.onAiJobsChanged(boardId, {
            action: "applied",
            jobId,
          });
        } catch {
          // Realtime fan-out failures must not fail an already-committed AI apply.
        }
      }

      return {
        job: toAiJobSummary(committed.job, committed.documentVersion),
        documentVersion: committed.documentVersion,
        createdObjectIds: committed.createdObjectIds,
        updatedObjectIds: committed.updatedObjectIds,
        createdCommentIds: committed.createdCommentIds,
        replayed: committed.replayed,
      };
    } catch (error) {
      if (error instanceof VersionConflictError) {
        throw new ConflictError(
          "The board changed after this AI proposal was generated. Re-run the AI action on the latest board state.",
          "STALE_AI_PROPOSAL",
          {
            baseBoardVersion: error.expectedVersion,
            currentBoardVersion: error.actualVersion,
          },
        );
      }
      throw error;
    }
  }

  /**
   * Collaboratively reverts a previously applied AI job for any authorized
   * editor on the board (regardless of who requested or applied it).
   *
   * Uses field-level inverse CRDT patches so unrelated edits or concurrent text
   * updates on clustered notes are preserved.
   */
  async undoJob(
    userId: string,
    boardId: string,
    jobId: string,
    input: UndoAiJobRequest,
    headerIdempotencyKey?: string,
  ): Promise<UndoAiJobResponse> {
    const { context, decision } = await this.authz.requireBoardPermission(
      userId,
      boardId,
      "ai.apply",
    );

    if (context.board.archivedAt !== null) {
      throw new ConflictError(
        "Archived boards are read-only. Restore the board before undoing AI changes.",
        "BOARD_ARCHIVED",
      );
    }

    const revertIdempotencyKey =
      headerIdempotencyKey?.trim() || input.idempotencyKey?.trim() || undefined;

    const committed = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "ai_jobs" WHERE "id" = ${jobId} AND "boardId" = ${boardId} FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundError("AI job not found", "AI_JOB_NOT_FOUND");
      }

      const jobRow = await tx.aiJob.findUniqueOrThrow({
        where: { id: jobId },
        select: AI_JOB_SELECT,
      });

      // Idempotent undo: repeating undo on an already-reverted job returns cleanly.
      if (jobRow.decision === "REVERTED") {
        const docVersion =
          (await tx.boardDocument.findUnique({ where: { boardId }, select: { version: true } }))
            ?.version ?? jobRow.revertedVersion ?? jobRow.appliedVersion ?? jobRow.baseBoardVersion;
        return {
          job: jobRow,
          update: null as Uint8Array | null,
          documentVersion: docVersion,
          deletedObjectIds: [] as string[],
          restoredObjectIds: [] as string[],
          deletedCommentIds: [] as string[],
          skippedObjectIds: [] as string[],
          replayed: true,
        };
      }

      if (jobRow.status !== "COMPLETED" || jobRow.decision !== "APPLIED") {
        throw new ConflictError(
          "Only applied AI proposals can be undone.",
          "AI_JOB_NOT_APPLIED",
        );
      }

      const parsedUndo = jobRow.appliedUndoData
        ? AiJobUndoDataSchema.safeParse(jobRow.appliedUndoData)
        : null;
      if (!parsedUndo?.success) {
        throw new ConflictError(
          "This AI job was applied before undo history tracking was enabled. Use the History panel to restore an earlier board version instead.",
          "AI_JOB_NOT_REVERTABLE",
        );
      }

      const undoData = parsedUndo.data;

      if (
        undoData.createdObjectIds.length > 0 &&
        !decision.effectivePermissions.has("object.delete")
      ) {
        throw new ForbiddenError(
          "Missing required board permission: object.delete",
          "MISSING_PERMISSION",
        );
      }
      if (
        undoData.previousObjects.length > 0 &&
        !decision.effectivePermissions.has("object.update")
      ) {
        throw new ForbiddenError(
          "Missing required board permission: object.update",
          "MISSING_PERMISSION",
        );
      }
      if (
        undoData.createdCommentIds.length > 0 &&
        !decision.effectivePermissions.has("comment.delete")
      ) {
        throw new ForbiddenError(
          "Missing required board permission: comment.delete",
          "MISSING_PERMISSION",
        );
      }

      // Lock board_documents before loading/appending to keep versions strictly monotonic.
      await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "board_documents" WHERE "boardId" = ${boardId} FOR UPDATE
      `;
      const currentState = await this.persistence.loadState(boardId, tx);

      const doc = hydrateBoardDoc(currentState.snapshot, currentState.updates);
      let reverted: {
        update: Uint8Array;
        deletedObjectIds: string[];
        restoredObjectIds: string[];
        skippedObjectIds: string[];
      } = {
        update: new Uint8Array(0),
        deletedObjectIds: [],
        restoredObjectIds: [],
        skippedObjectIds: [],
      };
      try {
        if (undoData.createdObjectIds.length > 0 || undoData.previousObjects.length > 0) {
          reverted = revertAiResultInDoc(doc, undoData, {
            revertedById: userId,
            jobId,
          });
        }
      } finally {
        doc.destroy();
      }

      let nextVersion = currentState.version;
      if (reverted.update.byteLength > 0) {
        const appended = await this.persistence.appendUpdate(
          boardId,
          {
            update: reverted.update,
            origin: "ai-worker",
            actorId: userId,
          },
          tx,
        );
        nextVersion = appended.version;

        await tx.board.update({
          where: { id: boardId },
          data: { updatedAt: new Date() },
        });
      }

      const deletedCommentIds: string[] = [];
      if (undoData.createdCommentIds.length > 0) {
        const existingComments = await tx.comment.findMany({
          where: { id: { in: undoData.createdCommentIds }, boardId },
          select: { id: true },
        });
        const idsToDelete = existingComments.map((c) => c.id);
        if (idsToDelete.length > 0) {
          await tx.comment.deleteMany({
            where: { id: { in: idsToDelete }, boardId },
          });
          deletedCommentIds.push(...idsToDelete);
        }
      }

      const updatedJob = await tx.aiJob.update({
        where: { id: jobId },
        data: {
          decision: "REVERTED",
          revertedAt: new Date(),
          revertedById: userId,
          revertedVersion: nextVersion,
          revertReason: input.reason ?? null,
          revertIdempotencyKey: revertIdempotencyKey ?? null,
        },
        select: AI_JOB_SELECT,
      });

      await this.activityService.record(
        {
          workspaceId: context.board.workspaceId,
          boardId,
          actorId: userId,
          type: "AI_JOB_REVERTED",
          entityType: "ai_job",
          entityId: jobId,
          metadata: {
            jobType: updatedJob.type,
            revertedVersion: nextVersion,
            deletedCount: reverted.deletedObjectIds.length,
            restoredCount: reverted.restoredObjectIds.length,
            skippedCount: reverted.skippedObjectIds.length,
            deletedCommentCount: deletedCommentIds.length,
          },
        },
        tx,
      );

      return {
        job: updatedJob,
        update: reverted.update.byteLength > 0 ? reverted.update : null,
        documentVersion: nextVersion,
        deletedObjectIds: reverted.deletedObjectIds,
        restoredObjectIds: reverted.restoredObjectIds,
        deletedCommentIds,
        skippedObjectIds: reverted.skippedObjectIds,
        replayed: false,
      };
    });

    if (committed.update && committed.update.byteLength > 0 && this.changeNotifier) {
      await this.changeNotifier.onIncrementalUpdate(
        boardId,
        committed.update,
        committed.documentVersion,
        "ai-worker",
      );
    }
    if (committed.deletedCommentIds.length > 0 && this.commentChangeNotifier) {
      try {
        await this.commentChangeNotifier.onCommentsChanged(boardId, {
          action: "deleted",
          ...(committed.deletedCommentIds[0]
            ? { commentId: committed.deletedCommentIds[0] }
            : {}),
        });
      } catch {
        // Realtime fan-out failures must not fail an already-committed AI undo.
      }
    }
    if (!committed.replayed && this.aiJobChangeNotifier) {
      try {
        await this.aiJobChangeNotifier.onAiJobsChanged(boardId, {
          action: "reverted",
          jobId,
        });
      } catch {
        // Realtime fan-out failures must not fail an already-committed AI undo.
      }
    }

    return {
      job: toAiJobSummary(committed.job, committed.documentVersion),
      documentVersion: committed.documentVersion,
      deletedObjectIds: committed.deletedObjectIds,
      restoredObjectIds: committed.restoredObjectIds,
      deletedCommentIds: committed.deletedCommentIds,
      skippedObjectIds: committed.skippedObjectIds,
      replayed: committed.replayed,
    };
  }
}
