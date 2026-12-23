import { AI_JOB_NAMES, AiPingJobPayloadSchema } from "@mirro/ai";
import { Queue, Worker, type Job } from "bullmq";
import dotenv from "dotenv";
import { Redis } from "ioredis";
import { resolve } from "node:path";

dotenv.config({ path: resolve(import.meta.dirname, "../../../.env") });
dotenv.config();

const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
const queueName = process.env.AI_QUEUE_NAME ?? "mirro-ai-jobs";
const concurrency = Number(process.env.AI_WORKER_CONCURRENCY ?? 2);

const connection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
});

connection.on("error", (err: Error) => {
  console.error("[ai-worker] Redis connection error:", err.message);
});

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

    throw new Error(`Unsupported job type: ${job.name}`);
  },
  {
    connection,
    concurrency,
  },
);

worker.on("ready", () => {
  console.log(`[ai-worker] Listening on queue "${queueName}" (concurrency=${concurrency})`);
});

worker.on("failed", (job, err) => {
  console.error(`[ai-worker] Job ${job?.id ?? "unknown"} failed:`, err.message);
});

worker.on("error", (err: Error) => {
  console.error("[ai-worker] Worker error:", err.message);
});

// Enqueue a single smoke-test ping job when explicitly enabled via env flag.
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

async function shutdown(signal: string): Promise<void> {
  console.log(`[ai-worker] Received ${signal}, shutting down...`);
  await worker.close();
  await queue.close();
  connection.disconnect();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
