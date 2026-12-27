import type {
  BoardCollaboratorSummary,
  CommentSummary,
  CreateCommentRequest,
} from "@mirro/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";

export type CommentFilter = "all" | "false" | "true";

export interface UseBoardCommentsOptions {
  readonly apiClient: MirroApiClient;
  readonly boardId: string | null;
  readonly enabled: boolean;
}

const SILENT_REFRESH_DEBOUNCE_MS = 120;

export function useBoardComments({ apiClient, boardId, enabled }: UseBoardCommentsOptions) {
  const [comments, setComments] = useState<CommentSummary[]>([]);
  const [collaborators, setCollaborators] = useState<BoardCollaboratorSummary[]>([]);
  const [filter, setFilter] = useState<CommentFilter>("false");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canComment, setCanComment] = useState(false);
  const [canResolve, setCanResolve] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [openThreadCount, setOpenThreadCount] = useState(0);

  const requestIdRef = useRef(0);
  const filterRef = useRef<CommentFilter>(filter);
  const silentTimerRef = useRef<number | null>(null);

  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);

  useEffect(() => {
    return () => {
      if (silentTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(silentTimerRef.current);
        silentTimerRef.current = null;
      }
    };
  }, []);

  const fetchCommentsOnly = useCallback(
    async (overrideFilter?: CommentFilter) => {
      if (!boardId || !enabled || !apiClient.hasAuth()) {
        return;
      }
      const reqId = ++requestIdRef.current;
      const activeFilter = overrideFilter ?? filterRef.current;
      try {
        const [commentsRes, openCountRes] = await Promise.all([
          apiClient.listComments(boardId, { page: 1, limit: 100, resolved: activeFilter }),
          activeFilter === "false"
            ? Promise.resolve(null)
            : apiClient.listComments(boardId, { page: 1, limit: 1, resolved: "false" }),
        ]);
        if (reqId !== requestIdRef.current) {
          return;
        }
        setComments(commentsRes.comments);
        if (activeFilter === "false") {
          setOpenThreadCount(commentsRes.pagination.total);
        } else if (openCountRes) {
          setOpenThreadCount(openCountRes.pagination.total);
        }
      } catch {
        // Silent background refresh should not disrupt active editing.
      }
    },
    [apiClient, boardId, enabled],
  );

  const refreshSilent = useCallback(() => {
    if (!boardId || !enabled || !apiClient.hasAuth()) {
      return;
    }
    if (typeof window === "undefined") {
      void fetchCommentsOnly();
      return;
    }
    if (silentTimerRef.current !== null) {
      window.clearTimeout(silentTimerRef.current);
    }
    silentTimerRef.current = window.setTimeout(() => {
      silentTimerRef.current = null;
      void fetchCommentsOnly();
    }, SILENT_REFRESH_DEBOUNCE_MS);
  }, [apiClient, boardId, enabled, fetchCommentsOnly]);

  const refresh = useCallback(
    async (overrideFilter?: CommentFilter) => {
      if (!boardId || !enabled || !apiClient.hasAuth()) {
        setComments([]);
        setCollaborators([]);
        setCanComment(false);
        setCanResolve(false);
        setOpenThreadCount(0);
        return;
      }
      const reqId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      try {
        const activeFilter = overrideFilter ?? filter;
        const [commentsRes, openCountRes, accessRes, collabRes, meRes] = await Promise.all([
          apiClient.listComments(boardId, { page: 1, limit: 100, resolved: activeFilter }),
          activeFilter === "false"
            ? Promise.resolve(null)
            : apiClient.listComments(boardId, { page: 1, limit: 1, resolved: "false" }),
          apiClient.getBoardAccess(boardId),
          apiClient.listBoardCollaborators(boardId).catch(() => ({ collaborators: [] })),
          apiClient.getMe().catch(() => ({ user: null })),
        ]);
        if (reqId !== requestIdRef.current) {
          return;
        }
        setComments(commentsRes.comments);
        if (activeFilter === "false") {
          setOpenThreadCount(commentsRes.pagination.total);
        } else if (openCountRes) {
          setOpenThreadCount(openCountRes.pagination.total);
        }
        setCanComment(accessRes.access.effectivePermissions.includes("comment.create"));
        setCanResolve(accessRes.access.effectivePermissions.includes("comment.resolve"));
        setCollaborators(collabRes.collaborators.filter((c) => c.hasAccess));
        setCurrentUserId(meRes.user?.id ?? null);
      } catch (err) {
        if (reqId !== requestIdRef.current) {
          return;
        }
        setError(err instanceof Error ? err.message : "Failed to load comments.");
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [apiClient, boardId, enabled, filter],
  );

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) {
        void refresh();
      }
    });
    return () => {
      active = false;
    };
  }, [refresh]);

  const createComment = useCallback(
    async (input: CreateCommentRequest): Promise<CommentSummary | null> => {
      if (!boardId) return null;
      setError(null);
      try {
        const res = await apiClient.createComment(boardId, input);
        await refresh();
        return res.comment;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to post comment.");
        return null;
      }
    },
    [apiClient, boardId, refresh],
  );

  const updateComment = useCallback(
    async (commentId: string, content: string): Promise<boolean> => {
      if (!boardId) return false;
      setError(null);
      try {
        await apiClient.updateComment(boardId, commentId, { content, mentionedUserIds: undefined });
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to update comment.");
        return false;
      }
    },
    [apiClient, boardId, refresh],
  );

  const deleteComment = useCallback(
    async (commentId: string): Promise<boolean> => {
      if (!boardId) return false;
      setError(null);
      try {
        await apiClient.deleteComment(boardId, commentId);
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to delete comment.");
        return false;
      }
    },
    [apiClient, boardId, refresh],
  );

  const resolveComment = useCallback(
    async (commentId: string): Promise<boolean> => {
      if (!boardId) return false;
      setError(null);
      try {
        await apiClient.resolveComment(boardId, commentId);
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to resolve thread.");
        return false;
      }
    },
    [apiClient, boardId, refresh],
  );

  const reopenComment = useCallback(
    async (commentId: string): Promise<boolean> => {
      if (!boardId) return false;
      setError(null);
      try {
        await apiClient.reopenComment(boardId, commentId);
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to reopen thread.");
        return false;
      }
    },
    [apiClient, boardId, refresh],
  );

  return {
    comments,
    collaborators,
    filter,
    setFilter,
    loading,
    error,
    setError,
    canComment,
    canResolve,
    currentUserId,
    openThreadCount,
    refresh,
    refreshSilent,
    createComment,
    updateComment,
    deleteComment,
    resolveComment,
    reopenComment,
  };
}
