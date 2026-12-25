import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { ApiConfig } from "../config/env.js";

function createJsonRateLimitHandler(message: string) {
  return (_req: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }) => {
    res.status(429).json({
      error: {
        code: "RATE_LIMITED",
        message,
      },
    });
  };
}

export function createAuthRateLimiters(config: ApiConfig) {
  const credentialsLimiter = rateLimit({
    windowMs: config.authRateLimitWindowMs,
    max: config.authRateLimitMax,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: createJsonRateLimitHandler(
      "Too many authentication attempts. Please try again later.",
    ),
  });

  const refreshLimiter = rateLimit({
    windowMs: config.authRateLimitWindowMs,
    max: config.refreshRateLimitMax,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: createJsonRateLimitHandler("Too many token refresh attempts. Please try again later."),
  });

  return {
    credentialsLimiter,
    refreshLimiter,
  };
}

export function createAiRateLimiters(config: ApiConfig) {
  const perUserLimiter = rateLimit({
    windowMs: config.aiRateLimitWindowMs,
    max: config.aiRateLimitMaxPerUser,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
      const userId = req.auth?.user.id;
      return userId ? `ai-user:${userId}` : `ai-ip:${ipKeyGenerator(req.ip ?? "127.0.0.1")}`;
    },
    handler: createJsonRateLimitHandler(
      "Too many AI requests. Please wait a moment before starting another job.",
    ),
  });

  const perBoardLimiter = rateLimit({
    windowMs: config.aiRateLimitWindowMs,
    max: config.aiRateLimitMaxPerBoard,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req: Request) => `ai-board:${String(req.params.boardId ?? "unknown")}`,
    handler: createJsonRateLimitHandler(
      "This board has reached its AI request limit. Please try again shortly.",
    ),
  });

  return {
    perUserLimiter,
    perBoardLimiter,
  };
}

export function createApiRateLimiters(config: ApiConfig) {
  const generalApiLimiter = rateLimit({
    windowMs: config.apiRateLimitWindowMs,
    max: config.apiRateLimitMax,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req: Request) => req.path === "/health" || req.path === "/ready" || req.path === "/metrics",
    handler: createJsonRateLimitHandler("Too many API requests. Please slow down and try again."),
  });

  const wsTicketLimiter = rateLimit({
    windowMs: 60_000,
    max: config.wsTicketRateLimitMax,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
      const userId = req.auth?.user.id;
      return userId ? `ws-ticket:${userId}` : `ws-ticket-ip:${ipKeyGenerator(req.ip ?? "127.0.0.1")}`;
    },
    handler: createJsonRateLimitHandler(
      "Too many realtime connection requests. Please wait a moment and retry.",
    ),
  });

  return {
    generalApiLimiter,
    wsTicketLimiter,
  };
}
