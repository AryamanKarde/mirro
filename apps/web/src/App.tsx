import {
  DUPLICATE_OFFSET,
  cloneObjectsForPaste,
  computeAlignUpdates,
  computeBringForwardUpdates,
  computeBringToFrontUpdates,
  computeConnectorBounds,
  computeDistributeUpdates,
  computeLockUpdates,
  computeMoveUpdates,
  computeSendBackwardUpdates,
  computeSendToBackUpdates,
  createBoardObjectForTool,
  createInMemoryBoardStore,
  filterExistingIds,
  getBoardObjectBounds,
  getDeletableObjectIds,
  getRectBounds,
  getSelectionLockState,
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
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { BoardViewportHandle, ContextMenuRequest, ToolMode } from "./canvas/canvas-adapter.js";
import type { BoardClipboardState } from "./canvas/interaction-state.js";
import { cloneForClipboard, getPasteOffset } from "./canvas/interaction-state.js";
import type { ShortcutAction } from "./canvas/interactions.js";
import { cycleGridMode, getNudgeDelta } from "./canvas/interactions.js";
import { ReactFlowBoard } from "./canvas/react-flow/ReactFlowBoard.js";
import { SAMPLE_BOARD_OBJECTS } from "./canvas/sample-board.js";
import { createBoardTransientStore } from "./canvas/transient-store.js";
import { useBoardKeyboardShortcuts } from "./canvas/useBoardKeyboardShortcuts.js";
import { CanvasToolbar } from "./components/CanvasToolbar.js";
import { ContextMenu } from "./components/ContextMenu.js";
import type { ContextMenuState } from "./components/ContextMenu.js";
import { EmptyBoardState } from "./components/EmptyBoardState.js";
import { KeyboardShortcutsModal } from "./components/KeyboardShortcutsModal.js";
import { MiniMapNavigator } from "./components/MiniMapNavigator.js";
import { ObjectToolbar } from "./components/ObjectToolbar.js";
import { TopToolbar } from "./components/TopToolbar.js";
import { ZoomControls } from "./components/ZoomControls.js";

function getInitialMiniMapOpen(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) {
    return true;
  }
  return window.matchMedia("(min-width: 1100px)").matches;
}

