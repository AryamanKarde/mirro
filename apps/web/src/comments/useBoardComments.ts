import type {
  BoardCollaboratorSummary,
  CommentSummary,
  CreateCommentRequest,
} from "@mirro/shared";
import { useCallback, useEffect, useState } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";

export type CommentFilter = "all" | "false" | "true";

export interface UseBoardCommentsOptions {
  readonly apiClient: MirroApiClient;
  readonly boardId: string | null;
  readonly enabled: boolean;
}

export function useBoardComments({ apiClient, boardId, enabled }: UseBoardCommentsOptions) {
  const [comments, setComments] = useState<CommentSummary[]>([]);
  const [collaborators, setCollaborators] = useState<BoardCollaboratorSummary[]>([]);
  const [filter, setFilter] = useState<CommentFilter>("false");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canComment, setCanComment] = useState(false);
  const [canResolve, setCanResolve] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  const refresh = useCallback(
    async (overrideFilter?: CommentFilter) => {
      if (!boardId || !enabled || !apiClient.hasAuth()) {
        setComments([]);
        setCollaborators([]);
        setCanComment(false);
        setCanResolve(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const activeFilter = overrideFilter ?? filter;
        const [commentsRes, accessRes, collabRes, meRes] = await Promise.all([
          apiClient.listComments(boardId, { page: 1, limit: 100, resolved: activeFilter }),
          apiClient.getBoardAccess(boardId),
          apiClient.listBoardCollaborators(boardId).catch(() => ({ collaborators: [] })),
          apiClient.getMe().catch(() => ({ user: null })),
        ]);
        setComments(commentsRes.comments);
        setCanComment(accessRes.access.effectivePermissions.includes("comment.create"));
        setCanResolve(accessRes.access.effectivePermissions.includes("comment.resolve"));
        setCollaborators(collabRes.collaborators.filter((c) => c.hasAccess));
        setCurrentUserId(meRes.user?.id ?? null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load comments.");
      } finally {
        setLoading(false);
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

  const openThreadCount = comments.filter((c) => !c.resolvedAt).length;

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
    createComment,
    updateComment,
    deleteComment,
    resolveComment,
    reopenComment,
  };
}
