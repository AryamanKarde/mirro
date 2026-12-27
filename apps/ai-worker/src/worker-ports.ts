import type {
  AiAccessCheckResult,
  AiJobProcessorPorts,
  ClaimedAiJob,
  LoadedAiBoardState,
} from "@mirro/ai";
import type { Prisma, PrismaClient } from "@mirro/database";
import {
  RESTRICTED_BOARD_ADMIN_ROLES,
  evaluateBoardAccess,
  unionPermissionSets,
} from "@mirro/permissions";
import {
  BoardRoleSchema,
  PermissionCodeSchema,
  WorkspaceRoleSchema,
  type BoardRole,
  type PermissionCode,
  type WorkspaceRole,
} from "@mirro/shared";

const RESTRICTED_ADMIN_SET = new Set<WorkspaceRole>(RESTRICTED_BOARD_ADMIN_ROLES);

/**
 * Prisma-backed ports for `@mirro/ai`'s `executeAiJob`.
 *
 * Security invariant:
 * - Never writes to `board_documents` or `board_document_updates`.
 * - Re-evaluates live requester permissions via `@mirro/permissions` + DB RolePermission
 *   mappings before executing model calls.
 * - Uses conditional status updates (`WHERE status = 'PROCESSING'`) so late worker
 *   completions can never overwrite a `CANCELLED` job.
 */
