import {
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  signAccessToken,
} from "@mirro/auth";
import type { PrismaClient } from "@mirro/database";
import type { EvalSessionResponse, WorkspaceRole } from "@mirro/shared";
import { randomUUID } from "node:crypto";
import type { ApiConfig } from "../config/env.js";
import type { BoardDocumentService } from "./board-document.service.js";

export interface EvalServiceDeps {
  prisma: PrismaClient;
  config: ApiConfig;
  boardDocumentService: BoardDocumentService;
}

const EVAL_ROLES: ReadonlyArray<{ key: "owner" | "editor" | "commenter" | "viewer"; role: WorkspaceRole }> = [
  { key: "owner", role: "OWNER" },
  { key: "editor", role: "EDITOR" },
  { key: "commenter", role: "COMMENTER" },
  { key: "viewer", role: "VIEWER" },
];

/**
 * Provisions an isolated evaluation session using real workspaces, boards,
 * users, memberships, DB sessions, and signed JWT access tokens — zero shortcuts.
 */
export class EvalService {
  private readonly prisma: PrismaClient;
  private readonly config: ApiConfig;
  private readonly boardDocumentService: BoardDocumentService;

  constructor(deps: EvalServiceDeps) {
    this.prisma = deps.prisma;
    this.config = deps.config;
    this.boardDocumentService = deps.boardDocumentService;
  }

  async createEvalSession(): Promise<EvalSessionResponse> {
    const runId = randomUUID();
    const roleCodes = EVAL_ROLES.map((entry) => entry.role);

    const roleRecords = await this.prisma.role.findMany({
      where: {
        scope: "WORKSPACE",
        code: { in: roleCodes },
      },
      select: { id: true, code: true },
    });

    const roleIdByCode = new Map(roleRecords.map((record) => [record.code, record.id]));
    for (const code of roleCodes) {
      if (!roleIdByCode.has(code)) {
        throw new Error(`System role WORKSPACE:${code} is missing. Run database seed.`);
      }
    }

    const passwordHash = await hashPassword(generateOpaqueToken(24));
    const refreshExpiresAt = new Date(
      Date.now() + this.config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
    );

    const created = await this.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({
        data: {
          name: `Eval Workspace ${runId.slice(0, 8)}`,
          slug: `eval-${runId}`,
        },
        select: { id: true },
      });

      const identities: Array<{
        key: "owner" | "editor" | "commenter" | "viewer";
        userId: string;
        sessionId: string;
      }> = [];

      for (const entry of EVAL_ROLES) {
        const user = await tx.user.create({
          data: {
            email: `eval-${runId}-${entry.key}@eval.mirro.local`,
            displayName: `Eval ${entry.key}`,
            passwordHash,
          },
          select: { id: true },
        });

        const membership = await tx.workspaceMembership.create({
          data: {
            workspaceId: workspace.id,
            userId: user.id,
            invitedById: user.id,
          },
          select: { id: true },
        });

        await tx.workspaceMembershipRole.create({
          data: {
            workspaceMembershipId: membership.id,
            roleId: roleIdByCode.get(entry.role)!,
            roleScope: "WORKSPACE",
            assignedById: user.id,
          },
        });

        const session = await tx.userSession.create({
          data: {
            userId: user.id,
            familyId: randomUUID(),
            tokenHash: hashOpaqueToken(generateOpaqueToken()),
            expiresAt: refreshExpiresAt,
            lastUsedAt: new Date(),
            userAgent: "mirro-eval-api",
          },
          select: { id: true },
        });

        identities.push({ key: entry.key, userId: user.id, sessionId: session.id });
      }

      const ownerIdentity = identities.find((item) => item.key === "owner")!;
      await tx.workspace.update({
        where: { id: workspace.id },
        data: { createdById: ownerIdentity.userId },
      });

      const board = await tx.board.create({
        data: {
          workspaceId: workspace.id,
          title: "Eval Board",
          accessMode: "INHERIT",
          createdById: ownerIdentity.userId,
        },
        select: { id: true },
      });

      await this.boardDocumentService.initializeForBoard(board.id, ownerIdentity.userId, tx);

      return { boardId: board.id, identities };
    });

    const tokens = {} as Record<"owner" | "editor" | "commenter" | "viewer", string>;
    for (const identity of created.identities) {
      const signed = await signAccessToken({
        userId: identity.userId,
        sessionId: identity.sessionId,
        secret: this.config.jwtSecret,
        expiresInSeconds: this.config.accessTokenTtlSeconds,
        issuer: this.config.jwtIssuer,
        audience: this.config.jwtAudience,
      });
      tokens[identity.key] = signed.token;
    }

    return {
      board_id: created.boardId,
      owner_token: tokens.owner,
      editor_token: tokens.editor,
      commenter_token: tokens.commenter,
      viewer_token: tokens.viewer,
    };
  }
}
