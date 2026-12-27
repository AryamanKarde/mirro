import dotenv from "dotenv";
import { resolve } from "node:path";
import { startAiWorker } from "./worker.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("[ai-worker] DATABASE_URL is required to run the AI worker.");
  process.exit(1);
}

const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
const rawConcurrency = process.env.AI_WORKER_CONCURRENCY;
const rawTimeoutMs = process.env.AI_REQUEST_TIMEOUT_MS;
const rawMaxTokensCap = process.env.AI_MAX_OUTPUT_TOKENS_CAP;

const handle = await startAiWorker({
  redisUrl,
  databaseUrl,
  ...(process.env.AI_QUEUE_NAME !== undefined ? { queueName: process.env.AI_QUEUE_NAME } : {}),
  ...(rawConcurrency !== undefined ? { concurrency: Number(rawConcurrency) } : {}),
  ...(process.env.OPENAI_API_KEY !== undefined ? { openAiApiKey: process.env.OPENAI_API_KEY } : {}),
  ...(process.env.OPENAI_BASE_URL !== undefined ? { openAiBaseUrl: process.env.OPENAI_BASE_URL } : {}),
  ...(process.env.OPENAI_MODEL !== undefined ? { model: process.env.OPENAI_MODEL } : {}),
  ...(rawTimeoutMs !== undefined ? { timeoutMs: Number(rawTimeoutMs) } : {}),
  ...(rawMaxTokensCap !== undefined ? { maxOutputTokensCap: Number(rawMaxTokensCap) } : {}),
  ...(process.env.AI_REASONING_EFFORT !== undefined
    ? { reasoningEffort: process.env.AI_REASONING_EFFORT }
    : {}),
  enqueueStartupPing: process.env.AI_ENQUEUE_STARTUP_PING === "true",
});

const SHUTDOWN_TIMEOUT_MS = Math.max(2000, Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 15_000));
let shuttingDown = false;
async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[ai-worker] Received ${signal}, shutting down...`);
  const forceTimer = setTimeout(() => {
    console.error("[ai-worker] Graceful shutdown timed out, forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceTimer.unref();

  try {
    await handle.close();
  } catch (err) {
    console.error(
      "[ai-worker] Error during shutdown:",
      err instanceof Error ? err.message : String(err),
    );
    exitCode = 1;
  } finally {
    clearTimeout(forceTimer);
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
  console.error(
    "[ai-worker] Unhandled rejection:",
    reason instanceof Error ? reason.message : String(reason),
  );
});
process.on("uncaughtException", (err) => {
  console.error("[ai-worker] Uncaught exception:", err.message);
  void shutdown("uncaughtException", 1);
});
