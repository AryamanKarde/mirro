import { BOARD_TEMPLATES } from "@mirro/canvas-engine";
import type {
  BoardSummary,
  BoardTemplateId,
  InvitationSummary,
  NotificationSummary,
  PublicUser,
  WorkspaceSummary,
} from "@mirro/shared";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";
import type { LocalBoardRepository } from "../persistence/local-board-repository.js";
import {
  hasPendingLocalBoardMigration,
  migrateLocalBoardToServer,
} from "../persistence/local-migration.js";
import type { NotificationsController } from "../notifications/useNotifications.js";
import { CloseIcon } from "./Icons.js";
import { NotificationsListView } from "./NotificationsPanel.js";
import { WorkspaceMembersModal } from "./WorkspaceMembersModal.js";

export type ServerBoardsTab = "all" | "favorites" | "recent" | "archived" | "invitations" | "notifications";

export interface ServerBoardsModalProps {
  isOpen: boolean;
  apiClient: MirroApiClient;
  localRepository: LocalBoardRepository;
  localBoardId: string;
  activeServerBoardId: string | null;
  pendingInviteToken?: string | null;
  initialTab?: ServerBoardsTab | null;
  onClearInitialTab?: () => void;
  notifications?: NotificationsController;
  onSelectNotification?: (notification: NotificationSummary) => void;
  onClearPendingInviteToken?: () => void;
  onClose: () => void;
  onOpenBoard: (boardId: string | null) => void;
  onNotify: (tone: "info" | "success" | "warning" | "error", text: string) => void;
}

type BoardViewTab = ServerBoardsTab;

