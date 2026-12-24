import { createInMemoryBoardStore } from "@mirro/canvas-engine";
import type { GridMode, Point } from "@mirro/canvas-engine";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardViewportHandle, ToolMode } from "./canvas/canvas-adapter.js";
import { cycleGridMode, isEditableElement, resolveShortcutAction } from "./canvas/interactions.js";
import { ReactFlowBoard } from "./canvas/react-flow/ReactFlowBoard.js";
import { SAMPLE_BOARD_OBJECTS } from "./canvas/sample-board.js";
import { CanvasToolbar } from "./components/CanvasToolbar.js";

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

  const viewportRef = useRef<BoardViewportHandle | null>(null);
  const [toolMode, setToolMode] = useState<ToolMode>("select");
  const [gridMode, setGridMode] = useState<GridMode>("dots");
  const [zoom, setZoom] = useState(1);
  const [cursorWorld, setCursorWorld] = useState<Point | null>(null);

  const handleZoomIn = useCallback(() => viewportRef.current?.zoomIn(), []);
  const handleZoomOut = useCallback(() => viewportRef.current?.zoomOut(), []);
  const handleZoomReset = useCallback(() => viewportRef.current?.resetViewport(), []);
  const handleFitToContent = useCallback(() => viewportRef.current?.fitToContent(), []);
  const handleCycleGridMode = useCallback(() => {
    setGridMode((current) => cycleGridMode(current));
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const action = resolveShortcutAction({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        targetIsEditable: isEditableElement(event.target),
      });

      if (!action) {
        return;
      }

      event.preventDefault();
      switch (action) {
        case "tool_select":
          setToolMode("select");
          break;
        case "tool_hand":
          setToolMode("hand");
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
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleFitToContent, handleZoomIn, handleZoomOut, handleZoomReset]);

  return (
    <main className="whiteboard-shell">
      <ReactFlowBoard
        store={store}
        toolMode={toolMode}
        gridMode={gridMode}
        viewportRef={viewportRef}
        onZoomChange={setZoom}
        onCursorWorldChange={setCursorWorld}
      />
      <CanvasToolbar
        boardTitle={store.getBoardMeta().title}
        toolMode={toolMode}
        gridMode={gridMode}
        zoom={zoom}
        cursorWorld={cursorWorld}
        onToolModeChange={setToolMode}
        onCycleGridMode={handleCycleGridMode}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onZoomReset={handleZoomReset}
        onFitToContent={handleFitToContent}
      />
    </main>
  );
}
