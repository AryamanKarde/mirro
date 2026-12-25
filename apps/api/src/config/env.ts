import { assertStrongJwtSecret } from "@mirro/auth";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REDIS_URL: z.string().optional(),
  AUTH_TOKEN_SECRET: z.string().min(1),
  JWT_ISSUER: z.string().min(1).default("mirro"),
  JWT_AUDIENCE: z.string().min(1).default("mirro-api"),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  REFRESH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(60),
  ENABLE_EVAL_API: z.string().optional(),
  WS_TICKET_TTL_SECONDS: z.coerce.number().int().min(1).max(300).default(30),
  WS_MAX_CONNECTIONS_PER_USER_PER_BOARD: z.coerce.number().int().positive().default(20),
  WS_MAX_CONNECTIONS_PER_BOARD: z.coerce.number().int().positive().default(200),
  WS_MAX_PAYLOAD_BYTES: z.coerce.number().int().positive().default(1024 * 1024),
  WS_ALLOW_MISSING_ORIGIN: z.string().optional(),
  WS_COMPACTION_INTERVAL_MS: z.coerce.number().int().nonnegative().default(60_000),
  AI_QUEUE_NAME: z.string().min(1).default("mirro-ai-jobs"),
  AI_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  AI_RATE_LIMIT_MAX_PER_USER: z.coerce.number().int().positive().default(10),
  AI_RATE_LIMIT_MAX_PER_BOARD: z.coerce.number().int().positive().default(30),
  AI_MAX_ACTIVE_JOBS_PER_USER_BOARD: z.coerce.number().int().positive().default(3),
  AI_JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(3),
  AI_JOB_BACKOFF_DELAY_MS: z.coerce.number().int().min(100).max(30_000).default(1500),
});

export interface ApiConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  corsOrigin: string;
  allowedOrigins: string[];
  databaseUrl: string;
  redisUrl: string | undefined;
  jwtSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlDays: number;
  authRateLimitWindowMs: number;
  authRateLimitMax: number;
  refreshRateLimitMax: number;
  cookieSecure: boolean;
  enableEvalApi: boolean;
  wsTicketTtlSeconds: number;
  wsMaxConnectionsPerUserPerBoard: number;
  wsMaxConnectionsPerBoard: number;
  wsMaxPayloadBytes: number;
  wsAllowMissingOrigin: boolean;
  wsCompactionIntervalMs: number;
  aiQueueName: string;
  aiRateLimitWindowMs: number;
  aiRateLimitMaxPerUser: number;
  aiRateLimitMaxPerBoard: number;
  aiMaxActiveJobsPerUserBoard: number;
  aiJobMaxAttempts: number;
  aiJobBackoffDelayMs: number;
}

function parseOrigins(corsOrigin: string): string[] {
  return corsOrigin
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = EnvSchema.parse(env);
  const jwtSecret = assertStrongJwtSecret(parsed.AUTH_TOKEN_SECRET, parsed.NODE_ENV);
  const allowedOrigins = parseOrigins(parsed.CORS_ORIGIN);
  const redisUrl = parsed.REDIS_URL?.trim() ? parsed.REDIS_URL.trim() : undefined;
  const allowMissingOrigin =
    parsed.WS_ALLOW_MISSING_ORIGIN !== undefined
      ? parsed.WS_ALLOW_MISSING_ORIGIN === "true"
      : parsed.NODE_ENV !== "production";

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.API_PORT,
    corsOrigin: parsed.CORS_ORIGIN,
    allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : ["http://localhost:5173"],
    databaseUrl: parsed.DATABASE_URL,
    redisUrl,
    jwtSecret,
    jwtIssuer: parsed.JWT_ISSUER,
    jwtAudience: parsed.JWT_AUDIENCE,
    accessTokenTtlSeconds: parsed.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlDays: parsed.REFRESH_TOKEN_TTL_DAYS,
    authRateLimitWindowMs: parsed.AUTH_RATE_LIMIT_WINDOW_MS,
    authRateLimitMax: parsed.AUTH_RATE_LIMIT_MAX,
    refreshRateLimitMax: parsed.REFRESH_RATE_LIMIT_MAX,
    cookieSecure: parsed.NODE_ENV === "production",
    enableEvalApi: parsed.ENABLE_EVAL_API === "true",
    wsTicketTtlSeconds: parsed.WS_TICKET_TTL_SECONDS,
    wsMaxConnectionsPerUserPerBoard: parsed.WS_MAX_CONNECTIONS_PER_USER_PER_BOARD,
    wsMaxConnectionsPerBoard: parsed.WS_MAX_CONNECTIONS_PER_BOARD,
    wsMaxPayloadBytes: parsed.WS_MAX_PAYLOAD_BYTES,
    wsAllowMissingOrigin: allowMissingOrigin,
    wsCompactionIntervalMs: parsed.WS_COMPACTION_INTERVAL_MS,
    aiQueueName: parsed.AI_QUEUE_NAME,
    aiRateLimitWindowMs: parsed.AI_RATE_LIMIT_WINDOW_MS,
    aiRateLimitMaxPerUser: parsed.AI_RATE_LIMIT_MAX_PER_USER,
    aiRateLimitMaxPerBoard: parsed.AI_RATE_LIMIT_MAX_PER_BOARD,
    aiMaxActiveJobsPerUserBoard: parsed.AI_MAX_ACTIVE_JOBS_PER_USER_BOARD,
    aiJobMaxAttempts: parsed.AI_JOB_MAX_ATTEMPTS,
    aiJobBackoffDelayMs: parsed.AI_JOB_BACKOFF_DELAY_MS,
  };
}
