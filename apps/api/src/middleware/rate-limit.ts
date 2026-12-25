import rateLimit from "express-rate-limit";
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