export function App() {
  const store = useMemo(
    () =>
      createInMemoryBoardStore({
        meta: {
          id: "mirro-foundation-board",
          title: "Untitled board",
        },
        initialObjects: SAMPLE_BOARD_OBJECTS,
      }),
    [],
  );

  const transientStore = useMemo(() => createBoardTransientStore(), []);

  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot(), [store]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const viewportRef = useRef<BoardViewportHandle | null>(null);
  const clipboardRef = useRef<BoardClipboardState | null>(null);

  const [toolMode, setToolMode] = useState<ToolMode>("select");
  const [gridMode, setGridMode] = useState<GridMode>("dots");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [isMiniMapOpen, setIsMiniMapOpen] = useState<boolean>(getInitialMiniMapOpen);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [hasClipboard, setHasClipboard] = useState(false);
  const [selectedObjectIds, setSelectedObjectIds] = useState<readonly string[]>([]);
  const [editingObjectId, setEditingObjectId] = useState<string | null>(null);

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
      store.updateBoardMeta({ title, updatedAt: new Date().toISOString() });
    },
    [store],
  );

  const handleClearBoard = useCallback(() => {
    store.clear();
    setSelectedObjectIds([]);
    setEditingObjectId(null);
    setContextMenu(null);
    setToolMode("select");
  }, [store]);

  const handleLoadSampleBoard = useCallback(() => {
    store.replaceObjects(SAMPLE_BOARD_OBJECTS);
    setSelectedObjectIds([]);
    setEditingObjectId(null);
    setContextMenu(null);
    setToolMode("select");
    window.requestAnimationFrame(() => {
      viewportRef.current?.fitToContent();
    });
  }, [store]);

  const handleSelectedObjectIdsChange = useCallback((ids: readonly string[]) => {
    setSelectedObjectIds(ids);
  }, []);

  const handleUpdateObject = useCallback(
    (id: string, patch: BoardObjectPatch) => {
      const target = store.getObjectById(id);
      if (!target) {
        return;
      }
      if (target.locked && !("locked" in patch && patch.locked === false)) {
        return;
      }
      store.updateObject(id, { ...patch, updatedAt: new Date().toISOString() });
    },
    [store],
  );

  const handleMoveObjects = useCallback(
    (targetIds: readonly string[], delta: Point) => {
      const updates = computeMoveUpdates(store.getObjects(), targetIds, delta);
      if (updates.length > 0) {
        store.updateObjects(updates);
      }
    },
    [store],
  );

  const handleResizeObject = useCallback(
    (id: string, rect: Rect) => {
      const target = store.getObjectById(id);
      if (!target || target.type === "connector" || target.locked) {
        return;
      }
      store.updateObject(id, {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        updatedAt: new Date().toISOString(),
      });
    },
    [store],
  );

  const handleResizeConnector = useCallback(
    (id: string, start: Point, end: Point) => {
      const target = store.getObjectById(id);
      if (!target || target.type !== "connector" || target.locked) {
        return;
      }
      const bounds = computeConnectorBounds(start, end);
      store.updateObject(id, {
        start,
        end,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        updatedAt: new Date().toISOString(),
      });
    },
    [store],
  );

  const handleDeleteSelected = useCallback(() => {
    if (validSelectedIds.length === 0) {
      return;
    }
    const deletableIds = getDeletableObjectIds(store.getObjects(), validSelectedIds);
    if (deletableIds.length === 0) {
      return;
    }
    store.deleteObjects(deletableIds);
    const deletedSet = new Set(deletableIds);
    setSelectedObjectIds((current) => current.filter((id) => !deletedSet.has(id)));
    setEditingObjectId((current) => (current && deletedSet.has(current) ? null : current));
  }, [store, validSelectedIds]);

  const handleCopySelected = useCallback(() => {
    const nextClipboard = cloneForClipboard(store.getObjects(), validSelectedIds);
    if (nextClipboard) {
      clipboardRef.current = nextClipboard;
      setHasClipboard(true);
    }
  }, [store, validSelectedIds]);

  const handlePasteClipboard = useCallback(() => {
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
    store.addObjects(pasted);
    setToolMode("select");
    setEditingObjectId(null);
    setSelectedObjectIds(pasted.map((object) => object.id));
  }, [store]);

  const handleDuplicateSelected = useCallback(() => {
    if (selectedObjects.length === 0) {
      return;
    }
    const cloned = cloneObjectsForPaste(selectedObjects, {
      offset: DUPLICATE_OFFSET,
      existingObjects: store.getObjects(),
    });
    if (cloned.length === 0) {
      return;
    }
    store.addObjects(cloned);
    setToolMode("select");
    setEditingObjectId(null);
    setSelectedObjectIds(cloned.map((object) => object.id));
  }, [selectedObjects, store]);

  const handleSelectAll = useCallback(() => {
    const allIds = store.getObjects().map((object) => object.id);
    setToolMode("select");
    setEditingObjectId(null);
    setSelectedObjectIds(allIds);
  }, [store]);

  const handleBringForward = useCallback(() => {
    const updates = computeBringForwardUpdates(store.getObjects(), validSelectedIds);
    if (updates.length > 0) {
      store.updateObjects(updates);
    }
  }, [store, validSelectedIds]);

  const handleSendBackward = useCallback(() => {
    const updates = computeSendBackwardUpdates(store.getObjects(), validSelectedIds);
    if (updates.length > 0) {
      store.updateObjects(updates);
    }
  }, [store, validSelectedIds]);

  const handleBringToFront = useCallback(() => {
    const updates = computeBringToFrontUpdates(store.getObjects(), validSelectedIds);
    if (updates.length > 0) {
      store.updateObjects(updates);
    }
  }, [store, validSelectedIds]);

  const handleSendToBack = useCallback(() => {
    const updates = computeSendToBackUpdates(store.getObjects(), validSelectedIds);
    if (updates.length > 0) {
      store.updateObjects(updates);
    }
  }, [store, validSelectedIds]);

  const handleAlign = useCallback(
    (direction: AlignDirection) => {
      const updates = computeAlignUpdates(store.getObjects(), validSelectedIds, direction);
      if (updates.length > 0) {
        store.updateObjects(updates);
      }
    },
    [store, validSelectedIds],
  );

  const handleDistribute = useCallback(
    (axis: DistributeAxis) => {
      const updates = computeDistributeUpdates(store.getObjects(), validSelectedIds, axis);
      if (updates.length > 0) {
        store.updateObjects(updates);
      }
    },
    [store, validSelectedIds],
  );

  const handleToggleLock = useCallback(() => {
    const nextLocked = selectionLockState !== "all";
    const updates = computeLockUpdates(store.getObjects(), validSelectedIds, nextLocked);
    if (updates.length > 0) {
      store.updateObjects(updates);
      if (nextLocked && editingObjectId && validSelectedIds.includes(editingObjectId)) {
        setEditingObjectId(null);
      }
    }
  }, [editingObjectId, selectionLockState, store, validSelectedIds]);

  const handleStartEdit = useCallback(
    (id: string) => {
      const target = store.getObjectById(id);
      if (!target || target.locked) return;
      setSelectedObjectIds([id]);
      setEditingObjectId(id);
    },
    [store],
  );

  const handleObjectCreated = useCallback((object: BoardObject) => {
    setToolMode("select");
    setSelectedObjectIds([object.id]);
    if (object.type === "sticky_note" || object.type === "text") {
      setEditingObjectId(object.id);
    } else {
      setEditingObjectId(null);
    }
  }, []);

  const handleQuickAddAt = useCallback(
    (tool: CreateToolType, worldPoint: Point) => {
      const created = createBoardObjectForTool(
        tool,
        { start: worldPoint },
        { existingObjects: store.getObjects() },
      );
      store.addObject(created);
      handleObjectCreated(created);
    },
    [handleObjectCreated, store],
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

  const handleToolModeChange = useCallback((nextMode: ToolMode) => {
    setToolMode(nextMode);
    setContextMenu(null);
    if (nextMode !== "select") {
      setEditingObjectId(null);
    }
  }, []);

  const handleShortcutAction = useCallback(
    (action: ShortcutAction) => {
      const nudgeDelta = getNudgeDelta(action);
      if (nudgeDelta) {
        if (validSelectedIds.length > 0 && !editingObjectId) {
          handleMoveObjects(validSelectedIds, nudgeDelta);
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
      handleSelectAll,
      handleSendBackward,
      handleSendToBack,
      handleToolModeChange,
      handleZoomIn,
      handleZoomOut,
      handleZoomReset,
      isShortcutsOpen,
      validSelectedIds,
    ],
  );

  const { isSpacePressed } = useBoardKeyboardShortcuts({
    isEditing: editingObjectId !== null,
    isModalOpen: isShortcutsOpen,
    onAction: handleShortcutAction,
  });

  // Support keyboard ContextMenu / Shift+F10 opening the menu on the active selection.
  useEffect(() => {
    const handleContextKey = (event: KeyboardEvent) => {
      const isContextKey =
        event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
      if (!isContextKey || isShortcutsOpen || editingObjectId !== null) {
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
  }, [editingObjectId, isShortcutsOpen, selectedObjects, transientStore]);

  return (
    <main className="whiteboard-shell">
      <ReactFlowBoard
        store={store}
        toolMode={toolMode}
        gridMode={gridMode}
        snapEnabled={snapEnabled}
        isSpacePressed={isSpacePressed}
        selectedObjectIds={validSelectedIds}
        editingObjectId={editingObjectId}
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
      />

      {snapshot.objects.length === 0 && (
        <EmptyBoardState
          onQuickAdd={handleQuickAddCenter}
          onLoadSampleBoard={handleLoadSampleBoard}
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
          onRenameBoard={handleRenameBoard}
          onToggleSnap={handleToggleSnap}
          onToggleMiniMap={handleToggleMiniMap}
          onToggleShortcuts={handleToggleShortcuts}
          onFitToContent={handleFitToContent}
          onSelectAll={handleSelectAll}
          onLoadSampleBoard={handleLoadSampleBoard}
          onClearBoard={handleClearBoard}
        />

        <CanvasToolbar
          toolMode={toolMode}
          isSpacePressed={isSpacePressed}
          transientStore={transientStore}
          onToolModeChange={handleToolModeChange}
        />

        {selectedObjects.length > 0 && (
          <ObjectToolbar
            selectedObjects={selectedObjects}
            lockState={selectionLockState}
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
          />
        )}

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
    </main>
  );
}
