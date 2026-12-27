import { startAiWorker, type AiWorkerHandle } from "@mirro/ai-worker";
import { createPrismaClient } from "@mirro/database";
import dotenv from "dotenv";
import { resolve } from "node:path";
import { loadApiConfig } from "./config/env.js";
import { createLogger } from "./lib/logger.js";
import { createMirroServer } from "./server.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const config = loadApiConfig();
const logger = createLogger({ level: config.logLevel, service: "api" });
// Create PrismaClient AFTER dotenv loads DATABASE_URL (ESM imports are hoisted).
const prisma = createPrismaClient(config.databaseUrl);

const mirroServer = await createMirroServer({ prisma, config, logger });
const port = await mirroServer.start(config.port);

logger.info(
  `[api] Mirro server listening on http://localhost:${port} (REST /api, health /health, ready /ready, WS /ws)`,
  { env: config.nodeEnv, port },
);

let shuttingDown = false;
let embeddedWorker: AiWorkerHandle | null = null;

if (config.embedAiWorker) {
  if (!config.redisUrl) {
    logger.warn("[api] EMBED_AI_WORKER=true ignored because REDIS_URL is not configured");
  } else {
    const rawConcurrency = process.env.AI_WORKER_CONCURRENCY;
    const rawTimeoutMs = process.env.AI_REQUEST_TIMEOUT_MS;
    const rawMaxTokensCap = process.env.AI_MAX_OUTPUT_TOKENS_CAP;
    void startAiWorker({
      redisUrl: config.redisUrl,
      prisma,
      queueName: config.aiQueueName,
      ...(rawConcurrency !== undefined ? { concurrency: Number(rawConcurrency) } : {}),
      ...(process.env.OPENAI_API_KEY !== undefined
        ? { openAiApiKey: process.env.OPENAI_API_KEY }
        : {}),
      ...(process.env.OPENAI_BASE_URL !== undefined
        ? { openAiBaseUrl: process.env.OPENAI_BASE_URL }
        : {}),
      ...(process.env.OPENAI_MODEL !== undefined ? { model: process.env.OPENAI_MODEL } : {}),
      ...(rawTimeoutMs !== undefined ? { timeoutMs: Number(rawTimeoutMs) } : {}),
      ...(rawMaxTokensCap !== undefined ? { maxOutputTokensCap: Number(rawMaxTokensCap) } : {}),
      ...(process.env.AI_REASONING_EFFORT !== undefined
        ? { reasoningEffort: process.env.AI_REASONING_EFFORT }
        : {}),
      enqueueStartupPing: process.env.AI_ENQUEUE_STARTUP_PING === "true",
      logger: {
        info: (msg) => logger.info(msg),
        warn: (msg) => logger.warn(msg),
        error: (msg, ...args) =>
          logger.error(msg, args.length > 0 ? { detail: String(args[0]) } : undefined),
      },
    })
      .then((handle) => {
        if (shuttingDown) {
          return handle.close();
        }
        embeddedWorker = handle;
        logger.info("[api] Embedded AI worker started");
        return undefined;
      })
      .catch((err: unknown) => {
        logger.error("[api] Failed to start embedded AI worker", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }
}

async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info(`[api] Received ${signal}, draining and shutting down...`);
  const forceExitTimer = setTimeout(() => {
    logger.error("[api] Graceful shutdown timed out, forcing exit");
    process.exit(1);
  }, config.shutdownTimeoutMs);
  forceExitTimer.unref();

  try {
    if (embeddedWorker) {
      await embeddedWorker.close();
    }
    await mirroServer.close();
  } catch (err) {
    logger.error("[api] Error closing server resources", {
      error: err instanceof Error ? err.message : String(err),
    });
    exitCode = 1;
  } finally {
    await prisma.$disconnect().catch((err: unknown) => {
      logger.error("[api] Error disconnecting Prisma", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    clearTimeout(forceExitTimer);
    process.exit(exitCode);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("unhandledRejection", (reason) => {
  logger.error("[api] Unhandled promise rejection", {
    error: reason instanceof Error ? reason.message : String(reason),
  });
});
process.on("uncaughtException", (err) => {
  logger.error("[api] Uncaught exception", { error: err.message });
  void shutdown("uncaughtException", 1);
});
