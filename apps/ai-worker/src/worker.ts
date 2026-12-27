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
import { createPrismaClient, type PrismaClient } from "@mirro/database";
import { Queue, UnrecoverableError, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { createPrismaAiJobPorts } from "./worker-ports.js";

export interface AiWorkerLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, ...args: unknown[]): void;
}

export interface StartAiWorkerOptions {
  redisUrl: string;
  /** Reuse caller's PrismaClient when embedded; otherwise created and owned internally. */
  prisma?: PrismaClient;
  databaseUrl?: string;
  queueName?: string;
  concurrency?: number;
  openAiApiKey?: string;
  openAiBaseUrl?: string;
  model?: string;
  timeoutMs?: number;
  maxOutputTokensCap?: number;
  reasoningEffort?: string;
  enqueueStartupPing?: boolean;
  logger?: AiWorkerLogger;
}

export interface AiWorkerHandle {
  readonly worker: Worker;
  readonly queue: Queue;
  close(): Promise<void>;
}

function formatDiagnostic(event: AiProviderDiagnosticEvent): string {
  return JSON.stringify(event);
}

/**
 * Starts the BullMQ AI worker without registering process signal handlers or
 * loading `.env`, so it can run standalone (`index.ts`) or embedded inside
 * `@mirro/api` behind `EMBED_AI_WORKER=true`.
 */
export async function startAiWorker(options: StartAiWorkerOptions): Promise<AiWorkerHandle> {
  const logger: AiWorkerLogger = options.logger ?? console;
  const ownsPrisma = !options.prisma;

  if (!options.prisma && !options.databaseUrl) {
    throw new Error("Either prisma or databaseUrl is required to start the AI worker.");
  }

  const prisma = options.prisma ?? createPrismaClient(options.databaseUrl!);
  const queueName = options.queueName?.trim() || DEFAULT_AI_QUEUE_NAME;
  const concurrency = Math.max(
    1,
    Number.isFinite(options.concurrency) && (options.concurrency ?? 0) > 0
      ? Number(options.concurrency)
      : 2,
  );
  const model = options.model?.trim() || DEFAULT_AI_MODEL;
  const baseURL = options.openAiBaseUrl?.trim() || undefined;
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && (options.timeoutMs ?? 0) > 0
      ? Number(options.timeoutMs)
      : DEFAULT_AI_REQUEST_TIMEOUT_MS;
  const maxOutputTokensCap =
    Number.isFinite(options.maxOutputTokensCap) && (options.maxOutputTokensCap ?? 0) > 0
      ? Number(options.maxOutputTokensCap)
      : DEFAULT_AI_MAX_OUTPUT_TOKENS_CAP;

  const rawReasoning = options.reasoningEffort?.trim();
  const parsedReasoningEffort = rawReasoning
    ? AiReasoningEffortSchema.safeParse(rawReasoning.toLowerCase())
    : null;
  if (parsedReasoningEffort && !parsedReasoningEffort.success) {
    logger.warn(
      `[ai-worker] Ignoring invalid AI_REASONING_EFFORT="${rawReasoning}". Expected: minimal | low | medium | high.`,
    );
  }

  const ports = createPrismaAiJobPorts(prisma);
  const provider = new OpenAiStructuredProvider({
    apiKey: options.openAiApiKey,
    baseURL,
    model,
    timeoutMs,
    maxOutputTokensCap,
    ...(parsedReasoningEffort?.success ? { reasoningEffort: parsedReasoningEffort.data } : {}),
    onDiagnostic: (event) => {
      if (event.phase === "failed" || event.phase === "truncated") {
        logger.warn(`[ai-worker] diagnostic ${formatDiagnostic(event)}`);
      } else if (event.phase === "fallback" || event.phase === "repair") {
        logger.info(`[ai-worker] diagnostic ${formatDiagnostic(event)}`);
      }
    },
  });

  const connection = new Redis(options.redisUrl, {
    maxRetriesPerRequest: null,
  });
  const cancelSubscriber = new Redis(options.redisUrl, {
    maxRetriesPerRequest: null,
  });

  const activeAbortControllers = new Map<string, AbortController>();

  connection.on("error", (err: Error) => {
    logger.error("[ai-worker] Redis connection error:", err.message);
  });

  cancelSubscriber.on("error", (err: Error) => {
    logger.error("[ai-worker] Redis cancel subscriber error:", err.message);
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
        logger.info(`[ai-worker] Aborting in-flight job ${parsed.data.jobId} due to cancellation`);
        controller.abort();
      }
    } catch {
      logger.warn("[ai-worker] Failed to parse cancellation pub/sub message");
    }
  });

  try {
    await cancelSubscriber.subscribe(AI_CANCEL_CHANNEL);
  } catch (err) {
    cancelSubscriber.disconnect();
    connection.disconnect();
    if (ownsPrisma) {
      await prisma.$disconnect().catch(() => {});
    }
    throw err;
  }

  const queue = new Queue(queueName, { connection });

  const worker = new Worker(
    queueName,
    async (job: Job) => {
      if (job.name === AI_JOB_NAMES.ping) {
        const payload = AiPingJobPayloadSchema.parse(job.data);
        logger.info(
          `[ai-worker] Processed ${AI_JOB_NAMES.ping} job ${job.id}: ${payload.message}`,
        );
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
    logger.info(
      `[ai-worker] Listening on queue "${queueName}" (concurrency=${concurrency}, model=${model}, provider=${baseOrigin}, apiKeyConfigured=${Boolean(options.openAiApiKey?.trim())})`,
    );
  });

  worker.on("failed", (job, err) => {
    logger.error(`[ai-worker] Job ${job?.id ?? "unknown"} failed:`, err.message);
  });

  worker.on("error", (err: Error) => {
    logger.error("[ai-worker] Worker error:", err.message);
  });

  if (options.enqueueStartupPing) {
    queue
      .add(AI_JOB_NAMES.ping, {
        message: "worker startup ping",
        requestedAt: new Date().toISOString(),
      })
      .then((job) => {
        logger.info(`[ai-worker] Enqueued startup ping job ${job.id}`);
      })
      .catch((err: unknown) => {
        logger.error("[ai-worker] Failed to enqueue startup ping job:", err);
      });
  }

  let closed = false;
  async function close(): Promise<void> {
    if (closed) {
      return;
    }
    closed = true;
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
    if (ownsPrisma) {
      await prisma.$disconnect().catch(() => {});
    }
  }

  return { worker, queue, close };
}
