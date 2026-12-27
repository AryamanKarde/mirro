import type { ActivityEventSummary, ActivityEventType, BoardVersionSummary } from "@mirro/shared";
import { useCallback, useEffect, useState } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";
import { CloseIcon } from "./Icons.js";

export interface HistoryPanelProps {
  isOpen: boolean;
  isServerBoard: boolean;
  boardId: string | null;
  apiClient: MirroApiClient;
  canRestore?: boolean;
  canUndoAi?: boolean;
  undoableAiJobIds?: ReadonlySet<string>;
  undoLabel?: string | null;
  redoLabel?: string | null;
  onUndo?: () => void;
  onRedo?: () => void;
  onUndoAiJob?: (jobId: string) => Promise<boolean>;
  onVersionRestored?: () => void;
  onClose: () => void;
  onNotify: (tone: "info" | "success" | "warning" | "error", text: string) => void;
}

type HistoryTab = "versions" | "activity";
type ActivityCategory = "all" | "board" | "comments" | "access" | "ai";

const ACTIVITY_LABELS: Partial<Record<ActivityEventType, string>> = {
  BOARD_CREATED: "Board created",
  BOARD_UPDATED: "Board updated",
  BOARD_ACCESS_MODE_CHANGED: "Sharing mode changed",
  BOARD_GRANT_CREATED: "Access granted",
  BOARD_GRANT_ROLES_CHANGED: "Collaborator role changed",
  BOARD_GRANT_REVOKED: "Access revoked",
  BOARD_ARCHIVED: "Board archived",
  BOARD_RESTORED: "Board restored",
  BOARD_MOVED: "Board moved workspace",
  BOARD_DELETED: "Board deleted",
  BOARD_VERSION_RESTORED: "Version restored",
  COMMENT_CREATED: "Comment added",
  COMMENT_REPLIED: "Replied to thread",
  COMMENT_UPDATED: "Comment edited",
  COMMENT_DELETED: "Comment deleted",
  COMMENT_RESOLVED: "Thread resolved",
  COMMENT_REOPENED: "Thread reopened",
  SHARE_LINK_CREATED: "Share link created",
  SHARE_LINK_REVOKED: "Share link revoked",
  INVITATION_CREATED: "Invitation sent",
  INVITATION_ACCEPTED: "Invitation accepted",
  INVITATION_REVOKED: "Invitation revoked",
  AI_JOB_CREATED: "AI job requested",
  AI_JOB_CANCELLED: "AI job cancelled",
  AI_JOB_APPLIED: "AI changes applied",
  AI_JOB_REJECTED: "AI proposal rejected",
  AI_JOB_REVERTED: "AI changes undone",
};

