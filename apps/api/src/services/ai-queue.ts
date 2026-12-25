import {
  AI_CANCEL_CHANNEL,
  AI_JOB_NAME_BY_TYPE,
  type AiJobQueuePayload,
} from "@mirro/ai";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { ServiceUnavailableError } from "../lib/errors.js";

export interface EnqueueAiJobOptions {
  readonly attempts: number;
  readonly backoffDelayMs: number;
}

export interface AiJobQueue {
  enqueue(payload: AiJobQueuePayload, options: EnqueueAiJobOptions): Promise<{ bullmqJobId: string }>;
  cancel(aiJobId: string, bullmqJobId?: string | null): Promise<void>;
  close(): Promise<void>;
}

/**
 * Fallback queue used when Redis is not configured in the API environment.
 */
export class DisabledAiJobQueue implements AiJobQueue {
  async enqueue(): Promise<{ bullmqJobId: string }> {
    throw new ServiceUnavailableError(
      "AI job queue is unavailable because Redis is not configured.",
      "AI_QUEUE_UNAVAILABLE",
    );
  }

  async cancel(): Promise<void> {
    // No external queue work to cancel when Redis is disabled.
  }

  async close(): Promise<void> {
    // Nothing to close.
  }
}

/**
 * BullMQ + Redis pub/sub client used by `apps/api` to dispatch AI jobs and
 * broadcast cancellation signals to `apps/ai-worker`.
 */
export class BullMqAiJobQueue implements AiJobQueue {
  private readonly connection: Redis;
  private readonly queue: Queue;

  constructor(redisUrl: string, queueName: string) {
    this.connection = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
    this.connection.on("error", (err: Error) => {
      console.warn("[api:ai-queue] Redis error:", err.message);
    });
    this.queue = new Queue(queueName, { connection: this.connection });
  }

  async enqueue(
    payload: AiJobQueuePayload,
    options: EnqueueAiJobOptions,
  ): Promise<{ bullmqJobId: string }> {
    const jobName = AI_JOB_NAME_BY_TYPE[payload.type];
    try {
      const job = await this.queue.add(jobName, payload, {
        jobId: payload.aiJobId,
        attempts: options.attempts,
        backoff: {
          type: "exponential",
          delay: options.backoffDelayMs,
        },
        removeOnComplete: { count: 500, age: 24 * 60 * 60 },
        removeOnFail: { count: 500, age: 7 * 24 * 60 * 60 },
      });
      return { bullmqJobId: job.id ?? payload.aiJobId };
    } catch {
      throw new ServiceUnavailableError(
        "Unable to enqueue AI job right now. Please try again later.",
        "AI_QUEUE_UNAVAILABLE",
      );
    }
  }

  async cancel(aiJobId: string, bullmqJobId?: string | null): Promise<void> {
    try {
      const targetId = bullmqJobId ?? aiJobId;
      const queuedJob = await this.queue.getJob(targetId);
      if (queuedJob) {
        const state = await queuedJob.getState();
        if (state === "waiting" || state === "delayed" || state === "prioritized") {
          await queuedJob.remove();
        }
      }
    } catch {
      // Removal is best-effort; worker also checks DB status & pub/sub signal.
    }

    try {
      await this.connection.publish(
        AI_CANCEL_CHANNEL,
        JSON.stringify({
          jobId: aiJobId,
          requestedAt: new Date().toISOString(),
        }),
      );
    } catch {
      // Pub/sub is best-effort; worker polls DB cancellation state before persistence.
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.queue.close()]);
    this.connection.disconnect();
  }
}

export function createAiJobQueue(redisUrl: string | undefined, queueName: string): AiJobQueue {
  if (!redisUrl) {
    return new DisabledAiJobQueue();
  }
  return new BullMqAiJobQueue(redisUrl, queueName);
}
