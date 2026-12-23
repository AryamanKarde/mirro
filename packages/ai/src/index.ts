import type { MutationSource } from "@mirro/crdt";
import OpenAI from "openai";
import { z } from "zod";

export const AI_JOB_NAMES = {
  ping: "ai:ping",
  clusterNotes: "ai:cluster-notes",
  generateDiagram: "ai:generate-diagram",
  summarizeBoard: "ai:summarize-board",
  designCritique: "ai:design-critique",
} as const;

export const AiPingJobPayloadSchema = z.object({
  message: z.string().min(1),
  requestedAt: z.string().datetime(),
});
export type AiPingJobPayload = z.infer<typeof AiPingJobPayloadSchema>;

/**
 * Contract representing an AI job result destined for the shared CRDT mutation layer.
 * Actual AI orchestration and mutation execution will be implemented later.
 */
export interface AiMutationContext {
  boardId: string;
  requestedBy: string;
  source: Extract<MutationSource, "ai-worker">;
}

/**
 * Creates an OpenAI SDK client when an API key is configured.
 * Returns null in local/scaffold environments without OPENAI_API_KEY.
 */
export function createOpenAiClient(apiKey: string | undefined): OpenAI | null {
  if (!apiKey || apiKey.trim().length === 0) {
    return null;
  }

  return new OpenAI({ apiKey });
}
