import { z } from "zod";
import { CommentAuthorSummarySchema } from "./collaboration.js";
import { PaginationQuerySchema } from "./pagination.js";

// =============================================================================
// AI Job Enums & Limits
// =============================================================================

export const AiJobTypeSchema = z.enum([
  "SUMMARIZE_BOARD",
  "EXTRACT_ACTION_ITEMS",
  "CLUSTER_NOTES",
  "GENERATE_DIAGRAM",
  "DESIGN_CRITIQUE",
  "DETECT_THEMES",
  "BRAINSTORM_SUGGESTIONS",
]);
export type AiJobType = z.infer<typeof AiJobTypeSchema>;
export const AI_JOB_TYPES = AiJobTypeSchema.options;

export const AiJobStatusSchema = z.enum([
  "QUEUED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
]);
export type AiJobStatus = z.infer<typeof AiJobStatusSchema>;
export const AI_JOB_STATUSES = AiJobStatusSchema.options;

export const AiJobDecisionSchema = z.enum([
  "NONE",
  "PENDING_REVIEW",
  "APPLIED",
  "REJECTED",
  "REVERTED",
]);
export type AiJobDecision = z.infer<typeof AiJobDecisionSchema>;
export const AI_JOB_DECISIONS = AiJobDecisionSchema.options;

export const AI_INPUT_LIMITS = {
  maxPromptChars: 2000,
  maxSelectedIds: 200,
  maxObjectsInContext: 300,
  maxTextPerObjectChars: 500,
  maxTotalContextChars: 40_000,
  maxGeneratedObjects: 80,
  maxGeneratedEdges: 120,
  maxRejectionReasonChars: 500,
  maxIdempotencyKeyChars: 128,
} as const;

export interface AiJobCapabilityMetadata {
  readonly type: AiJobType;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly requiresApproval: boolean;
  readonly requiresPrompt: boolean;
  readonly supportsSelection: boolean;
  readonly canAddToBoard: boolean;
  readonly promptPlaceholder: string;
}

export const AI_JOB_METADATA: Readonly<Record<AiJobType, AiJobCapabilityMetadata>> = {
  SUMMARIZE_BOARD: {
    type: "SUMMARIZE_BOARD",
    label: "Summarize board",
    shortLabel: "Summarize",
    description: "Distill board content into key takeaways, sections, and open questions.",
    requiresApproval: false,
    requiresPrompt: false,
    supportsSelection: true,
    canAddToBoard: true,
    promptPlaceholder: "Optional focus (e.g., focus on Q1 priorities or risks)...",
  },
  EXTRACT_ACTION_ITEMS: {
    type: "EXTRACT_ACTION_ITEMS",
    label: "Extract action items",
    shortLabel: "Actions",
    description: "Identify concrete tasks, priorities, and suggested owners from board notes.",
    requiresApproval: false,
    requiresPrompt: false,
    supportsSelection: true,
    canAddToBoard: true,
    promptPlaceholder: "Optional focus (e.g., engineering tasks due this sprint)...",
  },
  CLUSTER_NOTES: {
    type: "CLUSTER_NOTES",
    label: "Cluster sticky notes",
    shortLabel: "Cluster",
    description: "Group selected or all sticky notes into labeled themed frames.",
    requiresApproval: true,
    requiresPrompt: false,
    supportsSelection: true,
    canAddToBoard: true,
    promptPlaceholder: "Optional grouping criteria (e.g., by user journey stage)...",
  },
  GENERATE_DIAGRAM: {
    type: "GENERATE_DIAGRAM",
    label: "Generate diagram",
    shortLabel: "Diagram",
    description: "Turn a text description into an editable flowchart or system diagram.",
    requiresApproval: true,
    requiresPrompt: true,
    supportsSelection: false,
    canAddToBoard: true,
    promptPlaceholder: "Describe the flow or architecture (e.g., user checkout with Stripe webhook)...",
  },
  DESIGN_CRITIQUE: {
    type: "DESIGN_CRITIQUE",
    label: "System design critique",
    shortLabel: "Critique",
    description: "Evaluate architecture and surface bottlenecks, risks, and improvements.",
    requiresApproval: false,
    requiresPrompt: false,
    supportsSelection: true,
    canAddToBoard: true,
    promptPlaceholder: "Optional lens (e.g., reliability, security, or scalability)...",
  },
  DETECT_THEMES: {
    type: "DETECT_THEMES",
    label: "Detect themes & patterns",
    shortLabel: "Themes",
    description: "Spot recurring themes, patterns, sentiment, and blind spots across notes.",
    requiresApproval: false,
    requiresPrompt: false,
    supportsSelection: true,
    canAddToBoard: true,
    promptPlaceholder: "Optional angle (e.g., customer pain points)...",
  },
  BRAINSTORM_SUGGESTIONS: {
    type: "BRAINSTORM_SUGGESTIONS",
    label: "Brainstorming suggestions",
    shortLabel: "Brainstorm",
    description: "Suggest follow-up prompts, contrarian angles, and next steps.",
    requiresApproval: false,
    requiresPrompt: false,
    supportsSelection: true,
    canAddToBoard: true,
    promptPlaceholder: "Optional direction (e.g., low-cost experiments to test assumptions)...",
  },
};