export function ServerBoardsModal({
  isOpen,
  apiClient,
  localRepository,
  localBoardId,
  activeServerBoardId,
  pendingInviteToken = null,
  initialTab = null,
  onClearInitialTab,
  notifications,
  onSelectNotification,
  onClearPendingInviteToken,
  onClose,
  onOpenBoard,
  onNotify,
}: ServerBoardsModalProps) {
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>("");
  const [workspaceFilterId, setWorkspaceFilterId] = useState<string>("");
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [viewTab, setViewTab] = useState<BoardViewTab>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [newBoardTemplateId, setNewBoardTemplateId] = useState<BoardTemplateId | "">("");
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [showNewWorkspace, setShowNewWorkspace] = useState(false);
  const [renamingWorkspaceId, setRenamingWorkspaceId] = useState<string | null>(null);
  const [workspaceRenameDraft, setWorkspaceRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [myInvitations, setMyInvitations] = useState<InvitationSummary[]>([]);
  const [pasteInviteToken, setPasteInviteToken] = useState("");
  const [membersWorkspace, setMembersWorkspace] = useState<WorkspaceSummary | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canMigrateLocal, setCanMigrateLocal] = useState(false);
  const [migrating, setMigrating] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (isOpen && initialTab) {
      queueMicrotask(() => {
        setViewTab(initialTab);
        onClearInitialTab?.();
      });
    }
  }, [initialTab, isOpen, onClearInitialTab]);

  const loadAccountAndBoards = useCallback(async () => {
    if (!apiClient.hasAuth()) {
      setUser(null);
      setWorkspaces([]);
      setBoards([]);
      return;
    }
    setLoadingData(true);
    setError(null);
    try {
      const [meRes, wsRes, boardsRes, invRes] = await Promise.all([
        apiClient.getMe(),
        apiClient.listWorkspaces(1, 50),
        apiClient.listBoards({
          archived: viewTab === "archived" ? "true" : "false",
          ...(viewTab === "favorites" ? { favorite: "true" as const } : {}),
          ...(viewTab === "recent" ? { recent: "true" as const, sort: "recent" as const } : {}),
          ...(workspaceFilterId ? { workspaceId: workspaceFilterId } : {}),
          ...(debouncedSearch ? { search: debouncedSearch } : {}),
          page: 1,
          limit: 50,
        }),
        apiClient.listMyInvitations().catch(() => ({ invitations: [] })),
      ]);
      setUser(meRes.user);
      setWorkspaces(wsRes.workspaces);
      setSelectedWorkspaceId((current) =>
        current && wsRes.workspaces.some((w) => w.id === current)
          ? current
          : (wsRes.workspaces[0]?.id ?? ""),
      );
      setBoards(boardsRes.boards);
      setMyInvitations(invRes.invitations);
      setCanMigrateLocal(hasPendingLocalBoardMigration(localRepository, localBoardId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load boards from server.");
    } finally {
      setLoadingData(false);
    }
  }, [apiClient, debouncedSearch, localBoardId, localRepository, viewTab, workspaceFilterId]);

  useEffect(() => {
    if (!isOpen || !apiClient.hasAuth()) {
      return;
    }
    let active = true;
    queueMicrotask(() => {
      if (active) {
        void loadAccountAndBoards();
      }
    });
    return () => {
      active = false;
    };
  }, [apiClient, isOpen, loadAccountAndBoards]);

  if (!isOpen) {
    return null;
  }

  const handleAuthSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setAuthBusy(true);
    setError(null);
    try {
      if (authMode === "login") {
        await apiClient.login({ email: email.trim(), password });
      } else {
        await apiClient.register({
          email: email.trim(),
          password,
          displayName: displayName.trim() || email.trim(),
        });
      }
      setPassword("");
      if (pendingInviteToken) {
        try {
          const accepted = await apiClient.acceptInvitationByToken(pendingInviteToken);
          onClearPendingInviteToken?.();
          onNotify(
            "success",
            accepted.invitation.targetType === "BOARD"
              ? `Joined board "${accepted.invitation.boardTitle ?? "board"}"`
              : `Joined workspace "${accepted.invitation.workspaceName ?? "workspace"}"`,
          );
          if (accepted.invitation.boardId) {
            onOpenBoard(accepted.invitation.boardId);
            onClose();
            return;
          }
        } catch (invErr) {
          onNotify(
            "error",
            invErr instanceof Error ? invErr.message : "Could not accept invitation token.",
          );
        }
      }
      await loadAccountAndBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    setError(null);
    await apiClient.logout();
    setUser(null);
    setWorkspaces([]);
    setBoards([]);
    if (activeServerBoardId) {
      onOpenBoard(null);
    }
  };

  const ensureWorkspace = async (): Promise<string> => {
    if (selectedWorkspaceId) {
      return selectedWorkspaceId;
    }
    const created = await apiClient.createWorkspace("My Workspace");
    setWorkspaces([created.workspace]);
    setSelectedWorkspaceId(created.workspace.id);
    return created.workspace.id;
  };

  const handleCreateWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    const name = newWorkspaceName.trim();
    if (!name) return;
    setError(null);
    try {
      const created = await apiClient.createWorkspace(name);
      setNewWorkspaceName("");
      setShowNewWorkspace(false);
      setSelectedWorkspaceId(created.workspace.id);
      setWorkspaceFilterId(created.workspace.id);
      onNotify("success", `Created workspace "${created.workspace.name}"`);
      await loadAccountAndBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create workspace.");
    }
  };

  const handleRenameWorkspace = async (workspaceId: string) => {
    const name = workspaceRenameDraft.trim();
    if (!name) return;
    setError(null);
    try {
      await apiClient.updateWorkspace(workspaceId, name);
      setRenamingWorkspaceId(null);
      setWorkspaceRenameDraft("");
      onNotify("success", `Renamed workspace to "${name}"`);
      await loadAccountAndBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rename workspace.");
    }
  };

  const handleCreateBoard = async (event: FormEvent) => {
    event.preventDefault();
    const templateObj = newBoardTemplateId
      ? BOARD_TEMPLATES.find((t) => t.id === newBoardTemplateId)
      : undefined;
    const title = newBoardTitle.trim() || templateObj?.defaultTitle || "";
    if (!title) {
      return;
    }
    setError(null);
    try {
      const wsId = await ensureWorkspace();
      const created = await apiClient.createBoard(wsId, {
        title,
        ...(newBoardTemplateId ? { templateId: newBoardTemplateId } : {}),
      });
      setNewBoardTitle("");
      setNewBoardTemplateId("");
      onNotify("success", `Created board "${created.board.title}"`);
      onOpenBoard(created.board.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create board.");
    }
  };

  const handleMigrateLocal = async () => {
    setMigrating(true);
    setError(null);
    try {
      const wsId = await ensureWorkspace();
      const result = await migrateLocalBoardToServer({
        localRepository,
        localBoardId,
        apiClient,
        workspaceId: wsId,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setCanMigrateLocal(false);
      onNotify(
        "success",
        `Migrated ${result.objectCount} objects to "${result.board.title}".`,
      );
      onOpenBoard(result.board.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Migration failed.");
    } finally {
      setMigrating(false);
    }
  };

  const handleToggleFavorite = async (board: BoardSummary) => {
    setError(null);
    try {
      if (board.isFavorite) {
        await apiClient.unfavoriteBoard(board.id);
      } else {
        await apiClient.favoriteBoard(board.id);
      }
      await loadAccountAndBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update favorite.");
    }
  };

  const handleMoveBoard = async (board: BoardSummary, targetWorkspaceId: string) => {
    if (!targetWorkspaceId || targetWorkspaceId === board.workspaceId) return;
    setError(null);
    try {
      await apiClient.moveBoard(board.id, targetWorkspaceId);
      onNotify("success", `Moved "${board.title}"`);
      await loadAccountAndBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to move board.");
    }
  };

  const handleDuplicate = async (boardId: string) => {
    setError(null);
    try {
      const res = await apiClient.duplicateBoard(boardId);
      onNotify("success", `Duplicated as "${res.board.title}"`);
      await loadAccountAndBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to duplicate board.");
    }
  };

  const handleToggleArchive = async (board: BoardSummary) => {
    setError(null);
    try {
      if (board.archivedAt) {
        await apiClient.restoreBoard(board.id);
        onNotify("success", `Restored "${board.title}"`);
      } else {
        await apiClient.archiveBoard(board.id);
        onNotify("info", `Archived "${board.title}"`);
      }
      await loadAccountAndBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update archive status.");
    }
  };

  const handleDeleteBoard = async (board: BoardSummary) => {
    if (confirmDeleteId !== board.id) {
      setConfirmDeleteId(board.id);
      return;
    }
    setError(null);
    try {
      await apiClient.deleteBoard(board.id);
      setConfirmDeleteId(null);
      if (activeServerBoardId === board.id) {
        onOpenBoard(null);
      }
      onNotify("info", `Deleted "${board.title}"`);
      await loadAccountAndBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete board.");
    }
  };

  const handleAcceptInviteById = async (inv: InvitationSummary) => {
    setError(null);
    try {
      const res = await apiClient.acceptInvitationById(inv.id);
      onNotify(
        "success",
        res.invitation.targetType === "BOARD"
          ? `Joined board "${res.invitation.boardTitle ?? "board"}"`
          : `Joined workspace "${res.invitation.workspaceName ?? "workspace"}"`,
      );
      await loadAccountAndBoards();
      if (res.invitation.boardId) {
        onOpenBoard(res.invitation.boardId);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to accept invitation.");
    }
  };

  const handleAcceptPastedToken = async (event: FormEvent) => {
    event.preventDefault();
    const raw = pasteInviteToken.trim();
    if (!raw) return;
    const tokenMatch = /[?&]invite=([^&]+)/.exec(raw);
    const token = tokenMatch?.[1] ? decodeURIComponent(tokenMatch[1]) : raw;
    setError(null);
    try {
      const res = await apiClient.acceptInvitationByToken(token);
      setPasteInviteToken("");
      onNotify(
        "success",
        res.invitation.targetType === "BOARD"
          ? `Joined board "${res.invitation.boardTitle ?? "board"}"`
          : `Joined workspace "${res.invitation.workspaceName ?? "workspace"}"`,
      );
      await loadAccountAndBoards();
      if (res.invitation.boardId) {
        onOpenBoard(res.invitation.boardId);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to accept invitation token.");
    }
  };

  const activeFilterWorkspace = workspaceFilterId
    ? workspaces.find((w) => w.id === workspaceFilterId)
    : undefined;
  const membersTargetWorkspace =
    activeFilterWorkspace ?? workspaces.find((w) => w.id === selectedWorkspaceId) ?? workspaces[0];
  const pendingInviteCount = myInvitations.filter((i) => i.status === "PENDING").length;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="shortcuts-modal server-boards-modal is-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="server-boards-title"
      >
        <div className="shortcuts-modal-header">
          <div>
            <h2 id="server-boards-title" className="shortcuts-modal-title">
              Boards & Workspaces
            </h2>
            <p className="shortcuts-modal-subtitle">
              {user
                ? `Signed in as ${user.displayName} (${user.email})`
                : "Sign in to save, organize, and sync boards on the Mirro server."}
            </p>
          </div>
          <button
            type="button"
            className="minimap-close-btn"
            aria-label="Close server boards"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        {error && (
          <div className="server-error-banner" role="alert">
            {error}
          </div>
        )}

        {!user ? (
          <form className="server-auth-form" onSubmit={(e) => void handleAuthSubmit(e)}>
            {pendingInviteToken && (
              <div className="server-migration-banner">
                <span>Sign in or create an account with the invited email to accept your invitation.</span>
              </div>
            )}
            <div className="server-tabs">
              <button
                type="button"
                className={`server-tab ${authMode === "login" ? "is-active" : ""}`}
                onClick={() => setAuthMode("login")}
              >
                Sign in
              </button>
              <button
                type="button"
                className={`server-tab ${authMode === "register" ? "is-active" : ""}`}
                onClick={() => setAuthMode("register")}
              >
                Create account
              </button>
            </div>

            {authMode === "register" && (
              <input
                type="text"
                className="server-input"
                placeholder="Display name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
            )}
            <input
              type="email"
              className="server-input"
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <input
              type="password"
              className="server-input"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={authMode === "register" ? 8 : 1}
            />
            <div className="server-actions-row">
              <button type="submit" className="server-btn-primary" disabled={authBusy}>
                {authBusy ? "Please wait…" : authMode === "login" ? "Sign in" : "Create account"}
              </button>
              <button
                type="button"
                className="server-btn-secondary"
                onClick={() => {
                  onOpenBoard(null);
                  onClose();
                }}
              >
                Stay in local mode
              </button>
            </div>
          </form>
        ) : (
          <div className="server-boards-content">
            {canMigrateLocal && (
              <div className="server-migration-banner">
                <span>Unmigrated local board data found in this browser.</span>
                <button
                  type="button"
                  className="server-btn-primary"
                  disabled={migrating}
                  onClick={() => void handleMigrateLocal()}
                >
                  {migrating ? "Migrating…" : "Migrate to server"}
                </button>
              </div>
            )}

            {/* Workspace filter & create/rename row */}
            <div className="server-workspace-bar">
              <select
                className="server-input server-select"
                value={workspaceFilterId}
                onChange={(e) => {
                  setWorkspaceFilterId(e.target.value);
                  if (e.target.value) {
                    setSelectedWorkspaceId(e.target.value);
                  }
                }}
                aria-label="Filter by workspace"
              >
                <option value="">All workspaces</option>
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name}
                  </option>
                ))}
              </select>
              {activeFilterWorkspace && renamingWorkspaceId !== activeFilterWorkspace.id && (
                <button
                  type="button"
                  className="server-btn-secondary"
                  onClick={() => {
                    setRenamingWorkspaceId(activeFilterWorkspace.id);
                    setWorkspaceRenameDraft(activeFilterWorkspace.name);
                  }}
                >
                  Rename
                </button>
              )}
              {membersTargetWorkspace && (
                <button
                  type="button"
                  className="server-btn-secondary"
                  onClick={() => setMembersWorkspace(membersTargetWorkspace)}
                >
                  Members
                </button>
              )}
              <button
                type="button"
                className="server-btn-secondary"
                onClick={() => setShowNewWorkspace((v) => !v)}
              >
                + Workspace
              </button>
              <input
                type="search"
                className="server-input server-search-input"
                placeholder="Search boards…"
                aria-label="Search boards"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>

            {showNewWorkspace && (
              <form className="server-create-row" onSubmit={(e) => void handleCreateWorkspace(e)}>
                <input
                  type="text"
                  className="server-input"
                  placeholder="Workspace name…"
                  value={newWorkspaceName}
                  onChange={(e) => setNewWorkspaceName(e.target.value)}
                  required
                />
                <button type="submit" className="server-btn-primary">
                  Create workspace
                </button>
                <button
                  type="button"
                  className="server-btn-secondary"
                  onClick={() => setShowNewWorkspace(false)}
                >
                  Cancel
                </button>
              </form>
            )}

            {renamingWorkspaceId && (
              <div className="server-create-row">
                <input
                  type="text"
                  className="server-input"
                  value={workspaceRenameDraft}
                  onChange={(e) => setWorkspaceRenameDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="server-btn-primary"
                  onClick={() => void handleRenameWorkspace(renamingWorkspaceId)}
                >
                  Save name
                </button>
                <button
                  type="button"
                  className="server-btn-secondary"
                  onClick={() => setRenamingWorkspaceId(null)}
                >
                  Cancel
                </button>
              </div>
            )}

            {/* Create board row with optional template selector */}
            <form className="server-create-row" onSubmit={(e) => void handleCreateBoard(e)}>
              {workspaces.length > 1 && (
                <select
                  className="server-input server-select"
                  value={selectedWorkspaceId}
                  onChange={(e) => setSelectedWorkspaceId(e.target.value)}
                  aria-label="Destination workspace"
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              )}
              <select
                className="server-input server-select"
                value={newBoardTemplateId}
                onChange={(e) => setNewBoardTemplateId(e.target.value as BoardTemplateId | "")}
                aria-label="Template"
              >
                <option value="">Blank board</option>
                {BOARD_TEMPLATES.map((t) => (
                  <option key={t.id} value={t.id}>
                    Template: {t.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="server-input"
                placeholder="New board title…"
                value={newBoardTitle}
                onChange={(e) => setNewBoardTitle(e.target.value)}
              />
              <button
                type="submit"
                className="server-btn-primary"
                disabled={!newBoardTitle.trim() && !newBoardTemplateId}
              >
                Create
              </button>
            </form>

            <div className="server-tabs-row">
              <div className="server-tabs" role="tablist" aria-label="Board filters">
                {(
                  [
                    ["all", "All"],
                    ["favorites", "Favorites"],
                    ["recent", "Recent"],
                    ["archived", "Archived"],
                    ["invitations", pendingInviteCount > 0 ? `Invitations (${pendingInviteCount})` : "Invitations"],
                    ...(notifications
                      ? ([
                          [
                            "notifications",
                            notifications.unreadCount > 0
                              ? `Notifications (${notifications.unreadCount})`
                              : "Notifications",
                          ],
                        ] as const)
                      : []),
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={viewTab === key}
                    className={`server-tab ${viewTab === key ? "is-active" : ""}`}
                    onClick={() => setViewTab(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="server-header-links">
                {activeServerBoardId && (
                  <button
                    type="button"
                    className="server-btn-link"
                    onClick={() => {
                      onOpenBoard(null);
                      onClose();
                    }}
                  >
                    Open local board
                  </button>
                )}
                <button type="button" className="server-btn-link" onClick={() => void handleLogout()}>
                  Sign out
                </button>
              </div>
            </div>

            {viewTab === "notifications" && notifications ? (
              <div className="share-modal-body">
                <NotificationsListView
                  isAuthenticated={notifications.isAuthenticated}
                  notifications={notifications.notifications}
                  unreadCount={notifications.unreadCount}
                  filter={notifications.filter}
                  loading={notifications.loading}
                  loadingMore={notifications.loadingMore}
                  error={notifications.error}
                  hasMore={notifications.hasMore}
                  onFilterChange={notifications.setFilter}
                  onMarkRead={(id) => void notifications.markRead(id)}
                  onMarkAllRead={() => void notifications.markAllRead()}
                  onSelectNotification={(item) => {
                    onSelectNotification?.(item);
                  }}
                  onLoadMore={() => void notifications.loadMore()}
                  onOpenSignIn={() => setViewTab("all")}
                />
              </div>
            ) : viewTab === "invitations" ? (
              <div className="share-modal-body">
                <form className="server-create-row" onSubmit={(e) => void handleAcceptPastedToken(e)}>
                  <input
                    type="text"
                    className="server-input"
                    placeholder="Paste invite token or ?invite= link…"
                    value={pasteInviteToken}
                    onChange={(e) => setPasteInviteToken(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="server-btn-primary"
                    disabled={!pasteInviteToken.trim()}
                  >
                    Accept token
                  </button>
                </form>
                {myInvitations.length === 0 ? (
                  <p className="server-empty-text">No pending invitations for your email.</p>
                ) : (
                  <ul className="server-board-list">
                    {myInvitations.map((inv) => (
                      <li key={inv.id} className="server-board-row share-member-row">
                        <div className="share-member-info">
                          <span className="server-board-name">
                            {inv.targetType === "BOARD"
                              ? `Board: ${inv.boardTitle ?? inv.boardId}`
                              : `Workspace: ${inv.workspaceName ?? inv.workspaceId}`}
                          </span>
                          <span className="server-board-meta">
                            Role: {inv.roleCode} · Invited by{" "}
                            {inv.invitedBy?.displayName ?? "Unknown"} · Expires{" "}
                            {new Date(inv.expiresAt).toLocaleDateString()}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="server-btn-primary"
                          onClick={() => void handleAcceptInviteById(inv)}
                        >
                          Accept
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : loadingData ? (
              <p className="server-empty-text">Loading boards…</p>
            ) : boards.length === 0 ? (
              <p className="server-empty-text">
                {debouncedSearch
                  ? `No boards matching "${debouncedSearch}".`
                  : viewTab === "favorites"
                    ? "No favorite boards yet. Star a board to pin it here."
                    : viewTab === "recent"
                      ? "No recently opened boards yet."
                      : viewTab === "archived"
                        ? "No archived boards."
                        : "No server boards yet."}
              </p>
            ) : (
              <ul className="server-board-list">
                {boards.map((board) => (
                  <li
                    key={board.id}
                    className={`server-board-row ${board.id === activeServerBoardId ? "is-current" : ""}`}
                  >
                    <button
                      type="button"
                      className={`board-fav-btn ${board.isFavorite ? "is-fav" : ""}`}
                      aria-label={board.isFavorite ? "Remove from favorites" : "Add to favorites"}
                      title={board.isFavorite ? "Unfavorite" : "Favorite"}
                      onClick={() => void handleToggleFavorite(board)}
                    >
                      {board.isFavorite ? "★" : "☆"}
                    </button>
                    <button
                      type="button"
                      className="server-board-open"
                      onClick={() => {
                        onOpenBoard(board.id);
                        onClose();
                      }}
                    >
                      <span className="server-board-name">{board.title}</span>
                      <span className="server-board-meta">
                        {board.workspaceName ? `${board.workspaceName} · ` : ""}
                        {board.accessMode} · Updated {new Date(board.updatedAt).toLocaleDateString()}
                      </span>
                    </button>
                    <div className="server-board-actions">
                      {workspaces.length > 1 && (
                        <select
                          className="server-input server-move-select"
                          aria-label={`Move ${board.title} to workspace`}
                          value={board.workspaceId}
                          onChange={(e) => void handleMoveBoard(board, e.target.value)}
                        >
                          {workspaces.map((ws) => (
                            <option key={ws.id} value={ws.id}>
                              {ws.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        className="server-btn-secondary"
                        onClick={() => void handleDuplicate(board.id)}
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        className="server-btn-secondary"
                        onClick={() => void handleToggleArchive(board)}
                      >
                        {board.archivedAt ? "Restore" : "Archive"}
                      </button>
                      <button
                        type="button"
                        className={`server-btn-secondary ${confirmDeleteId === board.id ? "is-danger-outline" : ""}`}
                        onClick={() => void handleDeleteBoard(board)}
                      >
                        {confirmDeleteId === board.id ? "Confirm" : "Delete"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <WorkspaceMembersModal
        isOpen={Boolean(membersWorkspace)}
        workspace={membersWorkspace}
        apiClient={apiClient}
        onClose={() => setMembersWorkspace(null)}
        onNotify={onNotify}
      />
    </div>
  );
}
