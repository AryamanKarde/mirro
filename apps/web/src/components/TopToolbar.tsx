import type { CollaboratorState, RealtimeConnectionStatus } from "@mirro/shared";
import { memo, useEffect, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent } from "react";
import type { NetworkStatusResult } from "../collaboration/useNetworkStatus.js";
import type { PersistenceStatus } from "../persistence/useBoardPersistence.js";
import { CollaboratorPresenceBar } from "./CollaboratorPresenceBar.js";
import {
  BellIcon,
  CommentIcon,
  DownloadIcon,
  FitContentIcon,
  HistoryIcon,
  KeyboardIcon,
  LayoutSampleIcon,
  MagnetIcon,
  MapIcon,
  MoreHorizontalIcon,
  RedoIcon,
  SparklesIcon,
  TrashIcon,
  UndoIcon,
  UploadIcon,
} from "./Icons.js";
import { TooltipButton } from "./TooltipButton.js";

export interface TopToolbarProps {
  boardTitle: string;
  objectCount: number;
  snapEnabled: boolean;
  isMiniMapOpen: boolean;
  isShortcutsOpen: boolean;
  isAiPanelOpen?: boolean;
  aiActiveCount?: number;
  isCommentsOpen?: boolean;
  openCommentCount?: number;
  isNotificationsOpen?: boolean;
  unreadNotificationCount?: number;
  isHistoryOpen?: boolean;
  networkStatus?: NetworkStatusResult;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  persistenceStatus: PersistenceStatus;
  persistenceError: string | null;
  storageMode?: "local" | "server";
  isGuestShare?: boolean;
  realtimeStatus?: RealtimeConnectionStatus;
  realtimeError?: string | null;
  isReadOnly?: boolean;
  canExport?: boolean;
  readOnlyReason?: string | null;
  collaborators?: readonly CollaboratorState[];
  onOpenBoards?: () => void;
  onOpenShare?: () => void;
  onRetrySave?: () => void;
  onRenameBoard: (title: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleSnap: () => void;
  onToggleMiniMap: () => void;
  onToggleShortcuts: () => void;
  onToggleAiPanel?: () => void;
  onToggleComments?: () => void;
  onToggleNotifications?: () => void;
  onToggleHistory?: () => void;
  onOpenTemplates?: () => void;
  onFitToContent: () => void;
  onSelectAll: () => void;
  onExportBoard: () => void;
  onImportBoardFile: (file: File) => void;
  onLoadSampleBoard: () => void;
  onClearBoard: () => void;
}

function getRealtimeBadge(
  status: RealtimeConnectionStatus,
  error: string | null,
  isReadOnly: boolean,
  readOnlyReason: string | null,
): {
  label: string;
  title: string;
  className: string;
} {
  if (isReadOnly && (status === "connected" || status === "syncing")) {
    return {
      label: "Read-only",
      title: readOnlyReason ?? "You have view-only access to this board",
      className: "is-readonly",
    };
  }
  switch (status) {
    case "connecting":
      return {
        label: "Connecting…",
        title: "Connecting to live collaboration session…",
        className: "is-saving",
      };
    case "connected":
      return {
        label: "Live",
        title: "Connected — changes sync in real time",
        className: "is-saved",
      };
    case "syncing":
      return {
        label: "Syncing…",
        title: "Syncing changes with collaborators…",
        className: "is-saving",
      };
    case "reconnecting":
      return {
        label: "Reconnecting…",
        title: error ?? "Connection interrupted — reconnecting automatically…",
        className: "is-saving",
      };
    case "offline":
      return {
        label: "Offline",
        title: error ?? "Offline — edits are kept locally and will merge on reconnect",
        className: "is-error",
      };
    case "unauthorized":
      return {
        label: "No access",
        title: error ?? "Your access to this board was denied or revoked",
        className: "is-error",
      };
    case "error":
      return {
        label: "Sync error",
        title: error ?? "Real-time collaboration error",
        className: "is-error",
      };
    case "local":
    default:
      return {
        label: "Cloud",
        title: "Synced with Mirro server",
        className: "",
      };
  }
}

function getPersistenceBadge(
  status: PersistenceStatus,
  error: string | null,
  storageMode: "local" | "server",
): {
  label: string;
  title: string;
  className: string;
} {
  const scope = storageMode === "server" ? "on server" : "locally in this browser";
  switch (status) {
    case "loading":
      return {
        label: "Loading…",
        title: "Loading board from server…",
        className: "is-saving",
      };
    case "saved":
      return {
        label: "Saved",
        title: `All changes saved ${scope}`,
        className: "is-saved",
      };
    case "saving":
      return {
        label: "Saving…",
        title: `Saving changes ${scope}…`,
        className: "is-saving",
      };
    case "offline":
      return {
        label: "Offline",
        title: error ?? "Offline — changes kept in a recovery draft until reconnected",
        className: "is-error",
      };
    case "error":
      return {
        label: "Not saved",
        title: error ?? `Changes could not be saved ${scope}`,
        className: "is-error",
      };
    case "idle":
    default:
      return {
        label: storageMode === "server" ? "Cloud" : "Local",
        title:
          storageMode === "server"
            ? "Synced with Mirro server"
            : "Stored locally in this browser",
        className: "",
      };
  }
}

/**
 * Polished Miro-inspired top bar split into cohesive left (brand, inline-editable
 * board title, status, undo/redo, board menu) and right (snapping, mini-map, shortcuts) pills.
 */
function TopToolbarComponent({
  boardTitle,
  objectCount,
  snapEnabled,
  isMiniMapOpen,
  isShortcutsOpen,
  isAiPanelOpen = false,
  aiActiveCount = 0,
  isCommentsOpen = false,
  openCommentCount = 0,
  isNotificationsOpen = false,
  unreadNotificationCount = 0,
  isHistoryOpen = false,
  networkStatus,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  persistenceStatus,
  persistenceError,
  storageMode = "local",
  isGuestShare = false,
  realtimeStatus = "local",
  realtimeError = null,
  isReadOnly = false,
  canExport = true,
  readOnlyReason = null,
  collaborators = [],
  onOpenBoards,
  onOpenShare,
  onRetrySave,
  onRenameBoard,
  onUndo,
  onRedo,
  onToggleSnap,
  onToggleMiniMap,
  onToggleShortcuts,
  onToggleAiPanel,
  onToggleComments,
  onToggleNotifications,
  onToggleHistory,
  onOpenTemplates,
  onFitToContent,
  onSelectAll,
  onExportBoard,
  onImportBoardFile,
  onLoadSampleBoard,
  onClearBoard,
}: TopToolbarProps) {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(boardTitle);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const badge =
    storageMode === "server" && realtimeStatus !== "local"
      ? getRealtimeBadge(realtimeStatus, realtimeError, isReadOnly, readOnlyReason)
      : getPersistenceBadge(persistenceStatus, persistenceError, storageMode);

  const isDuplicateNetworkBadge =
    networkStatus !== undefined &&
    (badge.label === networkStatus.label ||
      (networkStatus.status === "reconnecting" && badge.label === "Connecting…"));

  const closeMenu = () => {
    setMenuOpen(false);
    setConfirmClear(false);
  };

  const handleImportChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      onImportBoardFile(file);
    }
  };

  useEffect(() => {
    if (isEditingTitle) {
      const id = window.requestAnimationFrame(() => {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      });
      return () => window.cancelAnimationFrame(id);
    }
    return undefined;
  }, [isEditingTitle]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
        setConfirmClear(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setMenuOpen(false);
        setConfirmClear(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [menuOpen]);

  const commitTitle = () => {
    const trimmed = titleDraft.trim() || "Untitled board";
    setTitleDraft(trimmed);
    setIsEditingTitle(false);
    if (trimmed !== boardTitle) {
      onRenameBoard(trimmed);
    }
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      commitTitle();
    } else if (event.key === "Escape") {
      setTitleDraft(boardTitle);
      setIsEditingTitle(false);
    }
  };

  return (
    <div className="hud-top-bar">
      <header className="hud-panel hud-top-left" aria-label="Board header">
        <span className="brand-mark" aria-hidden="true">
          M
        </span>

        {isEditingTitle && !isReadOnly ? (
          <input
            ref={titleInputRef}
            type="text"
            name="board-title"
            className="board-title-input"
            aria-label="Board title"
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={commitTitle}
            onKeyDown={handleTitleKeyDown}
          />
        ) : isReadOnly ? (
          <span
            className="board-title-readonly"
            title={readOnlyReason ?? "Read-only board title"}
            aria-label={`Board title: ${boardTitle}`}
          >
            <span className="board-title">{boardTitle}</span>
          </span>
        ) : (
          <button
            type="button"
            className="board-title-button"
            title="Click to rename board"
            aria-label={`Board title: ${boardTitle}. Click to rename`}
            onClick={() => {
              setTitleDraft(boardTitle);
              setIsEditingTitle(true);
            }}
          >
            <span className="board-title">{boardTitle}</span>
          </button>
        )}

        {!isDuplicateNetworkBadge && (
          <span
            className={`local-badge ${badge.className}`}
            title={badge.title}
            aria-live="polite"
          >
            {badge.label}
          </span>
        )}

        {networkStatus && (
          <span
            className={`network-pill is-${networkStatus.status}`}
            title={networkStatus.detail}
            aria-label={`Network status: ${networkStatus.label}`}
            aria-live="polite"
          >
            <span className="network-pill-dot" aria-hidden="true" />
            <span>{networkStatus.label}</span>
          </span>
        )}

        {storageMode === "server" && collaborators.length > 0 && (
          <CollaboratorPresenceBar collaborators={collaborators} />
        )}

        {isGuestShare && (
          <span className="guest-share-badge" title="Viewing via board share link">
            Guest
          </span>
        )}

        {onOpenShare && storageMode === "server" && !isGuestShare && (
          <button
            type="button"
            className="board-share-btn"
            onClick={onOpenShare}
          >
            Share
          </button>
        )}

        {onRetrySave &&
          (persistenceStatus === "error" ||
            persistenceStatus === "offline" ||
            realtimeStatus === "error" ||
            realtimeStatus === "offline") && (
            <button
              type="button"
              className="board-retry-btn"
              onClick={onRetrySave}
            >
              Retry
            </button>
          )}

        {onOpenBoards && (
          <button
            type="button"
            className="board-nav-btn"
            onClick={onOpenBoards}
          >
            Boards
          </button>
        )}

        <span className="toolbar-divider" aria-hidden="true" />

        <TooltipButton
          label={undoLabel ? `Undo: ${undoLabel}` : "Undo"}
          shortcut={["Ctrl", "Z"]}
          placement="bottom"
          className="tool-button-sm"
          disabled={isReadOnly || !canUndo}
          onClick={onUndo}
        >
          <UndoIcon />
        </TooltipButton>

        <TooltipButton
          label={redoLabel ? `Redo: ${redoLabel}` : "Redo"}
          shortcut={["Ctrl", "Shift", "Z"]}
          placement="bottom"
          className="tool-button-sm"
          disabled={isReadOnly || !canRedo}
          onClick={onRedo}
        >
          <RedoIcon />
        </TooltipButton>

        <span className="toolbar-divider hide-narrow" aria-hidden="true" />

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="sr-only"
          aria-hidden="true"
          tabIndex={-1}
          onChange={handleImportChange}
        />

        <div ref={menuRef} className="board-menu-wrap">
          <TooltipButton
            label="Board menu"
            placement="bottom"
            className={`tool-button-sm ${menuOpen ? "is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => {
              if (menuOpen) closeMenu();
              else setMenuOpen(true);
            }}
          >
            <MoreHorizontalIcon />
          </TooltipButton>

          {menuOpen && (
            <div
              className="dropdown-popover board-menu-popover"
              role="menu"
              aria-label="Board actions"
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                role="menuitem"
                className="dropdown-item"
                disabled={objectCount === 0}
                onClick={() => {
                  onSelectAll();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-label">Select all</span>
                <kbd className="menu-kbd">Ctrl+A</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dropdown-item"
                onClick={() => {
                  onFitToContent();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-icon">
                  <FitContentIcon />
                </span>
                <span className="dropdown-item-label">Fit to content</span>
                <kbd className="menu-kbd">Shift+1</kbd>
              </button>
              <div className="dropdown-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="dropdown-item"
                disabled={!canExport}
                onClick={() => {
                  onExportBoard();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-icon">
                  <DownloadIcon />
                </span>
                <span className="dropdown-item-label">Export board (PNG/SVG/PDF/JSON)…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dropdown-item"
                disabled={isReadOnly}
                onClick={() => {
                  closeMenu();
                  fileInputRef.current?.click();
                }}
              >
                <span className="dropdown-item-icon">
                  <UploadIcon />
                </span>
                <span className="dropdown-item-label">Import board (JSON)</span>
              </button>
              <div className="dropdown-divider" role="separator" />
              {onOpenTemplates && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item"
                  disabled={isReadOnly && storageMode !== "server"}
                  onClick={() => {
                    onOpenTemplates();
                    closeMenu();
                  }}
                >
                  <span className="dropdown-item-icon">
                    <LayoutSampleIcon />
                  </span>
                  <span className="dropdown-item-label">Templates…</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="dropdown-item"
                disabled={isReadOnly}
                onClick={() => {
                  onLoadSampleBoard();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-icon">
                  <LayoutSampleIcon />
                </span>
                <span className="dropdown-item-label">Load sample board</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={isReadOnly || objectCount === 0}
                className={`dropdown-item ${confirmClear ? "is-danger-confirm" : "is-danger"}`}
                onClick={() => {
                  if (!confirmClear) {
                    setConfirmClear(true);
                    return;
                  }
                  onClearBoard();
                  closeMenu();
                }}
              >
                <span className="dropdown-item-icon">
                  <TrashIcon />
                </span>
                <span className="dropdown-item-label">
                  {confirmClear ? "Click again to clear" : "Clear board"}
                </span>
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="hud-panel hud-top-right" role="toolbar" aria-label="Workspace preferences">
        {onToggleNotifications && !isGuestShare && (
          <TooltipButton
            label={isNotificationsOpen ? "Hide notifications" : "Notifications"}
            placement="bottom"
            className={`tool-button-sm toolbar-badge-btn ${isNotificationsOpen ? "is-active" : ""}`}
            aria-pressed={isNotificationsOpen}
            onClick={onToggleNotifications}
          >
            <BellIcon />
            {unreadNotificationCount > 0 && (
              <span
                className="toolbar-count-badge is-alert"
                aria-label={`${unreadNotificationCount} unread notifications`}
              >
                {unreadNotificationCount > 99 ? "99+" : unreadNotificationCount}
              </span>
            )}
          </TooltipButton>
        )}
        {onToggleComments && (
          <TooltipButton
            label={isCommentsOpen ? "Hide comments" : "Comments & threads"}
            placement="bottom"
            className={`tool-button-sm toolbar-badge-btn ${isCommentsOpen ? "is-active" : ""}`}
            aria-pressed={isCommentsOpen}
            onClick={onToggleComments}
          >
            <CommentIcon />
            {openCommentCount > 0 && (
              <span className="toolbar-count-badge" aria-label={`${openCommentCount} open threads`}>
                {openCommentCount > 99 ? "99+" : openCommentCount}
              </span>
            )}
          </TooltipButton>
        )}
        {onToggleHistory && (
          <TooltipButton
            label={isHistoryOpen ? "Hide history" : "History of changes"}
            placement="bottom"
            className={`tool-button-sm ${isHistoryOpen ? "is-active" : ""}`}
            aria-pressed={isHistoryOpen}
            onClick={onToggleHistory}
          >
            <HistoryIcon />
          </TooltipButton>
        )}
        {(onToggleNotifications || onToggleComments || onToggleHistory) && (
          <span className="toolbar-divider" aria-hidden="true" />
        )}
        {onToggleAiPanel && (
          <>
            <button
              type="button"
              className={`ai-toolbar-btn ${isAiPanelOpen ? "is-active" : ""}`}
              aria-pressed={isAiPanelOpen}
              aria-label="Toggle AI Assistant"
              title="AI Assistant"
              onClick={onToggleAiPanel}
            >
              <SparklesIcon className="ai-toolbar-icon" />
              <span>AI</span>
              {aiActiveCount > 0 && <span className="ai-toolbar-dot" aria-hidden="true" />}
            </button>
            <span className="toolbar-divider" aria-hidden="true" />
          </>
        )}

        <TooltipButton
          label={snapEnabled ? "Snapping on (hold Alt to bypass)" : "Snapping off"}
          placement="bottom"
          className={`tool-button-sm ${snapEnabled ? "is-active" : ""}`}
          aria-pressed={snapEnabled}
          onClick={onToggleSnap}
        >
          <MagnetIcon />
        </TooltipButton>

        <TooltipButton
          label={isMiniMapOpen ? "Hide mini-map" : "Show mini-map"}
          placement="bottom"
          className={`tool-button-sm ${isMiniMapOpen ? "is-active" : ""}`}
          aria-pressed={isMiniMapOpen}
          onClick={onToggleMiniMap}
        >
          <MapIcon />
        </TooltipButton>

        <span className="toolbar-divider" aria-hidden="true" />

        <TooltipButton
          label="Keyboard shortcuts"
          shortcut={["?"]}
          placement="bottom"
          className={`tool-button-sm ${isShortcutsOpen ? "is-active" : ""}`}
          aria-pressed={isShortcutsOpen}
          onClick={onToggleShortcuts}
        >
          <KeyboardIcon />
        </TooltipButton>
      </div>
    </div>
  );
}

export const TopToolbar = memo(TopToolbarComponent);
