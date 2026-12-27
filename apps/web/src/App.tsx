import {
  DUPLICATE_OFFSET,
  buildObjectsByIdMap,
  buildTemplateObjects,
  cloneObjectsForPaste,
  computeAlignUpdates,
  computeBringForwardUpdates,
  computeBringToFrontUpdates,
  computeDetachedConnectorUpdatesForDeletedIds,
  computeDistributeUpdates,
  computeLockUpdates,
  computeMoveUpdates,
  computeObjectChangeConnectorUpdates,
  computeResizeObjectUpdates,
  computeSendBackwardUpdates,
  computeSendToBackUpdates,
  createBoardObjectForTool,
  filterExistingIds,
  getBoardObjectBounds,
  getDeletableObjectIds,
  getObjectRectOrUndefined,
  getRectBounds,
  getSelectionLockState,
  resolveConnectorEndpoints,
  routeConnector,
  worldToScreen,
} from "@mirro/canvas-engine";
import type {
  AlignDirection,
  BoardObject,
  BoardObjectPatch,
  CreateToolType,
  DistributeAxis,
  GridMode,
  Point,
  Rect,
} from "@mirro/canvas-engine";
import { createYjsBoardHistory, createYjsBoardStore } from "@mirro/crdt";
import type { YjsBoardStore } from "@mirro/crdt";
import type {
  AiJobType,
  BoardTemplateId,
  BoardTemplateSummary,
  CommentSummary,
  NotificationSummary,
} from "@mirro/shared";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type {
  BoardViewportHandle,
  ConnectorConnectionPatch,
  ContextMenuRequest,
  ToolMode,
} from "./canvas/canvas-adapter.js";
import type { BoardClipboardState } from "./canvas/interaction-state.js";
import { cloneForClipboard, getPasteOffset } from "./canvas/interaction-state.js";
import type { ShortcutAction } from "./canvas/interactions.js";
import { cycleGridMode, getNudgeDelta, isCreationTool } from "./canvas/interactions.js";
import { ReactFlowBoard } from "./canvas/react-flow/ReactFlowBoard.js";
import { CommentPinsOverlay } from "./canvas/react-flow/CommentPinsOverlay.js";
import { SAMPLE_BOARD_OBJECTS } from "./canvas/sample-board.js";
import { createBoardTransientStore } from "./canvas/transient-store.js";
import { useBoardKeyboardShortcuts } from "./canvas/useBoardKeyboardShortcuts.js";
import { AiPanel } from "./components/AiPanel.js";
import { AcceptInviteDialog } from "./components/AcceptInviteDialog.js";
import { CanvasToolbar } from "./components/CanvasToolbar.js";
import { CommentsPanel, type CommentDraftAnchor } from "./components/CommentsPanel.js";
import { ContextMenu } from "./components/ContextMenu.js";
import type { ContextMenuState } from "./components/ContextMenu.js";
import { EmptyBoardState } from "./components/EmptyBoardState.js";
import { ExportModal } from "./components/ExportModal.js";
import { HistoryPanel } from "./components/HistoryPanel.js";
import { KeyboardShortcutsModal } from "./components/KeyboardShortcutsModal.js";
import { MiniMapNavigator } from "./components/MiniMapNavigator.js";
import { NotificationsPanel } from "./components/NotificationsPanel.js";
import { ObjectToolbar } from "./components/ObjectToolbar.js";
import { OfflineBanner } from "./components/OfflineBanner.js";
import { ServerBoardsModal, type ServerBoardsTab } from "./components/ServerBoardsModal.js";
import { ShareBoardModal } from "./components/ShareBoardModal.js";
import { TemplatePickerModal } from "./components/TemplatePickerModal.js";
import { ToastNotice } from "./components/ToastNotice.js";
import type { ToastMessage, ToastTone } from "./components/ToastNotice.js";
import { TopToolbar } from "./components/TopToolbar.js";
import { ZoomControls } from "./components/ZoomControls.js";
import { createMirroApiClient } from "./api/mirro-api-client.js";
import { useAiJobs } from "./ai/useAiJobs.js";
import { useBoardCollaboration } from "./collaboration/useBoardCollaboration.js";
import { useNetworkStatus } from "./collaboration/useNetworkStatus.js";
import { useBoardComments } from "./comments/useBoardComments.js";
import { useNotifications } from "./notifications/useNotifications.js";
import { readBoardJsonFile } from "./persistence/board-io.js";
import { createLocalBoardRepository } from "./persistence/local-board-repository.js";
import { useBoardPersistence } from "./persistence/useBoardPersistence.js";
import type { PersistenceStatus } from "./persistence/useBoardPersistence.js";

const DEFAULT_BOARD_ID = "mirro-foundation-board";
const DEFAULT_BOARD_TITLE = "Untitled board";
const TOAST_AUTO_DISMISS_MS = 4000;
const DEFAULT_API_CLIENT = createMirroApiClient();
const DEFAULT_BOARD_REPOSITORY = createLocalBoardRepository();

function readActiveServerBoardIdFromUrl(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  const param = new URLSearchParams(window.location.search).get("board")?.trim();
  return param ? param : null;
}

function writeActiveServerBoardIdToUrl(boardId: string | null): void {
  if (typeof window === "undefined") {
    return;
  }
  const url = new URL(window.location.href);
  if (boardId) {
    url.searchParams.set("board", boardId);
  } else {
    url.searchParams.delete("board");
  }
  window.history.replaceState(null, "", url.toString());
}

const COALESCEABLE_STYLE_KEYS = new Set([
  "backgroundColor",
  "textColor",
  "fillColor",
  "strokeColor",
  "borderColor",
  "color",
  "strokeWidth",
  "fontSize",
  "rotation",
]);

function getInitialMiniMapOpen(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) {
    return true;
  }
  return window.matchMedia("(min-width: 1100px)").matches;
}

function getPatchHistoryMeta(patch: BoardObjectPatch): {
  label: string;
  coalesceKey?: string;
} {
  const keys = Object.keys(patch).filter((key) => key !== "updatedAt" && key !== "updatedBy");
  if (keys.length === 1 && keys[0] === "title") {
    return { label: "Rename frame", coalesceKey: "title" };
  }
  if (keys.length === 1 && keys[0] === "text") {
    return { label: "Edit text" };
  }
  if (keys.length === 1 && keys[0] === "rotation") {
    return { label: "Rotate object", coalesceKey: "rotation" };
  }
  if (keys.length > 0 && keys.every((key) => COALESCEABLE_STYLE_KEYS.has(key))) {
    return { label: "Update style", coalesceKey: `style:${[...keys].sort().join(",")}` };
  }
  return { label: "Update object" };
}

interface InitialBoardBootstrap {
  repository: ReturnType<typeof createLocalBoardRepository>;
  store: YjsBoardStore;
  initialStatus: PersistenceStatus;
  initialError: string | null;
  initialToast: ToastMessage | null;
}

function createInitialBoardBootstrap(
  repository: ReturnType<typeof createLocalBoardRepository>,
): InitialBoardBootstrap {
  const isBrowser = typeof window !== "undefined";
  const loadResult = isBrowser ? repository.loadSync(DEFAULT_BOARD_ID) : { status: "not_found" as const };

  if (loadResult.status === "found") {
    return {
      repository,
      store: createYjsBoardStore({
        meta: {
          ...loadResult.board.meta,
          id: DEFAULT_BOARD_ID,
        },
        initialObjects: loadResult.board.objects,
      }),
      initialStatus: "saved",
      initialError: null,
      initialToast: loadResult.migrated
        ? {
            id: 1,
            tone: "info",
            text: "Your saved board was upgraded to the latest schema version.",
          }
        : null,
    };
  }

  if (loadResult.status === "corrupted") {
    return {
      repository,
      store: createYjsBoardStore({
        meta: {
          id: DEFAULT_BOARD_ID,
          title: DEFAULT_BOARD_TITLE,
        },
        initialObjects: SAMPLE_BOARD_OBJECTS,
      }),
      initialStatus: "idle",
      initialError: null,
      initialToast: {
        id: 1,
        tone: "warning",
        text: "Saved board data could not be restored. Loaded the starter board instead.",
      },
    };
  }

  if (loadResult.status === "error") {
    return {
      repository,
      store: createYjsBoardStore({
        meta: {
          id: DEFAULT_BOARD_ID,
          title: DEFAULT_BOARD_TITLE,
        },
        initialObjects: SAMPLE_BOARD_OBJECTS,
      }),
      initialStatus: "error",
      initialError: loadResult.error,
      initialToast: null,
    };
  }

  return {
    repository,
    store: createYjsBoardStore({
      meta: {
        id: DEFAULT_BOARD_ID,
        title: DEFAULT_BOARD_TITLE,
      },
      initialObjects: SAMPLE_BOARD_OBJECTS,
    }),
    initialStatus: "idle",
    initialError: null,
    initialToast: null,
  };
}