export function isAiMutationJobType(type: AiJobType): boolean {
  return AI_JOB_METADATA[type].requiresApproval;
}

export function isActiveAiJobStatus(status: AiJobStatus): boolean {
  return status === "QUEUED" || status === "PROCESSING";
}

// =============================================================================
// Structured AI Result Schemas (strictly validated server-side & worker-side)
// =============================================================================

const SafeHexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const SummarizeBoardResultSchema = z
  .object({
    type: z.literal("SUMMARIZE_BOARD"),
    title: z.string().trim().min(1).max(160),
    overview: z.string().trim().min(1).max(2000),
    keyPoints: z.array(z.string().trim().min(1).max(400)).max(20),
    openQuestions: z.array(z.string().trim().min(1).max(400)).max(15),
    boardSections: z
      .array(
        z
          .object({
            heading: z.string().trim().min(1).max(120),
            summary: z.string().trim().min(1).max(600),
          })
          .strict(),
      )
      .max(12),
  })
  .strict();
export type SummarizeBoardResult = z.infer<typeof SummarizeBoardResultSchema>;

export const ActionItemPrioritySchema = z.enum(["low", "medium", "high"]);
export type ActionItemPriority = z.infer<typeof ActionItemPrioritySchema>;

export const ActionItemEntrySchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(600),
    priority: ActionItemPrioritySchema,
    suggestedOwner: z.string().trim().max(120).nullable(),
    sourceObjectIds: z.array(z.string().trim().min(1).max(160)).max(20),
  })
  .strict();
export type ActionItemEntry = z.infer<typeof ActionItemEntrySchema>;

export const ExtractActionItemsResultSchema = z
  .object({
    type: z.literal("EXTRACT_ACTION_ITEMS"),
    items: z.array(ActionItemEntrySchema).max(40),
  })
  .strict();
export type ExtractActionItemsResult = z.infer<typeof ExtractActionItemsResultSchema>;

export const NoteClusterSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    label: z.string().trim().min(1).max(120),
    summary: z.string().trim().min(1).max(400),
    colorHex: SafeHexColorSchema,
    noteIds: z.array(z.string().trim().min(1).max(160)).min(1).max(100),
  })
  .strict();
export type NoteCluster = z.infer<typeof NoteClusterSchema>;

export const ClusterNotesResultSchema = z
  .object({
    type: z.literal("CLUSTER_NOTES"),
    clusters: z.array(NoteClusterSchema).min(1).max(20),
    unclusteredNoteIds: z.array(z.string().trim().min(1).max(160)).max(200),
  })
  .strict();
export type ClusterNotesResult = z.infer<typeof ClusterNotesResultSchema>;

export const DiagramNodeKindSchema = z.enum([
  "process",
  "decision",
  "start_end",
  "database",
  "service",
  "note",
]);
export type DiagramNodeKind = z.infer<typeof DiagramNodeKindSchema>;