function matchesCategory(type: ActivityEventType, category: ActivityCategory): boolean {
  if (category === "all") return true;
  if (category === "comments") return type.startsWith("COMMENT_");
  if (category === "ai") return type.startsWith("AI_");
  if (category === "access") {
    return (
      type.includes("GRANT") ||
      type.includes("SHARE_LINK") ||
      type.includes("INVITATION") ||
      type.includes("ACCESS_MODE") ||
      type.includes("ROLE")
    );
  }
  return type.startsWith("BOARD_") && !type.includes("GRANT") && !type.includes("ACCESS_MODE");
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  return `${date.toLocaleDateString()} · ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

export function HistoryPanel({
  isOpen,
  isServerBoard,
  boardId,
  apiClient,
  canRestore = false,
  canUndoAi = false,
  undoableAiJobIds,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  onUndoAiJob,
  onVersionRestored,
  onClose,
  onNotify,
}: HistoryPanelProps) {
  const [tab, setTab] = useState<HistoryTab>("activity");
  const [versions, setVersions] = useState<BoardVersionSummary[]>([]);
  const [events, setEvents] = useState<ActivityEventSummary[]>([]);
  const [activityPage, setActivityPage] = useState(1);
  const [activityTotalPages, setActivityTotalPages] = useState(1);
  const [category, setCategory] = useState<ActivityCategory>("all");
  const [labelDraft, setLabelDraft] = useState("");
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!isOpen || !isServerBoard || !boardId || !apiClient.hasAuth()) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [verRes, actRes] = await Promise.all([
        apiClient.listBoardVersions(boardId, 1, 30),
        apiClient.listBoardActivity(boardId, { page: 1, limit: 30 }),
      ]);
      setVersions(verRes.versions);
      setEvents(actRes.events);
      setActivityPage(1);
      setActivityTotalPages(actRes.pagination.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load board history.");
    } finally {
      setLoading(false);
    }
  }, [apiClient, boardId, isOpen, isServerBoard]);

  useEffect(() => {
    if (!isOpen || !isServerBoard || !boardId || !apiClient.hasAuth()) {
      return;
    }
    let active = true;
    queueMicrotask(() => {
      if (active) {
        void loadData();
      }
    });
    return () => {
      active = false;
    };
  }, [apiClient, boardId, isOpen, isServerBoard, loadData]);

  if (!isOpen) {
    return null;
  }

  const handleLoadMoreActivity = async () => {
    if (!boardId || activityPage >= activityTotalPages) return;
    setLoading(true);
    try {
      const nextPage = activityPage + 1;
      const res = await apiClient.listBoardActivity(boardId, { page: nextPage, limit: 30 });
      setEvents((prev) => [...prev, ...res.events]);
      setActivityPage(nextPage);
      setActivityTotalPages(res.pagination.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load more activity.");
    } finally {
      setLoading(false);
    }
  };

  const handleSaveVersion = async () => {
    if (!boardId) return;
    setSaving(true);
    setError(null);
    try {
      const trimmed = labelDraft.trim();
      const res = await apiClient.createBoardVersion(boardId, trimmed || undefined);
      setLabelDraft("");
      onNotify("success", `Saved version v${res.version.version}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save version checkpoint.");
    } finally {
      setSaving(false);
    }
  };

  const handleRestore = async (version: BoardVersionSummary) => {
    if (!boardId) return;
    setSaving(true);
    setError(null);
    try {
      await apiClient.restoreBoardVersion(boardId, version.id);
      setConfirmRestoreId(null);
      onNotify("success", `Restored board to v${version.version}`);
      onVersionRestored?.();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to restore version.");
    } finally {
      setSaving(false);
    }
  };

  const filteredEvents = events.filter((event) => matchesCategory(event.type, category));

  return (
    <aside className="side-drawer" aria-label="History of changes">
      <div className="side-drawer-header">
        <div>
          <h2 className="side-drawer-title">History</h2>
          <p className="side-drawer-subtitle">
            {isServerBoard ? "Versions and audit log of all changes" : "Local undo & redo actions"}
          </p>
        </div>
        <button
          type="button"
          className="minimap-close-btn"
          aria-label="Close history panel"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>

      {!isServerBoard ? (
        <div className="side-drawer-body">
          <div className="history-local-card">
            <p className="side-drawer-muted">
              Sign in and open a server board to view full version snapshots and collaborator
              change history. In local mode, you can step through recent edits:
            </p>
            <div className="server-actions-row">
              <button
                type="button"
                className="server-btn-secondary"
                disabled={!undoLabel}
                onClick={onUndo}
              >
                Undo{undoLabel ? `: ${undoLabel}` : ""}
              </button>
              <button
                type="button"
                className="server-btn-secondary"
                disabled={!redoLabel}
                onClick={onRedo}
              >
                Redo{redoLabel ? `: ${redoLabel}` : ""}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="side-drawer-tabs">
            <button
              type="button"
              className={`server-tab ${tab === "activity" ? "is-active" : ""}`}
              onClick={() => setTab("activity")}
            >
              Changes ({events.length})
            </button>
            <button
              type="button"
              className={`server-tab ${tab === "versions" ? "is-active" : ""}`}
              onClick={() => setTab("versions")}
            >
              Versions ({versions.length})
            </button>
          </div>

          {error && (
            <div className="server-error-banner side-drawer-banner" role="alert">
              {error}
            </div>
          )}

          <div className="side-drawer-body">
            {tab === "activity" ? (
              <>
                <div className="history-filter-row" role="group" aria-label="Filter history">
                  {(["all", "board", "comments", "access", "ai"] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={`history-chip ${category === cat ? "is-active" : ""}`}
                      onClick={() => setCategory(cat)}
                    >
                      {cat === "all"
                        ? "All"
                        : cat === "ai"
                          ? "AI"
                          : cat.charAt(0).toUpperCase() + cat.slice(1)}
                    </button>
                  ))}
                </div>

                {loading && events.length === 0 ? (
                  <p className="side-drawer-muted">Loading change history…</p>
                ) : filteredEvents.length === 0 ? (
                  <p className="side-drawer-muted">No recorded changes match this filter.</p>
                ) : (
                  <ul className="history-list">
                    {filteredEvents.map((event) => {
                      const canUndoEvent =
                        canUndoAi &&
                        onUndoAiJob &&
                        event.type === "AI_JOB_APPLIED" &&
                        typeof event.entityId === "string" &&
                        (undoableAiJobIds ? undoableAiJobIds.has(event.entityId) : false);
                      return (
                        <li key={event.id} className="history-item">
                          <div className="history-version-row">
                            <div>
                              <div className="history-item-title">
                                {ACTIVITY_LABELS[event.type] ?? event.type}
                              </div>
                              <div className="history-item-meta">
                                <span>{event.actor?.displayName ?? "System"}</span>
                                <span>·</span>
                                <span>{formatTimestamp(event.createdAt)}</span>
                              </div>
                            </div>
                            {canUndoEvent && event.entityId && (
                              <button
                                type="button"
                                className="server-btn-secondary history-undo-ai-btn"
                                disabled={saving}
                                onClick={() => {
                                  const targetJobId = event.entityId;
                                  if (!targetJobId) return;
                                  setSaving(true);
                                  setError(null);
                                  void onUndoAiJob(targetJobId)
                                    .then((ok) => {
                                      if (ok) {
                                        return loadData();
                                      }
                                      return undefined;
                                    })
                                    .finally(() => {
                                      setSaving(false);
                                    });
                                }}
                              >
                                Undo
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {activityPage < activityTotalPages && (
                  <button
                    type="button"
                    className="server-btn-secondary history-load-more"
                    disabled={loading}
                    onClick={() => void handleLoadMoreActivity()}
                  >
                    {loading ? "Loading…" : "Load older changes"}
                  </button>
                )}
              </>
            ) : (
              <>
                {canRestore && (
                  <div className="history-checkpoint-form">
                    <input
                      type="text"
                      className="server-input"
                      placeholder="Checkpoint label (optional)…"
                      value={labelDraft}
                      onChange={(e) => setLabelDraft(e.target.value)}
                    />
                    <button
                      type="button"
                      className="server-btn-primary"
                      disabled={saving}
                      onClick={() => void handleSaveVersion()}
                    >
                      Save
                    </button>
                  </div>
                )}

                {loading && versions.length === 0 ? (
                  <p className="side-drawer-muted">Loading version snapshots…</p>
                ) : versions.length === 0 ? (
                  <p className="side-drawer-muted">No saved version snapshots yet.</p>
                ) : (
                  <ul className="history-list">
                    {versions.map((ver) => (
                      <li key={ver.id} className="history-item">
                        <div className="history-version-row">
                          <div>
                            <div className="history-item-title">
                              v{ver.version} {ver.label ? `— ${ver.label}` : ""}
                            </div>
                            <div className="history-item-meta">
                              {formatTimestamp(ver.createdAt)}
                            </div>
                          </div>
                          {canRestore && (
                            <button
                              type="button"
                              className={`server-btn-secondary ${confirmRestoreId === ver.id ? "is-danger-outline" : ""}`}
                              disabled={saving}
                              onClick={() => {
                                if (confirmRestoreId === ver.id) {
                                  void handleRestore(ver);
                                } else {
                                  setConfirmRestoreId(ver.id);
                                }
                              }}
                            >
                              {confirmRestoreId === ver.id ? "Confirm?" : "Restore"}
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