function consumeUrlToken(paramName: "share" | "invite"): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  const url = new URL(window.location.href);
  const raw = url.searchParams.get(paramName)?.trim();
  if (!raw) {
    return null;
  }
  url.searchParams.delete(paramName);
  window.history.replaceState(null, "", url.toString());
  return raw;
}

interface PendingCommentNavigation {
  readonly boardId: string;
  readonly threadId: string;
}

export function App() {
  const [activeServerBoardId, setActiveServerBoardId] = useState<string | null>(() =>
    readActiveServerBoardIdFromUrl(),
  );
  const [pendingInviteToken, setPendingInviteToken] = useState<string | null>(() =>
    consumeUrlToken("invite"),
  );
  const [pendingCommentNav, setPendingCommentNav] = useState<PendingCommentNavigation | null>(null);
  const [initialShareToken] = useState<string | null>(() => consumeUrlToken("share"));
  const [shareBootstrapError, setShareBootstrapError] = useState<string | null>(null);
  const [resolvingShare, setResolvingShare] = useState<boolean>(() => Boolean(initialShareToken));

  const handleOpenBoardMode = useCallback((nextServerBoardId: string | null) => {
    writeActiveServerBoardIdToUrl(nextServerBoardId);
    setActiveServerBoardId(nextServerBoardId);
  }, []);

  useEffect(() => {
    if (!initialShareToken) {
      return;
    }

    let cancelled = false;
    void DEFAULT_API_CLIENT.resolveShareLink(initialShareToken).then(
      (resolved) => {
        if (cancelled) return;
        DEFAULT_API_CLIENT.setShareToken(resolved.board.id, resolved.accessToken);
        writeActiveServerBoardIdToUrl(resolved.board.id);
        setActiveServerBoardId(resolved.board.id);
        setResolvingShare(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        setShareBootstrapError(
          err instanceof Error
            ? err.message
            : "This share link is invalid, expired, revoked, or restricted.",
        );
        setResolvingShare(false);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [initialShareToken]);

  if (resolvingShare) {
    return (
      <main className="whiteboard-shell">
        <div className="empty-board-layer" role="status" aria-live="polite">
          <div className="empty-board-card">
            <h2 className="empty-board-title">Opening shared board…</h2>
            <p className="empty-board-subtitle">Validating share link access.</p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <BoardSessionView
      key={activeServerBoardId ?? "local"}
      activeServerBoardId={activeServerBoardId}
      onOpenBoardMode={handleOpenBoardMode}
      pendingInviteToken={pendingInviteToken}
      onClearPendingInviteToken={() => setPendingInviteToken(null)}
      pendingCommentNav={pendingCommentNav}
      onSetPendingCommentNav={setPendingCommentNav}
      shareBootstrapError={shareBootstrapError}
      onClearShareBootstrapError={() => setShareBootstrapError(null)}
    />
  );
}

interface BoardSessionViewProps {
  activeServerBoardId: string | null;
  onOpenBoardMode: (nextServerBoardId: string | null) => void;
  pendingInviteToken: string | null;
  onClearPendingInviteToken: () => void;
  pendingCommentNav: PendingCommentNavigation | null;
  onSetPendingCommentNav: (nav: PendingCommentNavigation | null) => void;
  shareBootstrapError: string | null;
  onClearShareBootstrapError: () => void;
}

function BoardSessionView({
  activeServerBoardId,
  onOpenBoardMode,
  pendingInviteToken,
  onClearPendingInviteToken,
  pendingCommentNav,
  onSetPendingCommentNav,
  shareBootstrapError,
  onClearShareBootstrapError,
}: BoardSessionViewProps) {
  const isGuestShare = Boolean(
    activeServerBoardId && DEFAULT_API_CLIENT.hasShareTokenForBoard(activeServerBoardId),
  );
  const [isServerBoardsOpen, setIsServerBoardsOpen] = useState(
    () => Boolean(pendingInviteToken && !DEFAULT_API_CLIENT.hasAuth()),
  );
  const [serverBoardsInitialTab, setServerBoardsInitialTab] = useState<ServerBoardsTab | null>(null);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [isTemplatesOpen, setIsTemplatesOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isCommentsOpen, setIsCommentsOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [activeCommentThreadId, setActiveCommentThreadId] = useState<string | null>(null);
  const [pendingCommentAnchor, setPendingCommentAnchor] = useState<CommentDraftAnchor | null>(null);
  const [isAiPanelOpen, setIsAiPanelOpen] = useState(false);
  const [preferredAiJobType, setPreferredAiJobType] = useState<AiJobType | null>(null);
  const [boardCapabilities, setBoardCapabilities] = useState<{
    canGenerateAi: boolean;
    canApplyAi: boolean;
    canExport: boolean;
    canRestoreVersion: boolean;
  }>({
    canGenerateAi: false,
    canApplyAi: false,
    canExport: true,
    canRestoreVersion: false,
  });
  const [serverBoardHydrated, setServerBoardHydrated] = useState<boolean>(
    () => activeServerBoardId === null,
  );

  const [bootstrap] = useState<InitialBoardBootstrap>(() =>
    activeServerBoardId
      ? {
          repository: DEFAULT_BOARD_REPOSITORY,
          store: createYjsBoardStore({
            meta: {
              id: activeServerBoardId,
            },
            initialObjects: [],
          }),
          initialStatus: "loading",
          initialError: null,
          initialToast: null,
        }
      : createInitialBoardBootstrap(DEFAULT_BOARD_REPOSITORY),
  );
  const activeRepository = DEFAULT_BOARD_REPOSITORY;
  const baseStore = bootstrap.store;

  const history = useMemo(() => createYjsBoardHistory(baseStore, { maxEntries: 100 }), [baseStore]);
  const store = history.trackedStore;
  const transientStore = useMemo(() => createBoardTransientStore(), []);

  const subscribe = useCallback((listener: () => void) => baseStore.subscribe(listener), [baseStore]);
  const getSnapshot = useCallback(() => baseStore.getSnapshot(), [baseStore]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const historyState = useSyncExternalStore(
    history.subscribe,
    history.getState,
    history.getState,
  );

  // In server mode, real-time Yjs WebSocket sync replaces debounced REST PUT saves.
  const persistence = useBoardPersistence({
    store: baseStore,
    repository: activeRepository,
    debounceMs: 300,
    disabled: Boolean(activeServerBoardId),
    initialStatus: bootstrap.initialStatus,
    initialError: bootstrap.initialError,
  });

  const viewportRef = useRef<BoardViewportHandle | null>(null);
  const clipboardRef = useRef<BoardClipboardState | null>(null);
  const nextToastIdRef = useRef(2);
  const fitRafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (fitRafRef.current !== null) {
        window.cancelAnimationFrame(fitRafRef.current);
        fitRafRef.current = null;
      }
    };
  }, []);

  const scheduleFitToContent = useCallback(() => {
    if (fitRafRef.current !== null) {
      window.cancelAnimationFrame(fitRafRef.current);
    }
    fitRafRef.current = window.requestAnimationFrame(() => {
      fitRafRef.current = null;
      viewportRef.current?.fitToContent();
    });
  }, []);

  const [toolMode, setToolMode] = useState<ToolMode>("select");
  const [gridMode, setGridMode] = useState<GridMode>("dots");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [isMiniMapOpen, setIsMiniMapOpen] = useState<boolean>(getInitialMiniMapOpen);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [hasClipboard, setHasClipboard] = useState(false);
  const [selectedObjectIds, setSelectedObjectIds] = useState<readonly string[]>([]);
  const [editingObjectId, setEditingObjectId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(bootstrap.initialToast);

  const showToast = useCallback(
    (tone: ToastTone, text: string, action?: ToastMessage["action"]) => {
      setToast({
        id: nextToastIdRef.current++,
        tone,
        text,
        ...(action ? { action } : {}),
      });
    },
    [],
  );

  useEffect(() => {
    if (shareBootstrapError) {
      showToast("error", shareBootstrapError);
      onClearShareBootstrapError();
    }
  }, [onClearShareBootstrapError, shareBootstrapError, showToast]);

  const dismissToast = useCallback(() => {
    setToast(null);
  }, []);

  const refreshCommentsRef = useRef<() => Promise<void>>(async () => {});
  const refreshCommentsSilentRef = useRef<() => void>(() => {});
  const refreshNotificationsSilentRef = useRef<() => void>(() => {});

  const aiJobs = useAiJobs({
    boardId: activeServerBoardId,
    apiClient: DEFAULT_API_CLIENT,
    isOpen: isAiPanelOpen || isHistoryOpen,
    onNotify: showToast,
    onJobApplied: (response) => {
      if ((response.createdCommentIds?.length ?? 0) > 0) {
        void refreshCommentsRef.current();
      }
    },
    onJobUndone: (response) => {
      if (response.deletedCommentIds.length > 0) {
        void refreshCommentsRef.current();
      }
    },
  });

  const refreshAiJobsRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    refreshAiJobsRef.current = aiJobs.refreshJobs;
  }, [aiJobs.refreshJobs]);

  const undoableAiJobIds = useMemo(() => {
    const ids = new Set<string>();
    for (const job of aiJobs.jobs) {
      if (job.decision === "APPLIED" && job.canUndo) {
        ids.add(job.id);
      }
    }
    return ids;
  }, [aiJobs.jobs]);

  const handleToggleAiPanel = useCallback(() => {
    setIsAiPanelOpen((open) => {
      if (!open) {
        setIsCommentsOpen(false);
        setIsNotificationsOpen(false);
        setIsHistoryOpen(false);
      }
      return !open;
    });
  }, []);

  const handleToggleComments = useCallback(() => {
    setIsCommentsOpen((open) => {
      if (!open) {
        setIsAiPanelOpen(false);
        setIsNotificationsOpen(false);
        setIsHistoryOpen(false);
      }
      return !open;
    });
  }, []);

  const handleToggleNotifications = useCallback(() => {
    setIsNotificationsOpen((open) => {
      if (!open) {
        setIsAiPanelOpen(false);
        setIsCommentsOpen(false);
        setIsHistoryOpen(false);
      }
      return !open;
    });
  }, []);

  const handleToggleHistory = useCallback(() => {
    setIsHistoryOpen((open) => {
      if (!open) {
        setIsAiPanelOpen(false);
        setIsCommentsOpen(false);
        setIsNotificationsOpen(false);
      }
      return !open;
    });
  }, []);

  const handleClusterWithAi = useCallback(() => {
    setPreferredAiJobType("CLUSTER_NOTES");
    setIsCommentsOpen(false);
    setIsNotificationsOpen(false);
    setIsHistoryOpen(false);
    setIsAiPanelOpen(true);
  }, []);

  const handleVersionRestored = useCallback(
    (_version: number, restoredFromVersion?: number) => {
      history.clear();
      setEditingObjectId(null);
      showToast(
        "info",
        restoredFromVersion
          ? `Board restored to version ${restoredFromVersion}.`
          : "Board restored to an earlier version.",
      );
    },
    [history, showToast],
  );

  const handleCommentsChanged = useCallback(() => {
    refreshCommentsSilentRef.current();
  }, []);

  const handleAiJobsChanged = useCallback(() => {
    void refreshAiJobsRef.current();
  }, []);

  const handleNotificationCreated = useCallback(() => {
    refreshNotificationsSilentRef.current();
  }, []);

  const handleRealtimeReconnected = useCallback(() => {
    refreshCommentsSilentRef.current();
    refreshNotificationsSilentRef.current();
    void refreshAiJobsRef.current();
  }, []);

  const collaboration = useBoardCollaboration({
    boardId: activeServerBoardId && serverBoardHydrated ? activeServerBoardId : null,
    store: baseStore,
    apiClient: DEFAULT_API_CLIENT,
    transientStore,
    selectedObjectIds,
    onVersionRestored: handleVersionRestored,
    onCommentsChanged: handleCommentsChanged,
    onAiJobsChanged: handleAiJobsChanged,
    onNotificationCreated: handleNotificationCreated,
    onReconnected: handleRealtimeReconnected,
  });
  const collabSnapshot = collaboration.snapshot;
  const isReadOnly = Boolean(activeServerBoardId) && !collabSnapshot.canEdit;
  const canCommentOnCanvas = !activeServerBoardId || (!isGuestShare && collabSnapshot.canComment);
  const networkStatus = useNetworkStatus(Boolean(activeServerBoardId), collabSnapshot.status);
  const boardComments = useBoardComments({
    apiClient: DEFAULT_API_CLIENT,
    boardId: activeServerBoardId,
    enabled: Boolean(activeServerBoardId && serverBoardHydrated && !isGuestShare),
  });
  const isRealtimeWsConnected =
    Boolean(activeServerBoardId) &&
    !isGuestShare &&
    (collabSnapshot.status === "connected" || collabSnapshot.status === "syncing");
  const handleNewUnreadNotification = useCallback(
    (notification: NotificationSummary) => {
      showToast("info", notification.title);
    },
    [showToast],
  );
  const notifications = useNotifications({
    apiClient: DEFAULT_API_CLIENT,
    realtimeConnected: isRealtimeWsConnected,
    onNewUnreadNotification: handleNewUnreadNotification,
  });
  useEffect(() => {
    refreshCommentsRef.current = () => boardComments.refresh();
    refreshCommentsSilentRef.current = boardComments.refreshSilent;
  }, [boardComments]);
  useEffect(() => {
    refreshNotificationsSilentRef.current = notifications.refreshSilent;
  }, [notifications]);

  // Honor pending deep-link into a comment thread after switching boards from a notification.
  useEffect(() => {
    if (!pendingCommentNav || !activeServerBoardId || !serverBoardHydrated) {
      return;
    }
    if (pendingCommentNav.boardId !== activeServerBoardId) {
      return;
    }
    queueMicrotask(() => {
      boardComments.setFilter("all");
      setActiveCommentThreadId(pendingCommentNav.threadId);
      setIsAiPanelOpen(false);
      setIsNotificationsOpen(false);
      setIsHistoryOpen(false);
      setIsCommentsOpen(true);
      onSetPendingCommentNav(null);
    });
  }, [activeServerBoardId, boardComments, onSetPendingCommentNav, pendingCommentNav, serverBoardHydrated]);

  const handleSelectNotification = useCallback(
    (notification: NotificationSummary) => {
      if (!notification.readAt) {
        void notifications.markRead(notification.id);
      }
      if (
        (notification.type === "COMMENT_MENTION" || notification.type === "COMMENT_REPLY") &&
        notification.boardId
      ) {
        const metaParentId =
          notification.metadata && typeof notification.metadata.parentId === "string"
            ? notification.metadata.parentId
            : null;
        const threadId = metaParentId ?? notification.commentId;
        setIsNotificationsOpen(false);
        setIsServerBoardsOpen(false);
        if (notification.boardId === activeServerBoardId) {
          boardComments.setFilter("all");
          if (threadId) {
            setActiveCommentThreadId(threadId);
          }
          setIsAiPanelOpen(false);
          setIsHistoryOpen(false);
          setIsCommentsOpen(true);
        } else {
          if (threadId) {
            onSetPendingCommentNav({ boardId: notification.boardId, threadId });
          }
          onOpenBoardMode(notification.boardId);
        }
        return;
      }
      if (notification.type === "INVITATION_RECEIVED" && !notification.boardId) {
        setIsNotificationsOpen(false);
        setServerBoardsInitialTab("invitations");
        setIsServerBoardsOpen(true);
        return;
      }
      if (notification.boardId && notification.type !== "BOARD_ACCESS_REVOKED") {
        setIsNotificationsOpen(false);
        setIsServerBoardsOpen(false);
        if (notification.boardId !== activeServerBoardId) {
          onOpenBoardMode(notification.boardId);
        }
      }
    },
    [
      activeServerBoardId,
      boardComments,
      notifications,
      onOpenBoardMode,
      onSetPendingCommentNav,
    ],
  );

  // Load and refresh effective capabilities (AI, export, restore) whenever the board
  // or live collaboration permissions change (UI convenience only; server enforces).
  useEffect(() => {
    if (!activeServerBoardId || !DEFAULT_API_CLIENT.hasAuth()) {
      return;
    }
    let cancelled = false;
    void DEFAULT_API_CLIENT.getBoardAccess(activeServerBoardId).then(
      ({ access }) => {
        if (cancelled) return;
        const permSet = new Set(access.effectivePermissions);
        setBoardCapabilities({
          canGenerateAi: !access.isArchived && !access.isShareLink && permSet.has("ai.generate"),
          canApplyAi: !access.isArchived && !access.isShareLink && permSet.has("ai.apply"),
          canExport: permSet.has("board.export"),
          canRestoreVersion: !access.isArchived && !access.isShareLink && permSet.has("board.update"),
        });
      },
      () => {
        if (!cancelled) {
          setBoardCapabilities({
            canGenerateAi: false,
            canApplyAi: false,
            canExport: false,
            canRestoreVersion: false,
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [
    activeServerBoardId,
    collabSnapshot.canEdit,
    collabSnapshot.canComment,
    collabSnapshot.readOnlyReason,
  ]);

  // Exit in-flight canvas gestures immediately when entering read-only mode.
  useEffect(() => {
    if (!isReadOnly) {
      return;
    }
    viewportRef.current?.cancelInteraction?.();
  }, [isReadOnly]);

  const effectiveEditingObjectId = isReadOnly ? null : editingObjectId;
  const effectiveToolMode: ToolMode =
    (isReadOnly && isCreationTool(toolMode)) || (toolMode === "comment" && !canCommentOnCanvas)
      ? "select"
      : toolMode;

  // Load board metadata & authorize before opening the live Yjs WebSocket session.
  useEffect(() => {
    if (!activeServerBoardId) {
      return;
    }

    let cancelled = false;

    void DEFAULT_API_CLIENT.getBoardDocument(activeServerBoardId).then(
      (doc) => {
        if (cancelled) {
          return;
        }
        baseStore.setBoardMetaLocal({
          title: doc.meta.title,
          updatedAt: doc.meta.updatedAt,
        });
        history.clear();
        setSelectedObjectIds([]);
        setEditingObjectId(null);
        setServerBoardHydrated(true);
        persistence.markSynced(baseStore.getSnapshot().version, doc.meta.updatedAt);
        scheduleFitToContent();
        if (DEFAULT_API_CLIENT.hasAuth() && !DEFAULT_API_CLIENT.hasShareTokenForBoard(activeServerBoardId)) {
          void DEFAULT_API_CLIENT.recordBoardVisit(activeServerBoardId).catch(() => {});
        }
      },
      (err: unknown) => {
        if (cancelled) {
          return;
        }
        const message =
          err instanceof Error ? err.message : "Failed to load board from server.";
        persistence.setExternalStatus("error", message);
        showToast("error", message);
        setIsServerBoardsOpen(true);
      },
    );

    return () => {
      cancelled = true;
    };
    // Intentionally keyed strictly on activeServerBoardId (component also remounts per board).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServerBoardId]);

  // Auto-dismiss transient info/success notifications.
  useEffect(() => {
    if (!toast || toast.tone === "error" || toast.tone === "warning") {
      return;
    }
    const timer = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current));
    }, TOAST_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Auto-collapse mini-map when narrowing viewport below desktop threshold.
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia("(min-width: 1100px)");
    const handleChange = (event: MediaQueryListEvent) => {
      if (!event.matches) {
        setIsMiniMapOpen(false);
      }
    };
    mq.addEventListener("change", handleChange);
    return () => mq.removeEventListener("change", handleChange);
  }, []);

  const validSelectedIds = useMemo(
    () => filterExistingIds(selectedObjectIds, snapshot.objects),
    [selectedObjectIds, snapshot.objects],
  );

  const selectedObjects = useMemo(() => {
    if (validSelectedIds.length === 0) {
      return [];
    }
    const idSet = new Set(validSelectedIds);
    return snapshot.objects.filter((object) => idSet.has(object.id));
  }, [snapshot.objects, validSelectedIds]);

  const selectionLockState = useMemo(
    () => getSelectionLockState(snapshot.objects, validSelectedIds),
    [snapshot.objects, validSelectedIds],
  );

  const handleZoomIn = useCallback(() => viewportRef.current?.zoomIn(), []);
  const handleZoomOut = useCallback(() => viewportRef.current?.zoomOut(), []);
  const handleSetZoom = useCallback((zoom: number) => viewportRef.current?.setZoom(zoom), []);
  const handleZoomReset = useCallback(() => viewportRef.current?.resetViewport(), []);
  const handleFitToContent = useCallback(() => viewportRef.current?.fitToContent(), []);
  const handlePanToWorld = useCallback(
    (point: Point) => viewportRef.current?.panToWorld(point, false),
    [],
  );

  const handleCycleGridMode = useCallback(() => {
    setGridMode((current) => cycleGridMode(current));
  }, []);
  const handleToggleSnap = useCallback(() => setSnapEnabled((current) => !current), []);
  const handleToggleMiniMap = useCallback(() => setIsMiniMapOpen((current) => !current), []);
  const handleCloseMiniMap = useCallback(() => setIsMiniMapOpen(false), []);
  const handleToggleShortcuts = useCallback(() => setIsShortcutsOpen((current) => !current), []);
  const handleCloseShortcuts = useCallback(() => setIsShortcutsOpen(false), []);
  const handleCloseContextMenu = useCallback(() => setContextMenu(null), []);

  const handleRenameBoard = useCallback(
    (title: string) => {
      if (isReadOnly) {
        return;
      }
      history.transaction(
        "Rename board",
        () => {
          store.updateBoardMeta({ title, updatedAt: new Date().toISOString() });
        },
        { coalesceKey: "meta:title" },
      );
    },
    [history, isReadOnly, store],
  );

  const handleUndo = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    const undone = history.undo();
    if (undone !== null) {
      setEditingObjectId(null);
      setContextMenu(null);
    }
  }, [history, isReadOnly]);

  const handleRedo = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    const redone = history.redo();
    if (redone !== null) {
      setEditingObjectId(null);
      setContextMenu(null);
    }
  }, [history, isReadOnly]);

  const handleClearBoard = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    history.transaction("Clear board", () => {
      store.clear();
    });
    setSelectedObjectIds([]);
    setEditingObjectId(null);
    setContextMenu(null);
    setToolMode("select");
  }, [history, isReadOnly, store]);

  const handleLoadSampleBoard = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    history.transaction("Load sample board", () => {
      store.replaceObjects(SAMPLE_BOARD_OBJECTS);
    });
    setSelectedObjectIds([]);
    setEditingObjectId(null);
    setContextMenu(null);
    setToolMode("select");
    scheduleFitToContent();
  }, [history, isReadOnly, scheduleFitToContent, store]);

  const handleExportBoard = useCallback(() => {
    setIsExportOpen(true);
  }, []);

  const handleApplyTemplate = useCallback(
    (templateId: BoardTemplateId, mode: "append" | "replace") => {
      if (isReadOnly) {
        return;
      }
      const existing = store.getObjects();
      const offsetX = mode === "append" && existing.length > 0 ? 120 : 0;
      const offsetY = mode === "append" && existing.length > 0 ? 80 : 0;
      const idPrefix = `${templateId}-${Math.random().toString(36).slice(2, 8)}`;
      const templateObjects = buildTemplateObjects(templateId, {
        idPrefix,
        offsetX,
        offsetY,
        updatedBy: "local-user",
      });
      history.transaction(`Insert ${templateId.replace("_", " ")} template`, () => {
        if (mode === "replace") {
          store.replaceObjects(templateObjects);
        } else {
          store.addObjects(templateObjects);
        }
      });
      setSelectedObjectIds([]);
      setEditingObjectId(null);
      setToolMode("select");
      showToast("success", `Inserted ${templateObjects.length} template objects.`);
      scheduleFitToContent();
    },
    [history, isReadOnly, scheduleFitToContent, showToast, store],
  );

  const handleCreateBoardFromTemplate = useCallback(
    async (template: BoardTemplateSummary) => {
      if (!DEFAULT_API_CLIENT.hasAuth()) {
        handleApplyTemplate(template.id, "replace");
        return;
      }
      try {
        const wsRes = await DEFAULT_API_CLIENT.listWorkspaces(1, 1);
        const wsId =
          wsRes.workspaces[0]?.id ??
          (await DEFAULT_API_CLIENT.createWorkspace("My Workspace")).workspace.id;
        const created = await DEFAULT_API_CLIENT.createBoard(wsId, {
          title: template.defaultTitle,
          templateId: template.id,
        });
        showToast("success", `Created "${created.board.title}" from template`);
        onOpenBoardMode(created.board.id);
      } catch (err) {
        showToast(
          "error",
          err instanceof Error ? err.message : "Failed to create board from template.",
        );
      }
    },
    [handleApplyTemplate, onOpenBoardMode, showToast],
  );

  const handlePlaceCommentPin = useCallback(
    (worldPoint: Point) => {
      if (!canCommentOnCanvas) {
        return;
      }
      setPendingCommentAnchor({ position: worldPoint });
      setActiveCommentThreadId(null);
      setIsAiPanelOpen(false);
      setIsNotificationsOpen(false);
      setIsHistoryOpen(false);
      setIsCommentsOpen(true);
      setToolMode("select");
    },
    [canCommentOnCanvas],
  );

  const handleAddCommentForObject = useCallback(
    (obj: BoardObject) => {
      if (!canCommentOnCanvas) {
        return;
      }
      const label =
        obj.type === "frame"
          ? obj.title || "frame"
          : obj.type === "sticky_note" || obj.type === "text" || obj.type === "shape"
            ? (obj.text ?? obj.type).slice(0, 28) || obj.type
            : obj.type;
      setPendingCommentAnchor({ objectId: obj.id, objectLabel: label });
      setActiveCommentThreadId(null);
      setIsAiPanelOpen(false);
      setIsNotificationsOpen(false);
      setIsHistoryOpen(false);
      setIsCommentsOpen(true);
    },
    [canCommentOnCanvas],
  );

  const handleJumpToComment = useCallback(
    (comment: CommentSummary) => {
      if (comment.objectId) {
        const target = store.getObjectById(comment.objectId);
        if (target) {
          const bounds = getBoardObjectBounds(target);
          viewportRef.current?.panToWorld(
            { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
            true,
          );
          setSelectedObjectIds([target.id]);
          return;
        }
      }
      if (comment.position) {
        viewportRef.current?.panToWorld(comment.position, true);
      }
    },
    [store],
  );

  const handleImportBoardFile = useCallback(
    async (file: File) => {
      if (isReadOnly) {
        return;
      }
      const result = await readBoardJsonFile(file);
      if (!result.ok) {
        showToast("error", `Import failed: ${result.error}`);
        return;
      }

      const imported = result.snapshot;
      history.transaction("Import board", () => {
        store.replaceObjects(imported.objects);
        store.updateBoardMeta({
          title: imported.meta.title,
          updatedAt: new Date().toISOString(),
        });
      });

      setSelectedObjectIds([]);
      setEditingObjectId(null);
      setContextMenu(null);
      setToolMode("select");
      showToast(
        "success",
        `Imported "${imported.meta.title}" (${imported.objects.length} ${imported.objects.length === 1 ? "object" : "objects"})`,
      );
      scheduleFitToContent();
    },
    [history, isReadOnly, scheduleFitToContent, showToast, store],
  );

  const handleSelectedObjectIdsChange = useCallback((ids: readonly string[]) => {
    setSelectedObjectIds((current) => {
      if (current === ids) {
        return current;
      }
      if (current.length === ids.length) {
        let same = true;
        for (let i = 0; i < current.length; i += 1) {
          if (current[i] !== ids[i]) {
            same = false;
            break;
          }
        }
        if (same) {
          return current;
        }
      }
      return ids;
    });
  }, []);

  const handleUpdateObject = useCallback(
    (id: string, patch: BoardObjectPatch) => {
      if (isReadOnly) {
        return;
      }
      const target = store.getObjectById(id);
      if (!target) {
        return;
      }
      if (target.locked && !("locked" in patch && patch.locked === false)) {
        return;
      }
      const meta = getPatchHistoryMeta(patch);
      history.transaction(
        meta.label,
        () => {
          const allObjects = store.getObjects();
          const now = new Date().toISOString();
          const nextPatch: BoardObjectPatch = { ...patch, updatedAt: now };
          if (target.type === "connector" && "routeType" in patch) {
            const objectsById = buildObjectsByIdMap(allObjects);
            const draft = { ...target, ...nextPatch };
            const resolved = resolveConnectorEndpoints(draft, objectsById);
            const routed = routeConnector(resolved, {
              routeType: draft.routeType ?? "straight",
              sourceBounds: getObjectRectOrUndefined(resolved.sourceObject),
              targetBounds: getObjectRectOrUndefined(resolved.targetObject),
            });
            store.updateObject(id, {
              ...nextPatch,
              start: resolved.start,
              end: resolved.end,
              x: routed.bounds.x,
              y: routed.bounds.y,
              width: routed.bounds.width,
              height: routed.bounds.height,
            });
            return;
          }
          const connectorUpdates =
            target.type !== "connector"
              ? computeObjectChangeConnectorUpdates(allObjects, id, nextPatch, now)
              : [];
          if (connectorUpdates.length > 0) {
            store.updateObjects([{ id, patch: nextPatch }, ...connectorUpdates]);
          } else {
            store.updateObject(id, nextPatch);
          }
        },
        meta.coalesceKey ? { coalesceKey: `${id}:${meta.coalesceKey}` } : undefined,
      );
    },
    [history, isReadOnly, store],
  );

  const handleMoveObjects = useCallback(
    (targetIds: readonly string[], delta: Point, coalesceKey?: string) => {
      if (isReadOnly) {
        return;
      }
      const updates = computeMoveUpdates(store.getObjects(), targetIds, delta);
      if (updates.length > 0) {
        history.transaction(
          updates.length === 1 ? "Move object" : "Move objects",
          () => {
            store.updateObjects(updates);
          },
          coalesceKey ? { coalesceKey } : undefined,
        );
      }
    },
    [history, isReadOnly, store],
  );

  const handleResizeObject = useCallback(
    (id: string, rect: Rect) => {
      if (isReadOnly) {
        return;
      }
      const updates = computeResizeObjectUpdates(
        store.getObjects(),
        id,
        rect,
        new Date().toISOString(),
      );
      if (updates.length === 0) {
        return;
      }
      history.transaction("Resize object", () => {
        store.updateObjects(updates);
      });
    },
    [history, isReadOnly, store],
  );

  const handleResizeConnector = useCallback(
    (id: string, start: Point, end: Point, connectionPatch?: ConnectorConnectionPatch) => {
      if (isReadOnly) {
        return;
      }
      const allObjects = store.getObjects();
      const target = allObjects.find((object) => object.id === id);
      if (!target || target.type !== "connector" || target.locked) {
        return;
      }
      const now = new Date().toISOString();
      const draft = {
        ...target,
        start,
        end,
        ...(connectionPatch
          ? {
              sourceId: connectionPatch.sourceId,
              targetId: connectionPatch.targetId,
              startAnchor: connectionPatch.startAnchor,
              endAnchor: connectionPatch.endAnchor,
            }
          : {}),
      };
      if (connectionPatch) {
        if (connectionPatch.sourceId === undefined) delete draft.sourceId;
        if (connectionPatch.targetId === undefined) delete draft.targetId;
        if (connectionPatch.startAnchor === undefined) delete draft.startAnchor;
        if (connectionPatch.endAnchor === undefined) delete draft.endAnchor;
      }
      const objectsById = buildObjectsByIdMap(allObjects);
      const resolved = resolveConnectorEndpoints(draft, objectsById);
      const routed = routeConnector(resolved, {
        routeType: draft.routeType ?? "straight",
        sourceBounds: getObjectRectOrUndefined(resolved.sourceObject),
        targetBounds: getObjectRectOrUndefined(resolved.targetObject),
      });

      const label =
        connectionPatch &&
        (connectionPatch.sourceId !== target.sourceId ||
          connectionPatch.targetId !== target.targetId)
          ? "Reconnect connector"
          : "Resize connector";

      history.transaction(label, () => {
        store.updateObject(id, {
          start: resolved.start,
          end: resolved.end,
          x: routed.bounds.x,
          y: routed.bounds.y,
          width: routed.bounds.width,
          height: routed.bounds.height,
          ...(connectionPatch
            ? {
                sourceId: connectionPatch.sourceId,
                targetId: connectionPatch.targetId,
                startAnchor: connectionPatch.startAnchor,
                endAnchor: connectionPatch.endAnchor,
              }
            : {}),
          updatedAt: now,
        });
      });
    },
    [history, isReadOnly, store],
  );

  const handleDeleteSelected = useCallback(() => {
    if (isReadOnly || validSelectedIds.length === 0) {
      return;
    }
    const allObjects = store.getObjects();
    const deletableIds = getDeletableObjectIds(allObjects, validSelectedIds);
    if (deletableIds.length === 0) {
      return;
    }
    const detachUpdates = computeDetachedConnectorUpdatesForDeletedIds(
      allObjects,
      deletableIds,
      new Date().toISOString(),
    );
    history.transaction(deletableIds.length === 1 ? "Delete object" : "Delete objects", () => {
      if (detachUpdates.length > 0) {
        store.updateObjects(detachUpdates);
      }
      store.deleteObjects(deletableIds);
    });
    const deletedSet = new Set(deletableIds);
    setSelectedObjectIds((current) => current.filter((id) => !deletedSet.has(id)));
    setEditingObjectId((current) => (current && deletedSet.has(current) ? null : current));
  }, [history, isReadOnly, store, validSelectedIds]);

  const handleCopySelected = useCallback(() => {
    const nextClipboard = cloneForClipboard(store.getObjects(), validSelectedIds);
    if (nextClipboard) {
      clipboardRef.current = nextClipboard;
      setHasClipboard(true);
    }
  }, [store, validSelectedIds]);

  const handlePasteClipboard = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    const clip = clipboardRef.current;
    if (!clip || clip.objects.length === 0) {
      return;
    }
    const offset = getPasteOffset(clip.pasteCount);
    const pasted = cloneObjectsForPaste(clip.objects, {
      offset,
      existingObjects: store.getObjects(),
    });
    if (pasted.length === 0) {
      return;
    }
    clipboardRef.current = { ...clip, pasteCount: clip.pasteCount + 1 };
    history.transaction(pasted.length === 1 ? "Paste object" : "Paste objects", () => {
      store.addObjects(pasted);
    });
    setToolMode("select");
    setEditingObjectId(null);
    setSelectedObjectIds(pasted.map((object) => object.id));
  }, [history, isReadOnly, store]);

  const handleDuplicateSelected = useCallback(() => {
    if (isReadOnly || selectedObjects.length === 0) {
      return;
    }
    const cloned = cloneObjectsForPaste(selectedObjects, {
      offset: DUPLICATE_OFFSET,
      existingObjects: store.getObjects(),
    });
    if (cloned.length === 0) {
      return;
    }
    history.transaction(cloned.length === 1 ? "Duplicate object" : "Duplicate objects", () => {
      store.addObjects(cloned);
    });
    setToolMode("select");
    setEditingObjectId(null);
    setSelectedObjectIds(cloned.map((object) => object.id));
  }, [history, isReadOnly, selectedObjects, store]);

  const handleSelectAll = useCallback(() => {
    const allIds = store.getObjects().map((object) => object.id);
    setToolMode("select");
    setEditingObjectId(null);
    setSelectedObjectIds(allIds);
  }, [store]);

  const handleBringForward = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    const updates = computeBringForwardUpdates(store.getObjects(), validSelectedIds);
    if (updates.length > 0) {
      history.transaction("Bring forward", () => {
        store.updateObjects(updates);
      });
    }
  }, [history, isReadOnly, store, validSelectedIds]);

  const handleSendBackward = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    const updates = computeSendBackwardUpdates(store.getObjects(), validSelectedIds);
    if (updates.length > 0) {
      history.transaction("Send backward", () => {
        store.updateObjects(updates);
      });
    }
  }, [history, isReadOnly, store, validSelectedIds]);

  const handleBringToFront = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    const updates = computeBringToFrontUpdates(store.getObjects(), validSelectedIds);
    if (updates.length > 0) {
      history.transaction("Bring to front", () => {
        store.updateObjects(updates);
      });
    }
  }, [history, isReadOnly, store, validSelectedIds]);

  const handleSendToBack = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    const updates = computeSendToBackUpdates(store.getObjects(), validSelectedIds);
    if (updates.length > 0) {
      history.transaction("Send to back", () => {
        store.updateObjects(updates);
      });
    }
  }, [history, isReadOnly, store, validSelectedIds]);

  const handleAlign = useCallback(
    (direction: AlignDirection) => {
      if (isReadOnly) {
        return;
      }
      const updates = computeAlignUpdates(store.getObjects(), validSelectedIds, direction);
      if (updates.length > 0) {
        history.transaction(`Align ${direction}`, () => {
          store.updateObjects(updates);
        });
      }
    },
    [history, isReadOnly, store, validSelectedIds],
  );

  const handleDistribute = useCallback(
    (axis: DistributeAxis) => {
      if (isReadOnly) {
        return;
      }
      const updates = computeDistributeUpdates(store.getObjects(), validSelectedIds, axis);
      if (updates.length > 0) {
        history.transaction(`Distribute ${axis}`, () => {
          store.updateObjects(updates);
        });
      }
    },
    [history, isReadOnly, store, validSelectedIds],
  );

  const handleToggleLock = useCallback(() => {
    if (isReadOnly) {
      return;
    }
    const nextLocked = selectionLockState !== "all";
    const updates = computeLockUpdates(store.getObjects(), validSelectedIds, nextLocked);
    if (updates.length > 0) {
      history.transaction(nextLocked ? "Lock objects" : "Unlock objects", () => {
        store.updateObjects(updates);
      });
      if (nextLocked && editingObjectId && validSelectedIds.includes(editingObjectId)) {
        setEditingObjectId(null);
      }
    }
  }, [editingObjectId, history, isReadOnly, selectionLockState, store, validSelectedIds]);

  const handleStartEdit = useCallback(
    (id: string) => {
      if (isReadOnly) {
        return;
      }
      const target = store.getObjectById(id);
      if (!target || target.locked) return;
      setSelectedObjectIds([id]);
      setEditingObjectId(id);
    },
    [isReadOnly, store],
  );

  const handleObjectCreated = useCallback(
    (object: BoardObject) => {
      if (isReadOnly) {
        return;
      }
      setToolMode("select");
      setSelectedObjectIds([object.id]);
      if (object.type === "sticky_note" || object.type === "text") {
        setEditingObjectId(object.id);
      } else {
        setEditingObjectId(null);
      }
    },
    [isReadOnly],
  );

  const handleQuickAddAt = useCallback(
    (tool: CreateToolType, worldPoint: Point) => {
      if (isReadOnly) {
        return;
      }
      const created = createBoardObjectForTool(
        tool,
        { start: worldPoint },
        { existingObjects: store.getObjects() },
      );
      store.addObject(created);
      handleObjectCreated(created);
    },
    [handleObjectCreated, isReadOnly, store],
  );

  const handleQuickAddCenter = useCallback(
    (tool: CreateToolType) => {
      const center = viewportRef.current?.getViewportCenterWorld() ?? { x: 0, y: 0 };
      handleQuickAddAt(tool, center);
    },
    [handleQuickAddAt],
  );

  const handleRequestContextMenu = useCallback(
    (request: ContextMenuRequest) => {
      if (request.targetObjectId) {
        setSelectedObjectIds((current) =>
          current.includes(request.targetObjectId!) ? current : [request.targetObjectId!],
        );
        setContextMenu({
          screenPoint: request.screenPoint,
          worldPoint: request.worldPoint,
          mode: "object",
        });
      } else {
        setContextMenu({
          screenPoint: request.screenPoint,
          worldPoint: request.worldPoint,
          mode: "canvas",
        });
      }
    },
    [],
  );

  const handleToolModeChange = useCallback(
    (nextMode: ToolMode) => {
      if (isReadOnly && isCreationTool(nextMode)) {
        return;
      }
      if (nextMode === "comment" && !canCommentOnCanvas) {
        return;
      }
      setToolMode(nextMode);
      setContextMenu(null);
      if (nextMode !== "select") {
        setEditingObjectId(null);
      }
    },
    [canCommentOnCanvas, isReadOnly],
  );

  const handleShortcutAction = useCallback(
    (action: ShortcutAction) => {
      const nudgeDelta = getNudgeDelta(action);
      if (nudgeDelta) {
        if (!isReadOnly && validSelectedIds.length > 0 && !editingObjectId) {
          handleMoveObjects(
            validSelectedIds,
            nudgeDelta,
            `nudge:${[...validSelectedIds].sort().join(",")}`,
          );
        }
        return;
      }

      switch (action) {
        case "tool_select":
          handleToolModeChange("select");
          break;
        case "tool_hand":
          handleToolModeChange("hand");
          break;
        case "tool_sticky_note":
          handleToolModeChange("sticky_note");
          break;
        case "tool_rectangle":
          handleToolModeChange("rectangle");
          break;
        case "tool_ellipse":
          handleToolModeChange("ellipse");
          break;
        case "tool_text":
          handleToolModeChange("text");
          break;
        case "tool_connector":
          handleToolModeChange("connector");
          break;
        case "tool_frame":
          handleToolModeChange("frame");
          break;
        case "tool_comment":
          handleToolModeChange("comment");
          break;
        case "toggle_shortcuts_help":
          setIsShortcutsOpen((open) => !open);
          break;
        case "cancel_tool":
          if (isShortcutsOpen) {
            setIsShortcutsOpen(false);
            break;
          }
          if (contextMenu) {
            setContextMenu(null);
            break;
          }
          viewportRef.current?.cancelInteraction?.();
          setToolMode("select");
          setEditingObjectId(null);
          setSelectedObjectIds([]);
          break;
        case "delete_selected":
          if (!editingObjectId) {
            handleDeleteSelected();
          }
          break;
        case "copy_selected":
          handleCopySelected();
          break;
        case "paste_clipboard":
          handlePasteClipboard();
          break;
        case "duplicate_selected":
          handleDuplicateSelected();
          break;
        case "select_all":
          handleSelectAll();
          break;
        case "undo":
          handleUndo();
          break;
        case "redo":
          handleRedo();
          break;
        case "bring_forward":
          handleBringForward();
          break;
        case "send_backward":
          handleSendBackward();
          break;
        case "bring_to_front":
          handleBringToFront();
          break;
        case "send_to_back":
          handleSendToBack();
          break;
        case "zoom_in":
          handleZoomIn();
          break;
        case "zoom_out":
          handleZoomOut();
          break;
        case "reset_viewport":
          handleZoomReset();
          break;
        case "fit_to_content":
          handleFitToContent();
          break;
      }
    },
    [
      contextMenu,
      editingObjectId,
      handleBringForward,
      handleBringToFront,
      handleCopySelected,
      handleDeleteSelected,
      handleDuplicateSelected,
      handleFitToContent,
      handleMoveObjects,
      handlePasteClipboard,
      handleRedo,
      handleSelectAll,
      handleSendBackward,
      handleSendToBack,
      handleToolModeChange,
      handleUndo,
      handleZoomIn,
      handleZoomOut,
      handleZoomReset,
      isReadOnly,
      isShortcutsOpen,
      validSelectedIds,
    ],
  );

  const { isSpacePressed } = useBoardKeyboardShortcuts({
    isEditing: effectiveEditingObjectId !== null,
    isModalOpen: isShortcutsOpen,
    onAction: handleShortcutAction,
  });

  // Support keyboard ContextMenu / Shift+F10 opening the menu on the active selection.
  useEffect(() => {
    const handleContextKey = (event: KeyboardEvent) => {
      const isContextKey =
        event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
      if (!isContextKey || isShortcutsOpen || effectiveEditingObjectId !== null) {
        return;
      }
      if (selectedObjects.length === 0) {
        return;
      }
      const bounds = getRectBounds(selectedObjects.map((obj) => getBoardObjectBounds(obj)));
      if (!bounds) {
        return;
      }
      event.preventDefault();
      const { viewport } = transientStore.getViewportSnapshot();
      const centerWorld = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      const screenPoint = worldToScreen(centerWorld, viewport);
      setContextMenu({
        screenPoint,
        worldPoint: centerWorld,
        mode: "object",
      });
    };
    window.addEventListener("keydown", handleContextKey);
    return () => window.removeEventListener("keydown", handleContextKey);
  }, [effectiveEditingObjectId, isShortcutsOpen, selectedObjects, transientStore]);

  return (
    <main className="whiteboard-shell">
      <ReactFlowBoard
        store={store}
        toolMode={effectiveToolMode}
        gridMode={gridMode}
        snapEnabled={snapEnabled}
        isSpacePressed={isSpacePressed}
        selectedObjectIds={validSelectedIds}
        editingObjectId={effectiveEditingObjectId}
        isReadOnly={isReadOnly}
        canComment={canCommentOnCanvas}
        collaborators={collabSnapshot.collaborators}
        transientStore={transientStore}
        viewportRef={viewportRef}
        onSelectedObjectIdsChange={handleSelectedObjectIdsChange}
        onEditingObjectIdChange={setEditingObjectId}
        onObjectCreated={handleObjectCreated}
        onUpdateObject={handleUpdateObject}
        onMoveObjects={handleMoveObjects}
        onResizeObject={handleResizeObject}
        onResizeConnector={handleResizeConnector}
        onRequestContextMenu={handleRequestContextMenu}
        onPlaceCommentPin={handlePlaceCommentPin}
      />

      {activeServerBoardId && boardComments.comments.length > 0 && (
        <CommentPinsOverlay
          comments={boardComments.comments}
          objects={snapshot.objects}
          transientStore={transientStore}
          activeThreadId={activeCommentThreadId}
          onSelectThread={(threadId) => {
            setActiveCommentThreadId(threadId);
            setIsAiPanelOpen(false);
            setIsNotificationsOpen(false);
            setIsHistoryOpen(false);
            setIsCommentsOpen(true);
          }}
        />
      )}

      <OfflineBanner
        networkStatus={networkStatus}
        onRetry={activeServerBoardId ? collaboration.reconnect : undefined}
      />

      {snapshot.objects.length === 0 && (
        <EmptyBoardState
          isReadOnly={isReadOnly}
          canComment={canCommentOnCanvas}
          onQuickAdd={handleQuickAddCenter}
          onLoadSampleBoard={handleLoadSampleBoard}
          onOpenTemplates={() => setIsTemplatesOpen(true)}
          onOpenShortcuts={handleToggleShortcuts}
        />
      )}

      <div className="hud-layer" role="region" aria-label="Whiteboard controls">
        <TopToolbar
          boardTitle={snapshot.meta.title}
          objectCount={snapshot.objects.length}
          snapEnabled={snapEnabled}
          isMiniMapOpen={isMiniMapOpen}
          isShortcutsOpen={isShortcutsOpen}
          isAiPanelOpen={isAiPanelOpen}
          aiActiveCount={aiJobs.activeCount}
          isCommentsOpen={isCommentsOpen}
          openCommentCount={boardComments.openThreadCount}
          isNotificationsOpen={isNotificationsOpen}
          unreadNotificationCount={notifications.unreadCount}
          isHistoryOpen={isHistoryOpen}
          networkStatus={networkStatus}
          canUndo={historyState.canUndo}
          canRedo={historyState.canRedo}
          undoLabel={historyState.undoLabel}
          redoLabel={historyState.redoLabel}
          persistenceStatus={persistence.status}
          persistenceError={persistence.error}
          storageMode={activeServerBoardId ? "server" : "local"}
          isGuestShare={isGuestShare}
          realtimeStatus={collabSnapshot.status}
          realtimeError={collabSnapshot.error}
          isReadOnly={isReadOnly}
          canExport={!activeServerBoardId || boardCapabilities.canExport}
          readOnlyReason={collabSnapshot.readOnlyReason}
          collaborators={collabSnapshot.collaborators}
          onOpenBoards={() => setIsServerBoardsOpen(true)}
          onOpenShare={() => setIsShareOpen(true)}
          onRetrySave={activeServerBoardId ? collaboration.reconnect : persistence.retrySave}
          onRenameBoard={handleRenameBoard}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onToggleSnap={handleToggleSnap}
          onToggleMiniMap={handleToggleMiniMap}
          onToggleShortcuts={handleToggleShortcuts}
          onToggleAiPanel={handleToggleAiPanel}
          onToggleComments={handleToggleComments}
          onToggleNotifications={handleToggleNotifications}
          onToggleHistory={handleToggleHistory}
          onOpenTemplates={() => setIsTemplatesOpen(true)}
          onFitToContent={handleFitToContent}
          onSelectAll={handleSelectAll}
          onExportBoard={handleExportBoard}
          onImportBoardFile={handleImportBoardFile}
          onLoadSampleBoard={handleLoadSampleBoard}
          onClearBoard={handleClearBoard}
        />

        <CanvasToolbar
          toolMode={effectiveToolMode}
          isSpacePressed={isSpacePressed}
          isReadOnly={isReadOnly}
          canComment={canCommentOnCanvas}
          transientStore={transientStore}
          onToolModeChange={handleToolModeChange}
        />

        {selectedObjects.length > 0 && (
          <ObjectToolbar
            selectedObjects={selectedObjects}
            lockState={selectionLockState}
            isReadOnly={isReadOnly}
            transientStore={transientStore}
            onUpdate={handleUpdateObject}
            onAlign={handleAlign}
            onDistribute={handleDistribute}
            onCopy={handleCopySelected}
            onDuplicate={handleDuplicateSelected}
            onBringForward={handleBringForward}
            onSendBackward={handleSendBackward}
            onBringToFront={handleBringToFront}
            onSendToBack={handleSendToBack}
            onToggleLock={handleToggleLock}
            onDelete={handleDeleteSelected}
            onStartEdit={handleStartEdit}
            {...(activeServerBoardId && !isReadOnly && boardCapabilities.canGenerateAi
              ? { onClusterWithAi: handleClusterWithAi }
              : {})}
            {...(activeServerBoardId && canCommentOnCanvas
              ? { onAddCommentForObject: handleAddCommentForObject }
              : {})}
          />
        )}

        <AiPanel
          isOpen={isAiPanelOpen}
          isServerBoard={Boolean(activeServerBoardId)}
          canGenerate={boardCapabilities.canGenerateAi}
          canApply={boardCapabilities.canApplyAi}
          selectedObjectIds={validSelectedIds}
          preferredJobType={preferredAiJobType}
          controller={aiJobs}
          onClose={() => setIsAiPanelOpen(false)}
          onOpenBoards={() => {
            setIsAiPanelOpen(false);
            setIsServerBoardsOpen(true);
          }}
        />

        <CommentsPanel
          isOpen={isCommentsOpen}
          isServerBoard={Boolean(activeServerBoardId)}
          comments={boardComments.comments}
          collaborators={boardComments.collaborators}
          filter={boardComments.filter}
          loading={boardComments.loading}
          error={boardComments.error}
          canComment={boardComments.canComment}
          canResolve={boardComments.canResolve}
          currentUserId={boardComments.currentUserId}
          activeThreadId={activeCommentThreadId}
          pendingAnchor={pendingCommentAnchor}
          onClearPendingAnchor={() => setPendingCommentAnchor(null)}
          onFilterChange={boardComments.setFilter}
          onSelectThread={setActiveCommentThreadId}
          onJumpToComment={handleJumpToComment}
          onCreateComment={boardComments.createComment}
          onUpdateComment={boardComments.updateComment}
          onDeleteComment={boardComments.deleteComment}
          onResolveComment={boardComments.resolveComment}
          onReopenComment={boardComments.reopenComment}
          onOpenBoards={() => {
            setIsCommentsOpen(false);
            setIsServerBoardsOpen(true);
          }}
          onClose={() => setIsCommentsOpen(false)}
        />

        <NotificationsPanel
          isOpen={isNotificationsOpen}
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
          onSelectNotification={handleSelectNotification}
          onLoadMore={() => void notifications.loadMore()}
          onOpenSignIn={() => {
            setIsNotificationsOpen(false);
            setIsServerBoardsOpen(true);
          }}
          onClose={() => setIsNotificationsOpen(false)}
        />

        <HistoryPanel
          isOpen={isHistoryOpen}
          isServerBoard={Boolean(activeServerBoardId)}
          boardId={activeServerBoardId}
          apiClient={DEFAULT_API_CLIENT}
          canRestore={boardCapabilities.canRestoreVersion}
          canUndoAi={boardCapabilities.canApplyAi}
          undoableAiJobIds={undoableAiJobIds}
          undoLabel={historyState.undoLabel}
          redoLabel={historyState.redoLabel}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onUndoAiJob={aiJobs.undoJob}
          onVersionRestored={() => history.clear()}
          onClose={() => setIsHistoryOpen(false)}
          onNotify={showToast}
        />

        {isMiniMapOpen && (
          <MiniMapNavigator
            objects={snapshot.objects}
            selectedObjectIds={validSelectedIds}
            transientStore={transientStore}
            onPanToWorld={handlePanToWorld}
            onClose={handleCloseMiniMap}
          />
        )}

        <ZoomControls
          transientStore={transientStore}
          gridMode={gridMode}
          onCycleGridMode={handleCycleGridMode}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onSetZoom={handleSetZoom}
          onZoomReset={handleZoomReset}
          onFitToContent={handleFitToContent}
        />
      </div>

      <ContextMenu
        menu={contextMenu}
        selectedObjects={selectedObjects}
        lockState={selectionLockState}
        isReadOnly={isReadOnly}
        hasClipboard={hasClipboard}
        totalObjects={snapshot.objects.length}
        gridMode={gridMode}
        isMiniMapOpen={isMiniMapOpen}
        onClose={handleCloseContextMenu}
        onStartEdit={handleStartEdit}
        onCopy={handleCopySelected}
        onPaste={handlePasteClipboard}
        onDuplicate={handleDuplicateSelected}
        onBringToFront={handleBringToFront}
        onBringForward={handleBringForward}
        onSendBackward={handleSendBackward}
        onSendToBack={handleSendToBack}
        onAlign={handleAlign}
        onDistribute={handleDistribute}
        onToggleLock={handleToggleLock}
        onDelete={handleDeleteSelected}
        onQuickAddAt={handleQuickAddAt}
        onSelectAll={handleSelectAll}
        onFitToContent={handleFitToContent}
        onZoomReset={handleZoomReset}
        onCycleGridMode={handleCycleGridMode}
        onToggleMiniMap={handleToggleMiniMap}
        onClearBoard={handleClearBoard}
      />

      <KeyboardShortcutsModal isOpen={isShortcutsOpen} onClose={handleCloseShortcuts} />

      <TemplatePickerModal
        isOpen={isTemplatesOpen}
        isServerBoard={Boolean(activeServerBoardId)}
        canApplyToCurrentBoard={!isReadOnly}
        onClose={() => setIsTemplatesOpen(false)}
        onApplyTemplate={handleApplyTemplate}
        onCreateBoardFromTemplate={(tpl) => void handleCreateBoardFromTemplate(tpl)}
      />

      <ExportModal
        isOpen={isExportOpen}
        snapshot={snapshot}
        selectedIds={validSelectedIds}
        canExport={!activeServerBoardId || boardCapabilities.canExport}
        onClose={() => setIsExportOpen(false)}
        onNotify={showToast}
      />

      <ShareBoardModal
        isOpen={isShareOpen}
        boardId={activeServerBoardId}
        boardTitle={snapshot.meta.title}
        apiClient={DEFAULT_API_CLIENT}
        onClose={() => setIsShareOpen(false)}
        onNotify={showToast}
      />

      <AcceptInviteDialog
        token={pendingInviteToken && DEFAULT_API_CLIENT.hasAuth() ? pendingInviteToken : null}
        apiClient={DEFAULT_API_CLIENT}
        onClose={onClearPendingInviteToken}
        onAccepted={(inv) => {
          onClearPendingInviteToken();
          if (inv.boardId) {
            onOpenBoardMode(inv.boardId);
          } else {
            setIsServerBoardsOpen(true);
          }
        }}
        onNotify={showToast}
      />

      <ServerBoardsModal
        isOpen={isServerBoardsOpen}
        apiClient={DEFAULT_API_CLIENT}
        localRepository={DEFAULT_BOARD_REPOSITORY}
        localBoardId={DEFAULT_BOARD_ID}
        activeServerBoardId={activeServerBoardId}
        pendingInviteToken={pendingInviteToken}
        initialTab={serverBoardsInitialTab}
        onClearInitialTab={() => setServerBoardsInitialTab(null)}
        notifications={notifications}
        onSelectNotification={handleSelectNotification}
        onClearPendingInviteToken={onClearPendingInviteToken}
        onClose={() => setIsServerBoardsOpen(false)}
        onOpenBoard={onOpenBoardMode}
        onNotify={showToast}
      />

      <ToastNotice
        toast={
          toast ??
          (persistence.error
            ? { id: -1, tone: "error", text: persistence.error }
            : null)
        }
        onDismiss={() => {
          if (toast) {
            dismissToast();
          } else {
            persistence.dismissError();
          }
        }}
      />
    </main>
  );
}
