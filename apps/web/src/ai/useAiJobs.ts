import {
  isActiveAiJobStatus,
  type AiJobSummary,
  type AiJobType,
  type ApplyAiJobResponse,
  type CritiqueApplyMode,
  type UndoAiJobResponse,
} from "@mirro/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiClientError, type MirroApiClient } from "../api/mirro-api-client.js";

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ai-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatAiError(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "An unexpected AI error occurred.";
}

export interface ToastActionRef {
  readonly label: string;
  readonly onAction: () => void;
}

export interface UseAiJobsOptions {
  readonly boardId: string | null;
  readonly apiClient: MirroApiClient;
  readonly isOpen: boolean;
  readonly onNotify?: (
    tone: "info" | "success" | "warning" | "error",
    text: string,
    action?: ToastActionRef,
  ) => void;
  readonly onJobApplied?: (response: ApplyAiJobResponse) => void;
  readonly onJobUndone?: (response: UndoAiJobResponse) => void;
}

export interface AiJobsController {
  readonly jobs: readonly AiJobSummary[];
  readonly selectedJob: AiJobSummary | null;
  readonly activeCount: number;
  readonly isLoadingList: boolean;
  readonly isSubmitting: boolean;
  readonly isApplying: boolean;
  readonly isUndoing: boolean;
  readonly error: string | null;
  readonly errorCode: string | null;
  readonly refreshJobs: () => Promise<void>;
  readonly selectJob: (jobId: string | null) => void;
  readonly clearError: () => void;
  readonly createJob: (input: {
    type: AiJobType;
    prompt?: string;
    selectedObjectIds?: readonly string[];
  }) => Promise<AiJobSummary | null>;
  readonly cancelJob: (jobId: string) => Promise<void>;
  readonly applyJob: (
    jobId: string,
    selectedItemIds?: readonly string[],
    applyMode?: CritiqueApplyMode,
  ) => Promise<boolean>;
  readonly undoJob: (jobId: string, reason?: string) => Promise<boolean>;
  readonly rejectJob: (jobId: string, reason?: string) => Promise<void>;
  readonly rerunJob: (job: AiJobSummary) => Promise<AiJobSummary | null>;
}

/**
 * Manages asynchronous AI job creation, polling, cancellation, approval, and
 * history for the active server-backed Mirro board.
 */
