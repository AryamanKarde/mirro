import { hydrateBoardDoc, listBoardObjectsFromDoc } from "@mirro/crdt";
import type { AiJobResult, AiJobType, AiProposedOperationsSummary } from "@mirro/shared";
import { buildBoardContextForAi, buildDelimitedUserMessage } from "./context-sanitizer.js";
import { AI_PROMPT_SPECS } from "./prompts.js";
import { summarizeProposedOperations } from "./proposal-compiler.js";
import {
  AiExecutionError,
  type AiCompletionProvider,
  type AiUsageMetrics,
} from "./provider.js";
import {
  AI_LLM_SCHEMA_BY_TYPE,
  AiOutputValidationError,
  validateAndNormalizeAiResult,
} from "./validation.js";

export interface ClaimedAiJob {
  readonly id: string;
  readonly boardId: string;
  readonly requestedById: string | null;
  readonly type: AiJobType;
  readonly prompt: string | null;
  readonly selectedObjectIds: readonly string[];
  readonly baseBoardVersion: number;
  readonly attempts: number;
  readonly maxAttempts: number;
}

export interface LoadedAiBoardState {
  readonly boardTitle: string;
  readonly snapshot: Uint8Array;
  readonly updates: readonly Uint8Array[];
}

export interface AiAccessCheckResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface AiJobProcessorPorts {
  claimJob(jobId: string): Promise<ClaimedAiJob | null>;
  checkRequesterAccess(boardId: string, requestedById: string): Promise<AiAccessCheckResult>;
  loadBoardState(boardId: string): Promise<LoadedAiBoardState>;
  reportProgress(jobId: string, message: string): Promise<void>;
  isCancelled(jobId: string): Promise<boolean>;
  saveCompletedResult(
    jobId: string,
    payload: {
      result: AiJobResult;
      proposedOperations: AiProposedOperationsSummary;
      usage: AiUsageMetrics;
    },
  ): Promise<boolean>;
  markRetryPending(jobId: string, errorCode: string, errorMessage: string): Promise<void>;
  markFailed(jobId: string, errorCode: string, errorMessage: string): Promise<void>;
}

export type ExecuteAiJobOutcome =
  | { readonly status: "completed"; readonly jobId: string }
  | { readonly status: "skipped"; readonly jobId: string; readonly reason: string }
  | { readonly status: "cancelled"; readonly jobId: string }
  | { readonly status: "failed"; readonly jobId: string; readonly errorCode: string; readonly retryable: false }
  | { readonly status: "retry"; readonly jobId: string; readonly errorCode: string; readonly retryable: true };

/**
 * Full AI job execution pipeline living inside `@mirro/ai`.
 * `apps/ai-worker` stays a thin BullMQ/Redis/Prisma wrapper around this function.
 */
