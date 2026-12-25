import type { BoardSummary, PublicUser, WorkspaceSummary } from "@mirro/shared";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { MirroApiClient } from "../api/mirro-api-client.js";
import type { LocalBoardRepository } from "../persistence/local-board-repository.js";
import {
  hasPendingLocalBoardMigration,
  migrateLocalBoardToServer,
} from "../persistence/local-migration.js";
import { CloseIcon } from "./Icons.js";

export interface ServerBoardsModalProps {
  isOpen: boolean;
  apiClient: MirroApiClient;
  localRepository: LocalBoardRepository;
  localBoardId: string;
  activeServerBoardId: string | null;
  onClose: () => void;
  onOpenBoard: (boardId: string | null) => void;
  onNotify: (tone: "info" | "success" | "warning" | "error", text: string) => void;
}

export function ServerBoardsModal({
  isOpen,
  apiClient,
  localRepository,
  localBoardId,
  activeServerBoardId,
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
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [archivedFilter, setArchivedFilter] = useState<"false" | "true">("false");
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canMigrateLocal, setCanMigrateLocal] = useState(false);
  const [migrating, setMigrating] = useState(false);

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
      const [meRes, wsRes, boardsRes] = await Promise.all([
        apiClient.getMe(),
        apiClient.listWorkspaces(1, 50),
        apiClient.listBoards({ archived: archivedFilter, page: 1, limit: 50 }),
      ]);
      setUser(meRes.user);
      setWorkspaces(wsRes.workspaces);
      setSelectedWorkspaceId((current) =>
        current && wsRes.workspaces.some((w) => w.id === current)
          ? current
          : (wsRes.workspaces[0]?.id ?? ""),
      );
      setBoards(boardsRes.boards);
      setCanMigrateLocal(hasPendingLocalBoardMigration(localRepository, localBoardId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load boards from server.");
    } finally {
      setLoadingData(false);
    }
  }, [apiClient, archivedFilter, localBoardId, localRepository]);

  useEffect(() => {
    if (!isOpen || !apiClient.hasAuth()) {
      return;
    }
    let cancelled = false;
    void Promise.all([
      apiClient.getMe(),
      apiClient.listWorkspaces(1, 50),
      apiClient.listBoards({ archived: archivedFilter, page: 1, limit: 50 }),
    ]).then(
      ([meRes, wsRes, boardsRes]) => {
        if (cancelled) {
          return;
        }
        setUser(meRes.user);
        setWorkspaces(wsRes.workspaces);
        setSelectedWorkspaceId((current) =>
          current && wsRes.workspaces.some((w) => w.id === current)
            ? current
            : (wsRes.workspaces[0]?.id ?? ""),
        );
        setBoards(boardsRes.boards);
        setCanMigrateLocal(hasPendingLocalBoardMigration(localRepository, localBoardId));
        setError(null);
      },
      (err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load boards from server.");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiClient, archivedFilter, isOpen, localBoardId, localRepository]);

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

  const handleCreateBoard = async (event: FormEvent) => {
    event.preventDefault();
    const title = newBoardTitle.trim();
    if (!title) {
      return;
    }
    setError(null);
    try {
      const wsId = await ensureWorkspace();
      const created = await apiClient.createBoard(wsId, { title });
      setNewBoardTitle("");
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
        className="shortcuts-modal server-boards-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="server-boards-title"
      >
        <div className="shortcuts-modal-header">
          <div>
            <h2 id="server-boards-title" className="shortcuts-modal-title">
              Server boards
            </h2>
            <p className="shortcuts-modal-subtitle">
              {user
                ? `Signed in as ${user.displayName} (${user.email})`
                : "Sign in to save, manage, and sync boards on the Mirro server."}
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

            <form className="server-create-row" onSubmit={(e) => void handleCreateBoard(e)}>
              {workspaces.length > 1 && (
                <select
                  className="server-input server-select"
                  value={selectedWorkspaceId}
                  onChange={(e) => setSelectedWorkspaceId(e.target.value)}
                  aria-label="Workspace"
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              )}
              <input
                type="text"
                className="server-input"
                placeholder="New board title…"
                value={newBoardTitle}
                onChange={(e) => setNewBoardTitle(e.target.value)}
              />
              <button type="submit" className="server-btn-primary" disabled={!newBoardTitle.trim()}>
                Create
              </button>
            </form>

            <div className="server-tabs-row">
              <div className="server-tabs">
                <button
                  type="button"
                  className={`server-tab ${archivedFilter === "false" ? "is-active" : ""}`}
                  onClick={() => setArchivedFilter("false")}
                >
                  Active
                </button>
                <button
                  type="button"
                  className={`server-tab ${archivedFilter === "true" ? "is-active" : ""}`}
                  onClick={() => setArchivedFilter("true")}
                >
                  Archived
                </button>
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

            {loadingData ? (
              <p className="server-empty-text">Loading boards…</p>
            ) : boards.length === 0 ? (
              <p className="server-empty-text">
                {archivedFilter === "true" ? "No archived boards." : "No server boards yet."}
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
                      className="server-board-open"
                      onClick={() => {
                        onOpenBoard(board.id);
                        onClose();
                      }}
                    >
                      <span className="server-board-name">{board.title}</span>
                      <span className="server-board-meta">
                        {board.accessMode} · Updated {new Date(board.updatedAt).toLocaleDateString()}
                      </span>
                    </button>
                    <div className="server-board-actions">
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
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