export function createPrismaAiJobPorts(prisma: PrismaClient): AiJobProcessorPorts {
  return {
    async claimJob(jobId: string): Promise<ClaimedAiJob | null> {
      const updated = await prisma.aiJob.updateMany({
        where: {
          id: jobId,
          status: "QUEUED",
        },
        data: {
          status: "PROCESSING",
          attempts: { increment: 1 },
          startedAt: new Date(),
          progressMessage: "Starting AI job…",
          errorCode: null,
          errorMessage: null,
        },
      });

      if (updated.count === 0) {
        return null;
      }

      const row = await prisma.aiJob.findUnique({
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

      if (!row) {
        return null;
      }

      return row;
    },

    async checkRequesterAccess(
      boardId: string,
      requestedById: string,
    ): Promise<AiAccessCheckResult> {
      const board = await prisma.board.findFirst({
        where: {
          id: boardId,
          deletedAt: null,
          workspace: { deletedAt: null },
        },
        select: {
          id: true,
          workspaceId: true,
          accessMode: true,
          archivedAt: true,
          deletedAt: true,
        },
      });

      if (!board) {
        return { allowed: false, reason: "Board no longer exists." };
      }
      if (board.archivedAt !== null) {
        return { allowed: false, reason: "Board is archived and read-only." };
      }

      const [membership, grant] = await Promise.all([
        prisma.workspaceMembership.findUnique({
          where: {
            workspaceId_userId: { workspaceId: board.workspaceId, userId: requestedById },
          },
          select: {
            roles: {
              select: {
                role: {
                  select: {
                    code: true,
                    rolePermissions: {
                      select: { permission: { select: { code: true } } },
                    },
                  },
                },
              },
            },
          },
        }),
        prisma.boardAccessGrant.findUnique({
          where: {
            boardId_userId: { boardId: board.id, userId: requestedById },
          },
          select: {
            roles: {
              select: {
                role: {
                  select: {
                    code: true,
                    rolePermissions: {
                      select: { permission: { select: { code: true } } },
                    },
                  },
                },
              },
            },
          },
        }),
      ]);

      const wsRoles: WorkspaceRole[] = [];
      const wsPerms = new Set<PermissionCode>();
      if (membership) {
        for (const entry of membership.roles) {
          const parsedRole = WorkspaceRoleSchema.safeParse(entry.role.code);
          if (parsedRole.success) wsRoles.push(parsedRole.data);
          for (const rp of entry.role.rolePermissions) {
            const parsedPerm = PermissionCodeSchema.safeParse(rp.permission.code);
            if (parsedPerm.success) wsPerms.add(parsedPerm.data);
          }
        }
      }

      const grantRoles: BoardRole[] = [];
      const grantPerms = new Set<PermissionCode>();
      if (grant) {
        for (const entry of grant.roles) {
          const parsedRole = BoardRoleSchema.safeParse(entry.role.code);
          if (parsedRole.success) grantRoles.push(parsedRole.data);
          for (const rp of entry.role.rolePermissions) {
            const parsedPerm = PermissionCodeSchema.safeParse(rp.permission.code);
            if (parsedPerm.success) grantPerms.add(parsedPerm.data);
          }
        }
      }

      const policyDecision = evaluateBoardAccess({
        userId: requestedById,
        board: {
          id: board.id,
          workspaceId: board.workspaceId,
          accessMode: board.accessMode,
          isDeleted: board.deletedAt !== null,
        },
        workspaceMembership: membership ? { roleCodes: wsRoles } : null,
        boardGrant: grant ? { roleCodes: grantRoles } : null,
        requiredPermission: "ai.generate",
      });

      const dbSets: Iterable<PermissionCode>[] = [];
      if (board.accessMode === "INHERIT" && membership) {
        dbSets.push(wsPerms);
      } else if (
        board.accessMode === "RESTRICTED" &&
        wsRoles.some((role) => RESTRICTED_ADMIN_SET.has(role))
      ) {
        dbSets.push(wsPerms);
      }
      if (grant) {
        dbSets.push(grantPerms);
      }
      const dbEffective = unionPermissionSets(...dbSets);

      const allowed =
        policyDecision.allowed &&
        policyDecision.effectivePermissions.has("board.read") &&
        dbEffective.has("board.read") &&
        dbEffective.has("ai.generate");

      if (!allowed) {
        return {
          allowed: false,
          reason: "Your board access or AI permission was revoked while this job was queued.",
        };
      }

      return { allowed: true };
    },

    async loadBoardState(boardId: string): Promise<LoadedAiBoardState> {
      const board = await prisma.board.findUnique({
        where: { id: boardId },
        select: { title: true },
      });
      const docRow = await prisma.boardDocument.findUnique({
        where: { boardId },
        select: {
          snapshot: true,
          compactedVersion: true,
        },
      });
      if (!docRow) {
        return {
          boardTitle: board?.title ?? "Untitled board",
          snapshot: new Uint8Array(0),
          updates: [],
        };
      }

      const updateRows = await prisma.boardDocumentUpdate.findMany({
        where: {
          boardId,
          version: { gt: docRow.compactedVersion },
        },
        orderBy: { version: "asc" },
        select: { update: true },
      });

      return {
        boardTitle: board?.title ?? "Untitled board",
        snapshot: new Uint8Array(docRow.snapshot),
        updates: updateRows.map((row) => new Uint8Array(row.update)),
      };
    },

    async reportProgress(jobId: string, message: string): Promise<void> {
      await prisma.aiJob.updateMany({
        where: { id: jobId, status: "PROCESSING" },
        data: { progressMessage: message },
      });
    },

    async isCancelled(jobId: string): Promise<boolean> {
      const row = await prisma.aiJob.findUnique({
        where: { id: jobId },
        select: { status: true },
      });
      return !row || row.status === "CANCELLED";
    },

    async saveCompletedResult(jobId, payload): Promise<boolean> {
      const updated = await prisma.aiJob.updateMany({
        where: {
          id: jobId,
          status: "PROCESSING",
        },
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
          errorCode: null,
          errorMessage: null,
          completedAt: new Date(),
        },
      });
      return updated.count === 1;
    },

    async markRetryPending(jobId: string, errorCode: string, errorMessage: string): Promise<void> {
      await prisma.aiJob.updateMany({
        where: { id: jobId, status: "PROCESSING" },
        data: {
          status: "QUEUED",
          errorCode,
          errorMessage,
          progressMessage: "Temporary error — retrying…",
        },
      });
    },

    async markFailed(jobId: string, errorCode: string, errorMessage: string): Promise<void> {
      await prisma.aiJob.updateMany({
        where: { id: jobId, status: { in: ["QUEUED", "PROCESSING"] } },
        data: {
          status: "FAILED",
          decision: "NONE",
          errorCode,
          errorMessage,
          progressMessage: null,
          completedAt: new Date(),
        },
      });
    },
  };
}
