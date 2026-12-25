import type {
  BoardCollaboratorSummary,
  CommentSummary,
  CreateCommentRequest,
} from "@mirro/shared";
import { useState } from "react";
import type { CommentFilter } from "../comments/useBoardComments.js";
import { CloseIcon } from "./Icons.js";

export interface CommentDraftAnchor {
  readonly objectId?: string;
  readonly objectLabel?: string;
  readonly position?: { x: number; y: number };
}

export interface CommentsPanelProps {
  isOpen: boolean;
  isServerBoard: boolean;
  comments: readonly CommentSummary[];
  collaborators: readonly BoardCollaboratorSummary[];
  filter: CommentFilter;
  loading: boolean;
  error: string | null;
  canComment: boolean;
  canResolve: boolean;
  currentUserId: string | null;
  activeThreadId: string | null;
  pendingAnchor: CommentDraftAnchor | null;
  onClearPendingAnchor: () => void;
  onFilterChange: (filter: CommentFilter) => void;
  onSelectThread: (threadId: string | null) => void;
  onJumpToComment: (comment: CommentSummary) => void;
  onCreateComment: (input: CreateCommentRequest) => Promise<CommentSummary | null>;
  onUpdateComment: (commentId: string, content: string) => Promise<boolean>;
  onDeleteComment: (commentId: string) => Promise<boolean>;
  onResolveComment: (commentId: string) => Promise<boolean>;
  onReopenComment: (commentId: string) => Promise<boolean>;
  onOpenBoards: () => void;
  onClose: () => void;
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

export function CommentsPanel({
  isOpen,
  isServerBoard,
  comments,
  collaborators,
  filter,
  loading,
  error,
  canComment,
  canResolve,
  currentUserId,
  activeThreadId,
  pendingAnchor,
  onClearPendingAnchor,
  onFilterChange,
  onSelectThread,
  onJumpToComment,
  onCreateComment,
  onUpdateComment,
  onDeleteComment,
  onResolveComment,
  onReopenComment,
  onOpenBoards,
  onClose,
}: CommentsPanelProps) {
  const [composerText, setComposerText] = useState("");
  const [replyText, setReplyText] = useState("");
  const [mentionedIds, setMentionedIds] = useState<string[]>([]);
  const [replyMentionedIds, setReplyMentionedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [busy, setBusy] = useState(false);

  if (!isOpen) {
    return null;
  }

  const activeThread = activeThreadId
    ? (comments.find((c) => c.id === activeThreadId) ?? null)
    : null;

  const insertMention = (
    user: BoardCollaboratorSummary["user"],
    isReply: boolean,
  ) => {
    const token = `@${user.displayName} `;
    if (isReply) {
      setReplyText((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}${token}`);
      setReplyMentionedIds((prev) => (prev.includes(user.id) ? prev : [...prev, user.id]));
    } else {
      setComposerText((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}${token}`);
      setMentionedIds((prev) => (prev.includes(user.id) ? prev : [...prev, user.id]));
    }
  };

  const handleSubmitRoot = async () => {
    const trimmed = composerText.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const created = await onCreateComment({
        content: trimmed,
        ...(pendingAnchor?.objectId ? { objectId: pendingAnchor.objectId } : {}),
        ...(pendingAnchor?.position ? { position: pendingAnchor.position } : {}),
        mentionedUserIds: mentionedIds,
      });
      if (created) {
        setComposerText("");
        setMentionedIds([]);
        onClearPendingAnchor();
        onSelectThread(created.id);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitReply = async () => {
    if (!activeThread) return;
    const trimmed = replyText.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const created = await onCreateComment({
        content: trimmed,
        parentId: activeThread.id,
        mentionedUserIds: replyMentionedIds,
      });
      if (created) {
        setReplyText("");
        setReplyMentionedIds([]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (commentId: string) => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const ok = await onUpdateComment(commentId, trimmed);
      if (ok) {
        setEditingId(null);
        setEditDraft("");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="side-drawer" aria-label="Comments and threads">
      <div className="side-drawer-header">
        <div>
          <h2 className="side-drawer-title">
            {activeThread ? "Comment thread" : "Comments"}
          </h2>
          <p className="side-drawer-subtitle">
            {activeThread
              ? `${activeThread.replies.length} ${activeThread.replies.length === 1 ? "reply" : "replies"}`
              : "Pin feedback to objects or the canvas"}
          </p>
        </div>
        <button
          type="button"
          className="minimap-close-btn"
          aria-label="Close comments panel"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>

      {!isServerBoard ? (
        <div className="side-drawer-body">
          <div className="history-local-card">
            <p className="side-drawer-muted">
              Comments and threads are saved on the server so collaborators can reply, mention
              teammates, and resolve discussions.
            </p>
            <button type="button" className="server-btn-primary" onClick={onOpenBoards}>
              Open server boards
            </button>
          </div>
        </div>
      ) : (
        <>
          {error && (
            <div className="server-error-banner side-drawer-banner" role="alert">
              {error}
            </div>
          )}

          {activeThread ? (
            <div className="side-drawer-body">
              <div className="comment-thread-topbar">
                <button
                  type="button"
                  className="server-btn-link"
                  onClick={() => onSelectThread(null)}
                >
                  ← All threads
                </button>
                <div className="comment-thread-actions">
                  {(activeThread.position || activeThread.objectId) && (
                    <button
                      type="button"
                      className="server-btn-secondary"
                      onClick={() => onJumpToComment(activeThread)}
                    >
                      Locate
                    </button>
                  )}
                  {canResolve && (
                    <button
                      type="button"
                      className="server-btn-secondary"
                      disabled={busy}
                      onClick={() =>
                        void (activeThread.resolvedAt
                          ? onReopenComment(activeThread.id)
                          : onResolveComment(activeThread.id))
                      }
                    >
                      {activeThread.resolvedAt ? "Reopen" : "Resolve"}
                    </button>
                  )}
                </div>
              </div>

              <div className="comment-card is-root">
                <div className="comment-card-head">
                  <strong>{activeThread.author?.displayName ?? "Deleted user"}</strong>
                  <span className="comment-time">{formatShortTime(activeThread.createdAt)}</span>
                </div>
                {editingId === activeThread.id ? (
                  <div className="comment-edit-box">
                    <textarea
                      className="server-input comment-textarea"
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                    />
                    <div className="server-actions-row">
                      <button
                        type="button"
                        className="server-btn-primary"
                        disabled={busy}
                        onClick={() => void handleSaveEdit(activeThread.id)}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="server-btn-secondary"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="comment-body">{activeThread.content}</p>
                )}
                {activeThread.author?.id === currentUserId && editingId !== activeThread.id && (
                  <div className="comment-inline-actions">
                    <button
                      type="button"
                      className="server-btn-link"
                      onClick={() => {
                        setEditingId(activeThread.id);
                        setEditDraft(activeThread.content);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="server-btn-link is-danger-text"
                      onClick={() => {
                        void onDeleteComment(activeThread.id).then((ok) => {
                          if (ok) onSelectThread(null);
                        });
                      }}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>

              <div className="comment-replies">
                {activeThread.replies.map((reply) => (
                  <div key={reply.id} className="comment-card is-reply">
                    <div className="comment-card-head">
                      <strong>{reply.author?.displayName ?? "Deleted user"}</strong>
                      <span className="comment-time">{formatShortTime(reply.createdAt)}</span>
                    </div>
                    {editingId === reply.id ? (
                      <div className="comment-edit-box">
                        <textarea
                          className="server-input comment-textarea"
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                        />
                        <div className="server-actions-row">
                          <button
                            type="button"
                            className="server-btn-primary"
                            disabled={busy}
                            onClick={() => void handleSaveEdit(reply.id)}
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className="server-btn-secondary"
                            onClick={() => setEditingId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="comment-body">{reply.content}</p>
                    )}
                    {reply.author?.id === currentUserId && editingId !== reply.id && (
                      <div className="comment-inline-actions">
                        <button
                          type="button"
                          className="server-btn-link"
                          onClick={() => {
                            setEditingId(reply.id);
                            setEditDraft(reply.content);
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="server-btn-link is-danger-text"
                          onClick={() => void onDeleteComment(reply.id)}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {canComment && (
                <div className="comment-composer">
                  <textarea
                    className="server-input comment-textarea"
                    placeholder="Write a reply…"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                  />
                  {collaborators.length > 0 && (
                    <div className="comment-mentions-row" aria-label="Mention collaborator">
                      {collaborators.slice(0, 6).map((c) => (
                        <button
                          key={c.user.id}
                          type="button"
                          className="history-chip"
                          onClick={() => insertMention(c.user, true)}
                        >
                          @{c.user.displayName}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    className="server-btn-primary"
                    disabled={busy || !replyText.trim()}
                    onClick={() => void handleSubmitReply()}
                  >
                    Reply
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="side-drawer-tabs">
                {(
                  [
                    ["false", "Open"],
                    ["true", "Resolved"],
                    ["all", "All"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`server-tab ${filter === value ? "is-active" : ""}`}
                    onClick={() => onFilterChange(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="side-drawer-body">
                {canComment && (
                  <div className="comment-composer">
                    {pendingAnchor && (
                      <div className="comment-anchor-pill">
                        <span>
                          {pendingAnchor.objectId
                            ? `Anchored to ${pendingAnchor.objectLabel ?? "selected object"}`
                            : `Pinned at (${Math.round(pendingAnchor.position?.x ?? 0)}, ${Math.round(pendingAnchor.position?.y ?? 0)})`}
                        </span>
                        <button
                          type="button"
                          className="server-btn-link"
                          onClick={onClearPendingAnchor}
                        >
                          Clear
                        </button>
                      </div>
                    )}
                    <textarea
                      className="server-input comment-textarea"
                      placeholder="Start a new comment thread…"
                      value={composerText}
                      onChange={(e) => setComposerText(e.target.value)}
                    />
                    {collaborators.length > 0 && (
                      <div className="comment-mentions-row" aria-label="Mention collaborator">
                        {collaborators.slice(0, 6).map((c) => (
                          <button
                            key={c.user.id}
                            type="button"
                            className="history-chip"
                            onClick={() => insertMention(c.user, false)}
                          >
                            @{c.user.displayName}
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      className="server-btn-primary"
                      disabled={busy || !composerText.trim()}
                      onClick={() => void handleSubmitRoot()}
                    >
                      Post comment
                    </button>
                  </div>
                )}

                {loading && comments.length === 0 ? (
                  <p className="side-drawer-muted">Loading comments…</p>
                ) : comments.length === 0 ? (
                  <p className="side-drawer-muted">
                    No comments yet. Use the Comment tool (C) or post above to start a thread.
                  </p>
                ) : (
                  <ul className="history-list">
                    {comments.map((comment) => (
                      <li key={comment.id}>
                        <button
                          type="button"
                          className={`comment-thread-card ${comment.resolvedAt ? "is-resolved" : ""}`}
                          onClick={() => onSelectThread(comment.id)}
                        >
                          <div className="comment-card-head">
                            <strong>{comment.author?.displayName ?? "Deleted user"}</strong>
                            <span className="comment-time">
                              {formatShortTime(comment.createdAt)}
                            </span>
                          </div>
                          <p className="comment-preview">{comment.content}</p>
                          <div className="comment-thread-footer">
                            <span>
                              {comment.replies.length}{" "}
                              {comment.replies.length === 1 ? "reply" : "replies"}
                            </span>
                            {comment.resolvedAt && <span className="comment-badge">Resolved</span>}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </>
      )}
    </aside>
  );
}
