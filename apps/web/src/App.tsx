import {
  DUPLICATE_OFFSET,
  cloneObjectsForPaste,
  computeBringForwardUpdates,
  computeConnectorBounds,
  computeLockUpdates,
  computeMoveUpdates,
  computeSendBackwardUpdates,
  createInMemoryBoardStore,
  filterExistingIds,
  getDeletableObjectIds,
  getSelectionLockState,
} from "@mirro/canvas-engine";
import type { BoardObject, BoardObjectPatch, GridMode, Point, Rect } from "@mirro/canvas-engine";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { BoardViewportHandle, ToolMode } from "./canvas/canvas-adapter.js";
import type { BoardClipboardState } from "./canvas/interaction-state.js";
import { cloneForClipboard, getPasteOffset } from "./canvas/interaction-state.js";
import type { ShortcutAction } from "./canvas/interactions.js";
import { cycleGridMode, getNudgeDelta } from "./canvas/interactions.js";
import { ReactFlowBoard } from "./canvas/react-flow/ReactFlowBoard.js";
import { SAMPLE_BOARD_OBJECTS } from "./canvas/sample-board.js";
import { useBoardKeyboardShortcuts } from "./canvas/useBoardKeyboardShortcuts.js";
import { CanvasToolbar } from "./components/CanvasToolbar.js";
import { ObjectStyleBar } from "./components/ObjectStyleBar.js";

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

  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot(), [store]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const viewportRef = useRef<BoardViewportHandle | null>(null);
  const clipboardRef = useRef<BoardClipboardState | null>(null);

  const [toolMode, setToolMode] = useState<ToolMode>("select");
  const [gridMode, setGridMode] = useState<GridMode>("dots");
  const [zoom, setZoom] = useState(1);
  const [cursorWorld, setCursorWorld] = useState<Point | null>(null);
  const [selectedObjectIds, setSelectedObjectIds] = useState<readonly string[]>([]);
  const [editingObjectId, setEditingObjectId] = useState<string | null>(null);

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
  const handleZoomReset = useCallback(() => viewportRef.current?.resetViewport(), []);
  const handleFitToContent = useCallback(() => viewportRef.current?.fitToContent(), []);
  const handleCycleGridMode = useCallback(() => {
    setGridMode((current) => cycleGridMode(current));
  }, []);

  const handleSelectedObjectIdsChange = useCallback((ids: readonly string[]) => {
    setSelectedObjectIds(ids);
  }, []);

  const handleUpdateObject = useCallback(
    (id: string, patch: BoardObjectPatch) => {
      const target = store.getObjectById(id);
      if (!target) {
        return;
      }
      // Locked objects only allow unlocking; ignore other property mutations.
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

  const handleObjectCreated = useCallback((object: BoardObject) => {
    setToolMode("select");
    setSelectedObjectIds([object.id]);
    if (object.type === "sticky_note" || object.type === "text") {
      setEditingObjectId(object.id);
    } else {
      setEditingObjectId(null);
    }
  }, []);

  const handleToolModeChange = useCallback((nextMode: ToolMode) => {
    setToolMode(nextMode);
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
        case "cancel_tool":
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
      editingObjectId,
      handleCopySelected,
      handleDeleteSelected,
      handleDuplicateSelected,
      handleFitToContent,
      handleMoveObjects,
      handlePasteClipboard,
      handleSelectAll,
      handleToolModeChange,
      handleZoomIn,
      handleZoomOut,
      handleZoomReset,
      validSelectedIds,
    ],
  );

  const { isSpacePressed } = useBoardKeyboardShortcuts({
    isEditing: editingObjectId !== null,
    onAction: handleShortcutAction,
  });

  return (
    <main className="whiteboard-shell">
      <ReactFlowBoard
        store={store}
        toolMode={toolMode}
        gridMode={gridMode}
        isSpacePressed={isSpacePressed}
        selectedObjectIds={validSelectedIds}
        editingObjectId={editingObjectId}
        viewportRef={viewportRef}
        onZoomChange={setZoom}
        onCursorWorldChange={setCursorWorld}
        onSelectedObjectIdsChange={handleSelectedObjectIdsChange}
        onEditingObjectIdChange={setEditingObjectId}
        onObjectCreated={handleObjectCreated}
        onUpdateObject={handleUpdateObject}
        onMoveObjects={handleMoveObjects}
        onResizeObject={handleResizeObject}
        onResizeConnector={handleResizeConnector}
      />
      <CanvasToolbar
        boardTitle={snapshot.meta.title}
        toolMode={toolMode}
        gridMode={gridMode}
        zoom={zoom}
        cursorWorld={cursorWorld}
        onToolModeChange={handleToolModeChange}
        onCycleGridMode={handleCycleGridMode}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onZoomReset={handleZoomReset}
        onFitToContent={handleFitToContent}
      />
      {selectedObjects.length > 0 && (
        <ObjectStyleBar
          selectedObjects={selectedObjects}
          lockState={selectionLockState}
          onUpdate={handleUpdateObject}
          onCopy={handleCopySelected}
          onDuplicate={handleDuplicateSelected}
          onBringForward={handleBringForward}
          onSendBackward={handleSendBackward}
          onToggleLock={handleToggleLock}
          onDelete={handleDeleteSelected}
          onStartEdit={(id) => {
            const target = store.getObjectById(id);
            if (!target || target.locked) return;
            setSelectedObjectIds([id]);
            setEditingObjectId(id);
          }}
        />
      )}
    </main>
  );
}