export const DiagramDirectionSchema = z.enum(["LR", "TB"]);
export type DiagramDirection = z.infer<typeof DiagramDirectionSchema>;

export const DiagramNodeSpecSchema = z
  .object({
    key: z.string().trim().min(1).max(64),
    label: z.string().trim().min(1).max(120),
    kind: DiagramNodeKindSchema,
    column: z.number().int().min(0).max(20),
    row: z.number().int().min(0).max(20),
    description: z.string().trim().max(300).nullable(),
  })
  .strict();
export type DiagramNodeSpec = z.infer<typeof DiagramNodeSpecSchema>;

export const DiagramEdgeSpecSchema = z
  .object({
    fromKey: z.string().trim().min(1).max(64),
    toKey: z.string().trim().min(1).max(64),
    label: z.string().trim().max(80).nullable(),
    lineStyle: z.enum(["solid", "dashed"]),
  })
  .strict();
export type DiagramEdgeSpec = z.infer<typeof DiagramEdgeSpecSchema>;

export const GenerateDiagramResultSchema = z
  .object({
    type: z.literal("GENERATE_DIAGRAM"),
    title: z.string().trim().min(1).max(160),
    direction: DiagramDirectionSchema,
    nodes: z.array(DiagramNodeSpecSchema).min(1).max(AI_INPUT_LIMITS.maxGeneratedObjects),
    edges: z.array(DiagramEdgeSpecSchema).max(AI_INPUT_LIMITS.maxGeneratedEdges),
  })
  .strict();
export type GenerateDiagramResult = z.infer<typeof GenerateDiagramResultSchema>;

export const CritiqueSeveritySchema = z.enum(["critical", "warning", "suggestion"]);
export type CritiqueSeverity = z.infer<typeof CritiqueSeveritySchema>;

export const CritiqueIssueSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    severity: CritiqueSeveritySchema,
    category: z.string().trim().min(1).max(80),
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(800),
    recommendation: z.string().trim().min(1).max(800),
    affectedObjectIds: z.array(z.string().trim().min(1).max(160)).max(20),
  })
  .strict();
export type CritiqueIssue = z.infer<typeof CritiqueIssueSchema>;

export const DesignCritiqueResultSchema = z
  .object({
    type: z.literal("DESIGN_CRITIQUE"),
    overallScore: z.number().int().min(1).max(10),
    summary: z.string().trim().min(1).max(1500),
    strengths: z.array(z.string().trim().min(1).max(400)).max(15),
    issues: z.array(CritiqueIssueSchema).max(25),
  })
  .strict();
export type DesignCritiqueResult = z.infer<typeof DesignCritiqueResultSchema>;

export const DetectedThemeSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(600),
    frequency: z.enum(["low", "medium", "high"]),
    sentiment: z.enum(["positive", "neutral", "negative", "mixed"]),
    evidenceObjectIds: z.array(z.string().trim().min(1).max(160)).max(25),
  })
  .strict();
export type DetectedTheme = z.infer<typeof DetectedThemeSchema>;

export const DetectThemesResultSchema = z
  .object({
    type: z.literal("DETECT_THEMES"),
    summary: z.string().trim().min(1).max(1500),
    themes: z.array(DetectedThemeSchema).max(20),
    patterns: z.array(z.string().trim().min(1).max(400)).max(15),
    gaps: z.array(z.string().trim().min(1).max(400)).max(15),
  })
  .strict();
export type DetectThemesResult = z.infer<typeof DetectThemesResultSchema>;

export const BrainstormSuggestionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    category: z.enum(["expansion", "contrarian", "constraint", "prioritization", "next_prompt"]),
    title: z.string().trim().min(1).max(160),
    prompt: z.string().trim().min(1).max(500),
    rationale: z.string().trim().min(1).max(600),
    relatedObjectIds: z.array(z.string().trim().min(1).max(160)).max(20),
  })
  .strict();
