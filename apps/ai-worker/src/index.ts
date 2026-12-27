import {
  AI_CANCEL_CHANNEL,
  AI_JOB_NAMES,
  AI_JOB_TYPES_BY_NAME,
  AiCancelEventSchema,
  AiJobQueuePayloadSchema,
  AiPingJobPayloadSchema,
  AiReasoningEffortSchema,
  DEFAULT_AI_MAX_OUTPUT_TOKENS_CAP,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_QUEUE_NAME,
  DEFAULT_AI_REQUEST_TIMEOUT_MS,
  OpenAiStructuredProvider,
  executeAiJob,
  type AiProviderDiagnosticEvent,
} from "@mirro/ai";
import { createPrismaClient } from "@mirro/database";
import { Queue, UnrecoverableError, Worker, type Job } from "bullmq";
import dotenv from "dotenv";
import { Redis } from "ioredis";
import { resolve } from "node:path";
import { createPrismaAiJobPorts } from "./worker-ports.js";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
const queueName = process.env.AI_QUEUE_NAME ?? DEFAULT_AI_QUEUE_NAME;
const concurrency = Math.max(1, Number(process.env.AI_WORKER_CONCURRENCY ?? 2));
const model = process.env.OPENAI_MODEL ?? DEFAULT_AI_MODEL;
const baseURL = process.env.OPENAI_BASE_URL?.trim() || undefined;
const timeoutMs = Number(process.env.AI_REQUEST_TIMEOUT_MS ?? DEFAULT_AI_REQUEST_TIMEOUT_MS);
const maxOutputTokensCap = Number(
  process.env.AI_MAX_OUTPUT_TOKENS_CAP ?? DEFAULT_AI_MAX_OUTPUT_TOKENS_CAP,
);
const parsedReasoningEffort = process.env.AI_REASONING_EFFORT?.trim()
  ? AiReasoningEffortSchema.safeParse(process.env.AI_REASONING_EFFORT.trim().toLowerCase())
  : null;
if (parsedReasoningEffort && !parsedReasoningEffort.success) {
  console.warn(
    `[ai-worker] Ignoring invalid AI_REASONING_EFFORT="${process.env.AI_REASONING_EFFORT}". Expected: minimal | low | medium | high.`,
  );
}
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error("[ai-worker] DATABASE_URL is required to run the AI worker.");
  process.exit(1);
}

function formatDiagnostic(event: AiProviderDiagnosticEvent): string {
  return JSON.stringify(event);
}

const prisma = createPrismaClient(databaseUrl);
const ports = createPrismaAiJobPorts(prisma);
const provider = new OpenAiStructuredProvider({
  apiKey: process.env.OPENAI_API_KEY,
  baseURL,
  model,
  timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_AI_REQUEST_TIMEOUT_MS,
  maxOutputTokensCap:
    Number.isFinite(maxOutputTokensCap) && maxOutputTokensCap > 0
      ? maxOutputTokensCap
      : DEFAULT_AI_MAX_OUTPUT_TOKENS_CAP,
  ...(parsedReasoningEffort?.success ? { reasoningEffort: parsedReasoningEffort.data } : {}),
  onDiagnostic: (event) => {
    if (event.phase === "failed" || event.phase === "truncated") {
      console.warn(`[ai-worker] diagnostic ${formatDiagnostic(event)}`);
    } else if (event.phase === "fallback" || event.phase === "repair") {
      console.info(`[ai-worker] diagnostic ${formatDiagnostic(event)}`);
    }
  },
});

const connection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
});

const cancelSubscriber = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
});

const activeAbortControllers = new Map<string, AbortController>();

connection.on("error", (err: Error) => {
  console.error("[ai-worker] Redis connection error:", err.message);
});

cancelSubscriber.on("error", (err: Error) => {
  console.error("[ai-worker] Redis cancel subscriber error:", err.message);
});