export function useAiJobs({
  boardId,
  apiClient,
  isOpen,
  onNotify,
  onJobApplied,
  onJobUndone,
}: UseAiJobsOptions): AiJobsController {
  const [jobs, setJobs] = useState<AiJobSummary[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [isUndoing, setIsUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const pollAttemptRef = useRef(0);
  const boardIdRef = useRef(boardId);
  useEffect(() => {
    boardIdRef.current = boardId;
  }, [boardId]);

  const upsertJob = useCallback((nextJob: AiJobSummary) => {
    setJobs((prev) => {
      const idx = prev.findIndex((j) => j.id === nextJob.id);
      if (idx === -1) {
        return [nextJob, ...prev];
      }
      const copy = [...prev];
      copy[idx] = nextJob;
      return copy;
    });
  }, []);

  const refreshJobs = useCallback(async () => {
    if (!boardId || !apiClient.hasAuth()) {
      setJobs([]);
      return;
    }
    setIsLoadingList(true);
    try {
      const response = await apiClient.listAiJobs(boardId, { page: 1, limit: 30 });
      if (boardIdRef.current !== boardId) {
        return;
      }
      setJobs(response.jobs);
    } catch (err) {
      if (boardIdRef.current === boardId) {
        setError(formatAiError(err));
        setErrorCode(err instanceof ApiClientError ? err.code : null);
      }
    } finally {
      if (boardIdRef.current === boardId) {
        setIsLoadingList(false);
      }
    }
  }, [apiClient, boardId]);

  // Load jobs when the panel opens or board switches.
  useEffect(() => {
    if (!isOpen || !boardId || !apiClient.hasAuth()) {
      return;
    }
    let cancelled = false;
    void apiClient.listAiJobs(boardId, { page: 1, limit: 30 }).then(
      (response) => {
        if (!cancelled && boardIdRef.current === boardId) {
          setJobs(response.jobs);
        }
      },
      (err: unknown) => {
        if (!cancelled && boardIdRef.current === boardId) {
          setError(formatAiError(err));
          setErrorCode(err instanceof ApiClientError ? err.code : null);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiClient, boardId, isOpen]);

  const activeJobs = useMemo(
    () => jobs.filter((job) => isActiveAiJobStatus(job.status)),
    [jobs],
  );

  // Poll active jobs with gentle backoff while any job is QUEUED or PROCESSING.
  useEffect(() => {
    if (!boardId || activeJobs.length === 0) {
      pollAttemptRef.current = 0;
      return;
    }

    const delayMs = Math.min(3000, 1000 + pollAttemptRef.current * 400);
    const timer = window.setTimeout(async () => {
      pollAttemptRef.current += 1;
      for (const activeJob of activeJobs) {
        try {
          const { job } = await apiClient.getAiJob(boardId, activeJob.id);
          if (boardIdRef.current !== boardId) {
            return;
          }
          upsertJob(job);
          if (job.status === "COMPLETED") {
            onNotify?.("success", "AI proposal is ready for review.");
          } else if (job.status === "FAILED") {
            onNotify?.("error", job.errorMessage ?? "AI job failed.");
          }
        } catch {
          // Ignore transient poll errors; next tick retries cleanly.
        }
      }
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [activeJobs, apiClient, boardId, onNotify, upsertJob]);

  const selectedJob = useMemo(() => {
    if (!selectedJobId) {
      return null;
    }
    return jobs.find((j) => j.id === selectedJobId) ?? null;
  }, [jobs, selectedJobId]);

  const createJob = useCallback(
    async (input: {
      type: AiJobType;
      prompt?: string;
      selectedObjectIds?: readonly string[];
    }): Promise<AiJobSummary | null> => {
      if (!boardId) {
        setError("Open a saved cloud board to run AI actions.");
        setErrorCode("LOCAL_BOARD_UNSUPPORTED");
        return null;
      }
      setIsSubmitting(true);
      setError(null);
      setErrorCode(null);
      try {
        const idempotencyKey = generateIdempotencyKey();
        const { job } = await apiClient.createAiJob(
          boardId,
          {
            type: input.type,
            ...(input.prompt?.trim() ? { prompt: input.prompt.trim() } : {}),
            ...(input.selectedObjectIds && input.selectedObjectIds.length > 0
              ? { selectedObjectIds: [...input.selectedObjectIds] }
              : {}),
            idempotencyKey,
          },
          idempotencyKey,
        );
        upsertJob(job);
        setSelectedJobId(job.id);
        pollAttemptRef.current = 0;
        onNotify?.("info", "AI job queued…");
        return job;
      } catch (err) {
        const msg = formatAiError(err);
        setError(msg);
        setErrorCode(err instanceof ApiClientError ? err.code : null);
        onNotify?.("error", msg);
        return null;
      } finally {
        setIsSubmitting(false);
      }
    },
    [apiClient, boardId, onNotify, upsertJob],
  );

  const cancelJob = useCallback(
    async (jobId: string) => {
      if (!boardId) return;
      setError(null);
      setErrorCode(null);
      try {
        const { job } = await apiClient.cancelAiJob(boardId, jobId);
        upsertJob(job);
        onNotify?.("info", "AI job cancelled.");
      } catch (err) {
        const msg = formatAiError(err);
        setError(msg);
        setErrorCode(err instanceof ApiClientError ? err.code : null);
      }
    },
    [apiClient, boardId, onNotify, upsertJob],
  );

  const undoJob = useCallback(
    async (jobId: string, reason?: string): Promise<boolean> => {
      if (!boardId) return false;
      setIsUndoing(true);
      setError(null);
      setErrorCode(null);
      try {
        const idempotencyKey = generateIdempotencyKey();
        const response = await apiClient.undoAiJob(
          boardId,
          jobId,
          {
            idempotencyKey,
            ...(reason ? { reason } : {}),
          },
          idempotencyKey,
        );
        upsertJob(response.job);
        onJobUndone?.(response);
        if (response.replayed) {
          onNotify?.("info", "AI changes were already undone.");
        } else if (response.skippedObjectIds.length > 0) {
          onNotify?.(
            "success",
            `AI changes undone (${response.skippedObjectIds.length} already-deleted item(s) skipped).`,
          );
        } else {
          onNotify?.("success", "AI changes undone and synced live.");
        }
        return true;
      } catch (err) {
        const msg = formatAiError(err);
        const code = err instanceof ApiClientError ? err.code : null;
        setError(msg);
        setErrorCode(code);
        if (code === "AI_JOB_NOT_REVERTABLE" || code === "AI_JOB_NOT_APPLIED") {
          void refreshJobs();
        }
        onNotify?.("warning", msg);
        return false;
      } finally {
        setIsUndoing(false);
      }
    },
    [apiClient, boardId, onJobUndone, onNotify, refreshJobs, upsertJob],
  );

  const applyJob = useCallback(
    async (
      jobId: string,
      selectedItemIds?: readonly string[],
      applyMode?: CritiqueApplyMode,
    ): Promise<boolean> => {
      if (!boardId) return false;
      setIsApplying(true);
      setError(null);
      setErrorCode(null);
      try {
        const idempotencyKey = generateIdempotencyKey();
        const response = await apiClient.applyAiJob(
          boardId,
          jobId,
          {
            idempotencyKey,
            ...(selectedItemIds && selectedItemIds.length > 0
              ? { selectedItemIds: [...selectedItemIds] }
              : {}),
            ...(applyMode ? { applyMode } : {}),
          },
          idempotencyKey,
        );
        upsertJob(response.job);
        onJobApplied?.(response);
        const undoAction: ToastActionRef | undefined = response.job.canUndo
          ? { label: "Undo", onAction: () => void undoJob(response.job.id) }
          : undefined;
        const commentCount = response.createdCommentIds?.length ?? 0;
        if (response.replayed) {
          onNotify?.("success", "AI proposal was already applied.", undoAction);
        } else if (commentCount > 0 && response.createdObjectIds.length > 0) {
          onNotify?.(
            "success",
            `Posted ${commentCount} critique comment(s) and updated the board.`,
            undoAction,
          );
        } else if (commentCount > 0) {
          onNotify?.(
            "success",
            `Posted ${commentCount} critique comment(s) on the board.`,
            undoAction,
          );
        } else {
          onNotify?.("success", "AI changes applied to the board and synced live.", undoAction);
        }
        return true;
      } catch (err) {
        const msg = formatAiError(err);
        const code = err instanceof ApiClientError ? err.code : null;
        setError(msg);
        setErrorCode(code);
        if (code === "STALE_AI_PROPOSAL") {
          void refreshJobs();
        }
        onNotify?.("warning", msg);
        return false;
      } finally {
        setIsApplying(false);
      }
    },
    [apiClient, boardId, onJobApplied, onNotify, refreshJobs, undoJob, upsertJob],
  );

  const rejectJob = useCallback(
    async (jobId: string, reason?: string) => {
      if (!boardId) return;
      setError(null);
      setErrorCode(null);
      try {
        const { job } = await apiClient.rejectAiJob(boardId, jobId, reason);
        upsertJob(job);
        onNotify?.("info", "AI proposal dismissed.");
      } catch (err) {
        const msg = formatAiError(err);
        setError(msg);
        setErrorCode(err instanceof ApiClientError ? err.code : null);
      }
    },
    [apiClient, boardId, onNotify, upsertJob],
  );

  const rerunJob = useCallback(
    async (job: AiJobSummary) => {
      return createJob({
        type: job.type,
        ...(job.prompt ? { prompt: job.prompt } : {}),
        ...(job.selectedObjectIds.length > 0 ? { selectedObjectIds: job.selectedObjectIds } : {}),
      });
    },
    [createJob],
  );

  const clearError = useCallback(() => {
    setError(null);
    setErrorCode(null);
  }, []);

  return {
    jobs,
    selectedJob,
    activeCount: activeJobs.length,
    isLoadingList,
    isSubmitting,
    isApplying,
    isUndoing,
    error,
    errorCode,
    refreshJobs,
    selectJob: setSelectedJobId,
    clearError,
    createJob,
    cancelJob,
    applyJob,
    undoJob,
    rejectJob,
    rerunJob,
  };
}