export type BrainstormSuggestion = z.infer<typeof BrainstormSuggestionSchema>;

export const BrainstormSuggestionsResultSchema = z
  .object({
    type: z.literal("BRAINSTORM_SUGGESTIONS"),
    summary: z.string().trim().min(1).max(1500),
    suggestions: z.array(BrainstormSuggestionSchema).max(20),
    recommendedNextSteps: z.array(z.string().trim().min(1).max(400)).max(10),
  })
  .strict();
export type BrainstormSuggestionsResult = z.infer<typeof BrainstormSuggestionsResultSchema>;

export const AiJobResultSchema = z.discriminatedUnion("type", [
  SummarizeBoardResultSchema,
  ExtractActionItemsResultSchema,
  ClusterNotesResultSchema,
  GenerateDiagramResultSchema,
  DesignCritiqueResultSchema,
  DetectThemesResultSchema,
  BrainstormSuggestionsResultSchema,
]);
export type AiJobResult = z.infer<typeof AiJobResultSchema>;

export const AiProposedOperationsSummarySchema = z
  .object({
    createsCount: z.number().int().nonnegative(),
    movesCount: z.number().int().nonnegative(),
    updatesCount: z.number().int().nonnegative(),
    clusterCount: z.number().int().nonnegative().optional(),
    nodeCount: z.number().int().nonnegative().optional(),
    edgeCount: z.number().int().nonnegative().optional(),
    itemCount: z.number().int().nonnegative().optional(),
  })
  .strict();
export type AiProposedOperationsSummary = z.infer<typeof AiProposedOperationsSummarySchema>;