cancelSubscriber.on("message", (channel: string, raw: string) => {
  if (channel !== AI_CANCEL_CHANNEL) {
    return;
  }
  try {
    const parsed = AiCancelEventSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return;
    }
    const controller = activeAbortControllers.get(parsed.data.jobId);
    if (controller) {
      console.log(`[ai-worker] Aborting in-flight job ${parsed.data.jobId} due to cancellation`);
      controller.abort();
    }
  } catch {
    console.warn("[ai-worker] Failed to parse cancellation pub/sub message");
  }
});

await cancelSubscriber.subscribe(AI_CANCEL_CHANNEL);

const queue = new Queue(queueName, { connection });

const worker = new Worker(
  queueName,
  async (job: Job) => {
    if (job.name === AI_JOB_NAMES.ping) {
      const payload = AiPingJobPayloadSchema.parse(job.data);
      console.log(`[ai-worker] Processed ${AI_JOB_NAMES.ping} job ${job.id}: ${payload.message}`);
      return {
        ok: true,
        echo: payload.message,
        processedAt: new Date().toISOString(),
      };
    }

    const mappedType = AI_JOB_TYPES_BY_NAME[job.name];
    if (!mappedType) {
      throw new UnrecoverableError(`Unsupported job type: ${job.name}`);
    }

    const parsedPayload = AiJobQueuePayloadSchema.safeParse(job.data);
    if (!parsedPayload.success) {
      throw new UnrecoverableError("Invalid AI job queue payload");
    }

    const { aiJobId } = parsedPayload.data;
    const controller = new AbortController();
    activeAbortControllers.set(aiJobId, controller);

    try {
      const outcome = await executeAiJob({
        jobId: aiJobId,
        provider,
        ports,
        signal: controller.signal,
      });

      if (outcome.status === "retry") {
        // Rethrow standard Error so BullMQ applies configured exponential backoff retries.
        throw new Error(`Retryable AI failure: ${outcome.errorCode}`);
      }

      if (outcome.status === "failed") {
        throw new UnrecoverableError(`AI job failed: ${outcome.errorCode}`);
      }

      return outcome;
    } finally {
      activeAbortControllers.delete(aiJobId);
    }
  },
  {
    connection,
    concurrency,
  },
);

worker.on("ready", () => {
  let baseOrigin = "https://api.openai.com";
  if (baseURL) {
    try {
      baseOrigin = new URL(baseURL).origin;
    } catch {
      baseOrigin = "custom-base-url";
    }
  }
  console.log(
    `[ai-worker] Listening on queue "${queueName}" (concurrency=${concurrency}, model=${model}, provider=${baseOrigin}, apiKeyConfigured=${Boolean(process.env.OPENAI_API_KEY?.trim())})`,
  );
});

worker.on("failed", (job, err) => {
  console.error(`[ai-worker] Job ${job?.id ?? "unknown"} failed:`, err.message);
});

worker.on("error", (err: Error) => {
  console.error("[ai-worker] Worker error:", err.message);
});

if (process.env.AI_ENQUEUE_STARTUP_PING === "true") {
  queue
    .add(AI_JOB_NAMES.ping, {
      message: "worker startup ping",
      requestedAt: new Date().toISOString(),
    })
    .then((job) => {
      console.log(`[ai-worker] Enqueued startup ping job ${job.id}`);
    })
    .catch((err: unknown) => {
      console.error("[ai-worker] Failed to enqueue startup ping job:", err);
    });
}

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

  for (const controller of activeAbortControllers.values()) {
    controller.abort();
  }
  await Promise.allSettled([
    worker.close(),
    queue.close(),
    cancelSubscriber.unsubscribe(AI_CANCEL_CHANNEL),
  ]);
  cancelSubscriber.disconnect();
  connection.disconnect();
  await prisma.$disconnect().catch(() => {});
  clearTimeout(forceTimer);
  process.exit(exitCode);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("unhandledRejection", (reason) => {
  console.error("[ai-worker] Unhandled rejection:", reason instanceof Error ? reason.message : String(reason));
});
process.on("uncaughtException", (err) => {
  console.error("[ai-worker] Uncaught exception:", err.message);
  void shutdown("uncaughtException", 1);
});