export async function executeAiJob(input: {
  readonly jobId: string;
  readonly provider: AiCompletionProvider;
  readonly ports: AiJobProcessorPorts;
  readonly signal?: AbortSignal;
}): Promise<ExecuteAiJobOutcome> {
  const { jobId, provider, ports, signal } = input;

  const claimed = await ports.claimJob(jobId);
  if (!claimed) {
    return { status: "skipped", jobId, reason: "Job not found or no longer queued/retryable" };
  }

  const checkCancelled = async (): Promise<boolean> => {
    if (signal?.aborted) {
      return true;
    }
    return ports.isCancelled(jobId);
  };

  try {
    if (await checkCancelled()) {
      return { status: "cancelled", jobId };
    }

    if (!claimed.requestedById) {
      throw new AiExecutionError(
        "AI_AUTHORIZATION_REVOKED",
        "Requesting user is no longer available.",
        false,
      );
    }

    await ports.reportProgress(jobId, "Verifying board access…");
    const access = await ports.checkRequesterAccess(claimed.boardId, claimed.requestedById);
    if (!access.allowed) {
      throw new AiExecutionError(
        "AI_AUTHORIZATION_REVOKED",
        access.reason ?? "You no longer have permission to run AI operations on this board.",
        false,
      );
    }

    if (await checkCancelled()) {
      return { status: "cancelled", jobId };
    }

    await ports.reportProgress(jobId, "Loading board content…");
    const boardState = await ports.loadBoardState(claimed.boardId);
    const doc = hydrateBoardDoc(boardState.snapshot, boardState.updates);
    let objects;
    try {
      objects = listBoardObjectsFromDoc(doc);
    } finally {
      doc.destroy();
    }

    const context = buildBoardContextForAi(objects, {
      type: claimed.type,
      boardTitle: boardState.boardTitle,
      selectedObjectIds: claimed.selectedObjectIds,
    });

    if (claimed.type === "CLUSTER_NOTES" && context.eligibleStickyNoteIds.length === 0) {
      throw new AiExecutionError(
        "AI_BOARD_EMPTY",
        "Add sticky notes to the board (or select sticky notes) before clustering.",
        false,
      );
    }

    if (
      claimed.type !== "GENERATE_DIAGRAM" &&
      context.includedObjectIds.length === 0
    ) {
      throw new AiExecutionError(
        "AI_BOARD_EMPTY",
        "The board has no objects matching this AI request.",
        false,
      );
    }

    if (await checkCancelled()) {
      return { status: "cancelled", jobId };
    }

    const promptSpec = AI_PROMPT_SPECS[claimed.type];
    const userMessage = buildDelimitedUserMessage({
      serializedContext: context.serializedContext,
      userPrompt: claimed.prompt,
      instructionSummary: promptSpec.instructionSummary,
    });

    await ports.reportProgress(jobId, "Generating AI proposal…");
    const completion = await provider.generateStructured({
      type: claimed.type,
      systemPrompt: promptSpec.systemPrompt,
      userMessage,
      schema: AI_LLM_SCHEMA_BY_TYPE[claimed.type],
      schemaName: claimed.type.toLowerCase(),
      maxOutputTokens: promptSpec.maxOutputTokens,
      ...(signal ? { signal } : {}),
    });

    if (await checkCancelled()) {
      return { status: "cancelled", jobId };
    }

    await ports.reportProgress(jobId, "Validating structured output…");
    // Attach the authoritative job type when the LLM-facing schema omits it;
    // an explicit wrong `type` returned by a provider still fails validation.
    const candidateOutput =
      completion.output && typeof completion.output === "object" && !Array.isArray(completion.output)
        ? { type: claimed.type, ...(completion.output as Record<string, unknown>) }
        : completion.output;
    const validatedResult = validateAndNormalizeAiResult(
      claimed.type,
      candidateOutput,
      context,
    );
    const proposedOperations = summarizeProposedOperations(validatedResult, objects);

    const saved = await ports.saveCompletedResult(jobId, {
      result: validatedResult,
      proposedOperations,
      usage: completion.usage,
    });

    if (!saved) {
      return { status: "cancelled", jobId };
    }

    return { status: "completed", jobId };
  } catch (error) {
    if (await checkCancelled()) {
      return { status: "cancelled", jobId };
    }

    const classified =
      error instanceof AiExecutionError
        ? error
        : error instanceof AiOutputValidationError
          ? new AiExecutionError(error.code, error.message, false, { cause: error })
          : new AiExecutionError(
              "AI_EXECUTION_FAILED",
              "AI processing failed unexpectedly.",
              false,
              { cause: error },
            );

    if (classified.code === "AI_JOB_CANCELLED") {
      return { status: "cancelled", jobId };
    }

    const canRetry = classified.retryable && claimed.attempts < claimed.maxAttempts;
    if (canRetry) {
      await ports.markRetryPending(jobId, classified.code, classified.safeMessage);
      return {
        status: "retry",
        jobId,
        errorCode: classified.code,
        retryable: true,
      };
    }

    await ports.markFailed(jobId, classified.code, classified.safeMessage);
    return {
      status: "failed",
      jobId,
      errorCode: classified.code,
      retryable: false,
    };
  }
}