export const AiTokenUsageSchema = z
  .object({
    model: z.string().nullable(),
    promptTokens: z.number().int().nonnegative().nullable(),
    completionTokens: z.number().int().nonnegative().nullable(),
    totalTokens: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type AiTokenUsage = z.infer<typeof AiTokenUsageSchema>;

// =============================================================================
// API Request & Response Contracts
// =============================================================================

export const CreateAiJobRequestSchema = z
  .object({
    type: AiJobTypeSchema,
    prompt: z.string().trim().max(AI_INPUT_LIMITS.maxPromptChars).optional(),
    selectedObjectIds: z
      .array(z.string().trim().min(1).max(160))
      .max(AI_INPUT_LIMITS.maxSelectedIds)
      .optional()
      .transform((ids) => (ids ? Array.from(new Set(ids)) : [])),
    idempotencyKey: z.string().trim().min(1).max(AI_INPUT_LIMITS.maxIdempotencyKeyChars).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.type === "GENERATE_DIAGRAM" && (!data.prompt || data.prompt.trim().length < 5)) {
      ctx.addIssue({
        code: "custom",
        path: ["prompt"],
        message: "Please provide a diagram description of at least 5 characters.",
      });
    }
  });
export type CreateAiJobRequest = z.infer<typeof CreateAiJobRequestSchema>;
export type CreateAiJobRequestInput = z.input<typeof CreateAiJobRequestSchema>;

export const CritiqueApplyModeSchema = z.enum(["both", "comments", "board"]);
export type CritiqueApplyMode = z.infer<typeof CritiqueApplyModeSchema>;

export const ApplyAiJobRequestSchema = z
  .object({
    idempotencyKey: z.string().trim().min(1).max(AI_INPUT_LIMITS.maxIdempotencyKeyChars).optional(),
    selectedItemIds: z
      .array(z.string().trim().min(1).max(64))
      .max(100)
      .optional()
      .transform((ids) => (ids ? Array.from(new Set(ids)) : undefined)),
    applyMode: CritiqueApplyModeSchema.optional(),
  })
  .strict();
export type ApplyAiJobRequest = z.infer<typeof ApplyAiJobRequestSchema>;
export type ApplyAiJobRequestInput = z.input<typeof ApplyAiJobRequestSchema>;

export const AiObjectUndoPatchSchema = z
  .object({
    id: z.string().min(1),
    x: z.number().finite(),
    y: z.number().finite(),
    parentId: z.string().min(1).nullable(),
    updatedAt: z.string(),
    updatedBy: z.string(),
  })
  .strict();
export type AiObjectUndoPatch = z.infer<typeof AiObjectUndoPatchSchema>;

export const AiJobUndoDataSchema = z
  .object({
    createdObjectIds: z.array(z.string().min(1)),
    previousObjects: z.array(AiObjectUndoPatchSchema),
    createdCommentIds: z.array(z.string().min(1)),
  })
  .strict();
export type AiJobUndoData = z.infer<typeof AiJobUndoDataSchema>;

export const RejectAiJobRequestSchema = z
  .object({
    reason: z.string().trim().max(AI_INPUT_LIMITS.maxRejectionReasonChars).optional(),
  })
  .strict();
export type RejectAiJobRequest = z.infer<typeof RejectAiJobRequestSchema>;

export const UndoAiJobRequestSchema = z
  .object({
    idempotencyKey: z.string().trim().min(1).max(AI_INPUT_LIMITS.maxIdempotencyKeyChars).optional(),
    reason: z.string().trim().max(AI_INPUT_LIMITS.maxRejectionReasonChars).optional(),
  })
  .strict();
export type UndoAiJobRequest = z.infer<typeof UndoAiJobRequestSchema>;
export type UndoAiJobRequestInput = z.input<typeof UndoAiJobRequestSchema>;

export const AiJobListQuerySchema = PaginationQuerySchema.extend({
  status: AiJobStatusSchema.optional(),
  type: AiJobTypeSchema.optional(),
});
export type AiJobListQuery = z.infer<typeof AiJobListQuerySchema>;

export const AiJobSummarySchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  requestedBy: CommentAuthorSummarySchema.nullable(),
  type: AiJobTypeSchema,
  status: AiJobStatusSchema,
  decision: AiJobDecisionSchema,
  prompt: z.string().nullable(),
  selectedObjectIds: z.array(z.string()),
  baseBoardVersion: z.number().int().positive(),
  currentBoardVersion: z.number().int().positive().nullable(),
  isStale: z.boolean(),
  requiresApproval: z.boolean(),
  progressMessage: z.string().nullable(),
  result: AiJobResultSchema.nullable(),
  proposedOperations: AiProposedOperationsSummarySchema.nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  tokenUsage: AiTokenUsageSchema,
  appliedVersion: z.number().int().positive().nullable(),
  appliedObjectIds: z.array(z.string()),
  appliedAt: z.string().datetime().nullable(),
  appliedBy: CommentAuthorSummarySchema.nullable(),
  canUndo: z.boolean().default(false),
  revertedVersion: z.number().int().positive().nullable().default(null),
  revertedAt: z.string().datetime().nullable().default(null),
  revertedBy: CommentAuthorSummarySchema.nullable().default(null),
  revertReason: z.string().nullable().default(null),
  rejectedAt: z.string().datetime().nullable(),
  rejectedBy: CommentAuthorSummarySchema.nullable(),
  rejectionReason: z.string().nullable(),
  cancelledAt: z.string().datetime().nullable(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AiJobSummary = z.infer<typeof AiJobSummarySchema>;

export const ApplyAiJobResponseSchema = z.object({
  job: AiJobSummarySchema,
  documentVersion: z.number().int().positive(),
  createdObjectIds: z.array(z.string()),
  updatedObjectIds: z.array(z.string()),
  createdCommentIds: z.array(z.string()).default([]),
  replayed: z.boolean(),
});
export type ApplyAiJobResponse = z.infer<typeof ApplyAiJobResponseSchema>;

export const UndoAiJobResponseSchema = z.object({
  job: AiJobSummarySchema,
  documentVersion: z.number().int().positive(),
  deletedObjectIds: z.array(z.string()),
  restoredObjectIds: z.array(z.string()),
  deletedCommentIds: z.array(z.string()),
  skippedObjectIds: z.array(z.string()),
  replayed: z.boolean(),
});
export type UndoAiJobResponse = z.infer<typeof UndoAiJobResponseSchema>;
