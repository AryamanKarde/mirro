import {
  LoginRequestSchema,
  RefreshRequestSchema,
  RegisterRequestSchema,
  UpdateProfileRequestSchema,
} from "@mirro/shared";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import type { ApiConfig } from "../config/env.js";
import { UnauthorizedError } from "../lib/errors.js";
import { getAuthenticatedContext } from "../middleware/auth.js";
import { validateRequest } from "../middleware/validate.js";
import type { AuthService } from "../services/auth.service.js";

const REFRESH_COOKIE_NAME = "mirro_refresh_token";

const SessionParamsSchema = z.object({
  sessionId: z.string().min(1),
});

function extractClientMeta(req: Request) {
  return {
    userAgent: req.get("user-agent") ?? null,
    ipAddress: req.ip ?? null,
  };
}

function getRefreshCookieOptions(config: ApiConfig) {
  return {
    httpOnly: true,
    // Cross-site deployments (e.g., frontend on *.vercel.app and API on *.onrender.com)
    // will not send SameSite=Lax cookies on POST /api/auth/refresh. Use SameSite=None
    // with Secure=true in production, and keep Lax for local HTTP development/tests.
    sameSite: config.cookieSecure ? ("none" as const) : ("lax" as const),
    secure: config.cookieSecure,
    path: "/api/auth",
  };
}

function setRefreshCookie(res: Response, token: string, config: ApiConfig): void {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    ...getRefreshCookieOptions(config),
    maxAge: config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(res: Response, config: ApiConfig): void {
  res.clearCookie(REFRESH_COOKIE_NAME, getRefreshCookieOptions(config));
}

function readRefreshTokenFromRequest(req: Request): string | null {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const fromCookie = cookies?.[REFRESH_COOKIE_NAME];
  if (typeof fromCookie === "string" && fromCookie.length > 0) {
    return fromCookie;
  }

  const body = req.body as { refreshToken?: unknown } | undefined;
  if (body && typeof body.refreshToken === "string" && body.refreshToken.length > 0) {
    return body.refreshToken;
  }

  return null;
}

export interface AuthRouterDeps {
  authService: AuthService;
  config: ApiConfig;
  requireAuth: RequestHandler;
  credentialsLimiter: RequestHandler;
  refreshLimiter: RequestHandler;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const { authService, config, requireAuth, credentialsLimiter, refreshLimiter } = deps;

  router.post(
    "/register",
    credentialsLimiter,
    validateRequest({ body: RegisterRequestSchema }),
    async (req, res, next) => {
      try {
        const result = await authService.register(req.body, extractClientMeta(req));
        setRefreshCookie(res, result.refreshToken, config);
        res.status(201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/login",
    credentialsLimiter,
    validateRequest({ body: LoginRequestSchema }),
    async (req, res, next) => {
      try {
        const result = await authService.login(req.body, extractClientMeta(req));
        setRefreshCookie(res, result.refreshToken, config);
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/refresh",
    refreshLimiter,
    validateRequest({ body: RefreshRequestSchema }),
    async (req, res, next) => {
      try {
        const token = readRefreshTokenFromRequest(req);
        if (!token) {
          throw new UnauthorizedError("Missing refresh token", "MISSING_REFRESH_TOKEN");
        }
        const result = await authService.refresh(token, extractClientMeta(req));
        setRefreshCookie(res, result.refreshToken, config);
        res.status(200).json(result);
      } catch (error) {
        clearRefreshCookie(res, config);
        next(error);
      }
    },
  );

  router.post("/logout", async (req, res, next) => {
    try {
      const refreshToken = readRefreshTokenFromRequest(req);
      if (req.headers.authorization && !req.auth) {
        await new Promise<void>((resolve) => {
          requireAuth(req, res, () => {
            // Fall back to revoking by refresh token if bearer token is already expired.
            resolve();
          });
        });
      }

      const auth = req.auth;
      if (auth) {
        await authService.logoutBySessionId(auth.user.id, auth.sessionId);
      } else if (refreshToken) {
        await authService.logoutByRefreshToken(refreshToken);
      }

      clearRefreshCookie(res, config);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.post("/logout-all", requireAuth, async (req, res, next) => {
    try {
      const auth = getAuthenticatedContext(req);
      const revokedCount = await authService.logoutAll(auth.user.id);
      clearRefreshCookie(res, config);
      res.status(200).json({ revokedCount });
    } catch (error) {
      next(error);
    }
  });

  router.get("/me", requireAuth, async (req, res, next) => {
    try {
      const auth = getAuthenticatedContext(req);
      const user = await authService.getProfile(auth.user.id);
      res.status(200).json({ user });
    } catch (error) {
      next(error);
    }
  });

  router.patch(
    "/me",
    requireAuth,
    validateRequest({ body: UpdateProfileRequestSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const user = await authService.updateProfile(auth.user.id, req.body);
        res.status(200).json({ user });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get("/sessions", requireAuth, async (req, res, next) => {
    try {
      const auth = getAuthenticatedContext(req);
      const sessions = await authService.listSessions(auth.user.id, auth.sessionId);
      res.status(200).json({ sessions });
    } catch (error) {
      next(error);
    }
  });

  router.delete(
    "/sessions/:sessionId",
    requireAuth,
    validateRequest({ params: SessionParamsSchema }),
    async (req, res, next) => {
      try {
        const auth = getAuthenticatedContext(req);
        const sessionId = String(req.params.sessionId);
        await authService.revokeSession(auth.user.id, sessionId);
        if (sessionId === auth.sessionId) {
          clearRefreshCookie(res, config);
        }
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
