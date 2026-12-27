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
