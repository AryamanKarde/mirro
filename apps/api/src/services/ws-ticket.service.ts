import { generateOpaqueToken, hashOpaqueToken, type BoardPrincipal } from "@mirro/auth";
import type { PrismaClient } from "@mirro/database";
import type { TicketConsumptionResult } from "@mirro/realtime";
import { REALTIME_WS_PATH, type CreateWsTicketResponse } from "@mirro/shared";
import { UnauthorizedError } from "../lib/errors.js";
import type { AuthorizationService } from "./authorization.service.js";

export interface WsTicketServiceDeps {
  prisma: PrismaClient;
  authz: AuthorizationService;
  ticketTtlSeconds: number;
}

interface ConsumedTicketRow {
  id: string;
  userId: string | null;
  sessionId: string | null;
  shareLinkId: string | null;
  boardId: string;
}

/**
 * Issues and atomically consumes short-lived, single-use WebSocket tickets
 * stored in PostgreSQL as SHA-256 hashes (matching UserSession / ShareLink).
 *
 * Security invariants:
 * - Plaintext ticket values are NEVER stored in the DB and NEVER logged.
 * - Tickets are strictly bound to EITHER `(userId, sessionId, boardId)` OR
 *   `(shareLinkId, boardId)` (enforced by PostgreSQL CHECK constraint).
 * - Atomic conditional UPDATE guarantees exactly-once consumption even under
 *   concurrent double-connect attempts across multiple server instances.
 */
export class WsTicketService {
  private readonly prisma: PrismaClient;
  private readonly authz: AuthorizationService;
  private readonly ticketTtlSeconds: number;

  constructor(deps: WsTicketServiceDeps) {
    this.prisma = deps.prisma;
    this.authz = deps.authz;
    this.ticketTtlSeconds = deps.ticketTtlSeconds;
  }

  async issueTicket(input: {
    userId: string;
    sessionId: string;
    boardId: string;
  }): Promise<CreateWsTicketResponse> {
    return this.issueTicketForPrincipal(
      {
        kind: "user",
        user: { id: input.userId, email: "", displayName: "" },
        sessionId: input.sessionId,
      },
      input.boardId,
    );
  }

  async issueTicketForPrincipal(
    principal: BoardPrincipal,
    boardId: string,
  ): Promise<CreateWsTicketResponse> {
    if (principal.kind === "user") {
      // Verify active session before issuing a ticket.
      const session = await this.prisma.userSession.findUnique({
        where: { id: principal.sessionId },
        select: { id: true, userId: true, revokedAt: true, expiresAt: true },
      });
      if (
        !session ||
        session.userId !== principal.user.id ||
        session.revokedAt !== null ||
        session.expiresAt.getTime() <= Date.now()
      ) {
        throw new UnauthorizedError("Session is no longer valid", "SESSION_INVALID");
      }
    }

    // Enforce live server-side board.read permission for both users and share links.
    const { board, decision } = await this.authz.requireBoardPrincipalPermission(
      principal,
      boardId,
      "board.read",
    );

    const isArchived = board.archivedAt !== null;
    const canEdit =
      !isArchived &&
      (decision.effectivePermissions.has("object.create") ||
        decision.effectivePermissions.has("object.update") ||
        decision.effectivePermissions.has("object.delete") ||
        decision.effectivePermissions.has("object.reorder"));

    const ticket = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(ticket);
    const expiresAt = new Date(Date.now() + this.ticketTtlSeconds * 1000);

    await this.prisma.webSocketTicket.create({
      data:
        principal.kind === "user"
          ? {
              tokenHash,
              userId: principal.user.id,
              sessionId: principal.sessionId,
              boardId,
              expiresAt,
            }
          : {
              tokenHash,
              shareLinkId: principal.shareLinkId,
              boardId,
              expiresAt,
            },
    });

    // Best-effort cleanup of stale expired/consumed tickets without blocking response.
    void this.prisma.webSocketTicket
      .deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: new Date(Date.now() - 5 * 60_000) } },
            { consumedAt: { lt: new Date(Date.now() - 5 * 60_000) } },
          ],
        },
      })
      .catch(() => {});

    return {
      ticket,
      expiresAt: expiresAt.toISOString(),
      expiresInSeconds: this.ticketTtlSeconds,
      wsPath: REALTIME_WS_PATH,
      boardId,
      canEdit,
    };
  }

  /**
   * Atomically validates and marks a WebSocket ticket as consumed.
   * Returns null if missing, expired, already consumed, wrong boardId, or
   * if the backing UserSession / ShareLink is no longer active.
   */
  async consumeTicket(ticket: string, boardId: string): Promise<TicketConsumptionResult | null> {
    if (!ticket || !boardId) {
      return null;
    }

    const tokenHash = hashOpaqueToken(ticket);
    const rows = await this.prisma.$queryRaw<ConsumedTicketRow[]>`
      UPDATE "ws_tickets"
      SET "consumedAt" = NOW()
      WHERE "tokenHash" = ${tokenHash}
        AND "boardId" = ${boardId}
        AND "consumedAt" IS NULL
        AND "expiresAt" > NOW()
      RETURNING "id", "userId", "sessionId", "shareLinkId", "boardId"
    `;

    const consumed = rows[0];
    if (!consumed) {
      return null;
    }

    const board = await this.prisma.board.findFirst({
      where: { id: consumed.boardId, deletedAt: null, workspace: { deletedAt: null } },
      select: { id: true, workspaceId: true, accessMode: true },
    });
    if (!board) {
      return null;
    }

    if (consumed.shareLinkId) {
      if (board.accessMode !== "INHERIT") {
        return null;
      }
      const shareLink = await this.prisma.shareLink.findFirst({
        where: {
          id: consumed.shareLinkId,
          boardId: consumed.boardId,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: { id: true },
      });
      if (!shareLink) {
        return null;
      }
      return {
        principalKind: "share_link",
        shareLinkId: shareLink.id,
        boardId: board.id,
        workspaceId: board.workspaceId,
      };
    }

    if (!consumed.userId || !consumed.sessionId) {
      return null;
    }

    const session = await this.prisma.userSession.findUnique({
      where: { id: consumed.sessionId },
      select: {
        id: true,
        userId: true,
        revokedAt: true,
        expiresAt: true,
        user: {
          select: {
            id: true,
            email: true,
            displayName: true,
          },
        },
      },
    });

    if (
      !session ||
      session.userId !== consumed.userId ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      return null;
    }

    return {
      principalKind: "user",
      user: session.user,
      sessionId: session.id,
      boardId: consumed.boardId,
      workspaceId: board.workspaceId,
    };
  }
}
