import {
  extractBearerToken,
  verifyAccessToken,
  verifyShareLinkToken,
  type BoardPrincipal,
} from "@mirro/auth";
import type { PrismaClient } from "@mirro/database";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ApiConfig } from "../config/env.js";
import { ForbiddenError, UnauthorizedError } from "../lib/errors.js";

export interface RequireAuthDeps {
  prisma: PrismaClient;
  config: ApiConfig;
}

/**
 * Verifies the Bearer JWT signature/claims AND checks the live server-side
 * UserSession record so logout, revocation, or reuse detection immediately
 * invalidates even unexpired access tokens.
 * Rejects share-link guest tokens so they can never hit user-only endpoints.
 */
export function createRequireAuth({ prisma, config }: RequireAuthDeps): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        throw new UnauthorizedError("Missing bearer token", "MISSING_TOKEN");
      }

      let claims;
      try {
        claims = await verifyAccessToken(token, {
          secret: config.jwtSecret,
          issuer: config.jwtIssuer,
          audience: config.jwtAudience,
        });
      } catch {
        throw new UnauthorizedError("Invalid or expired access token", "INVALID_TOKEN");
      }

      const session = await prisma.userSession.findUnique({
        where: { id: claims.sid },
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
        session.userId !== claims.sub ||
        session.revokedAt !== null ||
        session.expiresAt.getTime() <= Date.now()
      ) {
        throw new UnauthorizedError("Session is expired or revoked", "SESSION_INVALID");
      }

      req.auth = {
        user: session.user,
        sessionId: session.id,
      };
      req.boardPrincipal = {
        kind: "user",
        user: session.user,
        sessionId: session.id,
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Accepts EITHER an authenticated user access token OR a board-scoped anonymous
 * share-link JWT (verifying route `:boardId` match and live DB validity on every request).
 */
export function createRequireBoardPrincipal({ prisma, config }: RequireAuthDeps): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        throw new UnauthorizedError("Missing bearer token", "MISSING_TOKEN");
      }

      // 1. Try normal user access token first.
      try {
        const claims = await verifyAccessToken(token, {
          secret: config.jwtSecret,
          issuer: config.jwtIssuer,
          audience: config.jwtAudience,
        });

        const session = await prisma.userSession.findUnique({
          where: { id: claims.sid },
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
          session.userId !== claims.sub ||
          session.revokedAt !== null ||
          session.expiresAt.getTime() <= Date.now()
        ) {
          throw new UnauthorizedError("Session is expired or revoked", "SESSION_INVALID");
        }

        req.auth = { user: session.user, sessionId: session.id };
        req.boardPrincipal = { kind: "user", user: session.user, sessionId: session.id };
        next();
        return;
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          throw err;
        }
      }

      // 2. Otherwise verify a board-scoped anonymous share-link JWT.
      let shareClaims;
      try {
        shareClaims = await verifyShareLinkToken(token, {
          secret: config.jwtSecret,
          issuer: config.jwtIssuer,
          audience: config.jwtAudience,
        });
      } catch {
        throw new UnauthorizedError("Invalid or expired access token", "INVALID_TOKEN");
      }

      const routeBoardId = typeof req.params.boardId === "string" ? req.params.boardId : "";
      if (!routeBoardId || shareClaims.bid !== routeBoardId) {
        throw new ForbiddenError(
          "Share link token is not valid for this board",
          "SHARE_LINK_SCOPE_MISMATCH",
        );
      }

      const shareLink = await prisma.shareLink.findUnique({
        where: { id: shareClaims.slid },
        select: {
          id: true,
          boardId: true,
          revokedAt: true,
          expiresAt: true,
          board: {
            select: {
              id: true,
              deletedAt: true,
              accessMode: true,
              workspace: { select: { deletedAt: true } },
            },
          },
        },
      });

      if (
        !shareLink ||
        shareLink.boardId !== shareClaims.bid ||
        shareLink.board.deletedAt !== null ||
        shareLink.board.workspace.deletedAt !== null
      ) {
        throw new ForbiddenError("Share link is no longer valid", "SHARE_LINK_INVALID");
      }

      if (shareLink.revokedAt !== null) {
        throw new ForbiddenError("Share link has been revoked", "SHARE_LINK_REVOKED");
      }

      if (shareLink.expiresAt && shareLink.expiresAt.getTime() <= Date.now()) {
        throw new ForbiddenError("Share link has expired", "SHARE_LINK_EXPIRED");
      }

      if (shareLink.board.accessMode !== "INHERIT") {
        throw new ForbiddenError(
          "Share links cannot bypass restricted board access",
          "RESTRICTED_BOARD_NO_GRANT",
        );
      }

      req.boardPrincipal = {
        kind: "share_link",
        shareLinkId: shareLink.id,
        boardId: shareLink.boardId,
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function getAuthenticatedContext(req: Request): NonNullable<Request["auth"]> {
  if (!req.auth) {
    throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
  }
  return req.auth;
}

export function getBoardPrincipal(req: Request): BoardPrincipal {
  if (req.boardPrincipal) {
    return req.boardPrincipal;
  }
  if (req.auth) {
    return {
      kind: "user",
      user: req.auth.user,
      sessionId: req.auth.sessionId,
    };
  }
  throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
}
