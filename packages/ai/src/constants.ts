import { AiJobTypeSchema, type AiJobType } from "@mirro/shared";
import { z } from "zod";

export const DEFAULT_AI_QUEUE_NAME = "mirro-ai-jobs";
export const AI_CANCEL_CHANNEL = "mirro:ai-cancel";

export const DEFAULT_AI_MODEL = "gpt-4o-mini";
export const DEFAULT_AI_MAX_ATTEMPTS = 3;
export const DEFAULT_AI_BACKOFF_DELAY_MS = 1500;
export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_AI_MAX_OUTPUT_TOKENS_CAP = 16_384;

export const AiReasoningEffortSchema = z.enum(["minimal", "low", "medium", "high"]);
export type AiReasoningEffort = z.infer<typeof AiReasoningEffortSchema>;

export const AI_JOB_NAMES = {
  ping: "ai:ping",
  summarizeBoard: "ai:summarize-board",
  extractActionItems: "ai:extract-action-items",
  clusterNotes: "ai:cluster-notes",
  generateDiagram: "ai:generate-diagram",
  designCritique: "ai:design-critique",
  detectThemes: "ai:detect-themes",
  brainstormSuggestions: "ai:brainstorm-suggestions",
} as const;

export type AiJobName = (typeof AI_JOB_NAMES)[keyof typeof AI_JOB_NAMES];

export const AI_JOB_NAME_BY_TYPE: Readonly<Record<AiJobType, Exclude<AiJobName, "ai:ping">>> = {
  SUMMARIZE_BOARD: AI_JOB_NAMES.summarizeBoard,
  EXTRACT_ACTION_ITEMS: AI_JOB_NAMES.extractActionItems,
  CLUSTER_NOTES: AI_JOB_NAMES.clusterNotes,
  GENERATE_DIAGRAM: AI_JOB_NAMES.generateDiagram,
  DESIGN_CRITIQUE: AI_JOB_NAMES.designCritique,
  DETECT_THEMES: AI_JOB_NAMES.detectThemes,
  BRAINSTORM_SUGGESTIONS: AI_JOB_NAMES.brainstormSuggestions,
};

export const AI_JOB_TYPES_BY_NAME: Readonly<Record<string, AiJobType | undefined>> = {
  [AI_JOB_NAMES.summarizeBoard]: "SUMMARIZE_BOARD",
  [AI_JOB_NAMES.extractActionItems]: "EXTRACT_ACTION_ITEMS",
  [AI_JOB_NAMES.clusterNotes]: "CLUSTER_NOTES",
  [AI_JOB_NAMES.generateDiagram]: "GENERATE_DIAGRAM",
  [AI_JOB_NAMES.designCritique]: "DESIGN_CRITIQUE",
  [AI_JOB_NAMES.detectThemes]: "DETECT_THEMES",
  [AI_JOB_NAMES.brainstormSuggestions]: "BRAINSTORM_SUGGESTIONS",
};

export const AiPingJobPayloadSchema = z.object({
  message: z.string().min(1),
  requestedAt: z.string().datetime(),
});
export type AiPingJobPayload = z.infer<typeof AiPingJobPayloadSchema>;

/**
 * Intentionally minimal BullMQ payload: carries identifiers only.
 * Never store secrets, raw board contents, or cached permissions in Redis queues.
 */
export const AiJobQueuePayloadSchema = z
  .object({
    aiJobId: z.string().min(1),
    boardId: z.string().min(1),
    requestedById: z.string().min(1),
    type: AiJobTypeSchema,
  })
  .strict();
export type AiJobQueuePayload = z.infer<typeof AiJobQueuePayloadSchema>;

export const AiCancelEventSchema = z
  .object({
    jobId: z.string().min(1),
    requestedAt: z.string().datetime(),
  })
  .strict();
export type AiCancelEvent = z.infer<typeof AiCancelEventSchema>;

export const SAFE_CLUSTER_PALETTE: readonly string[] = [
  "#6366f1",
  "#0891b2",
  "#16a34a",
  "#d97706",
  "#e11d48",
  "#7c3aed",
  "#2563eb",
  "#0d9488",
];
