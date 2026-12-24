import type { GridMode, Point } from "@mirro/canvas-engine";
import type { ToolMode } from "../canvas/canvas-adapter.js";
import {
  ConnectorIcon,
  CursorIcon,
  EllipseIcon,
  FitContentIcon,
  FrameIcon,
  GridDotsIcon,
  GridLinesIcon,
  GridOffIcon,
  HandIcon,
  RectangleIcon,
  ResetViewIcon,
  StickyNoteIcon,
  TextIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./Icons.js";
import { TooltipButton } from "./TooltipButton.js";

export interface CanvasToolbarProps {
  boardTitle: string;
  toolMode: ToolMode;
  gridMode: GridMode;
  zoom: number;
  cursorWorld: Point | null;
  onToolModeChange: (mode: ToolMode) => void;
  onCycleGridMode: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onFitToContent: () => void;
}

const GRID_LABELS: Record<GridMode, string> = {
  dots: "Dot grid (switch to lines)",
  lines: "Line grid (hide grid)",
  none: "Grid hidden (show dots)",
};

export function CanvasToolbar({
  boardTitle,
  toolMode,
  gridMode,
  zoom,
  cursorWorld,
  onToolModeChange,
  onCycleGridMode,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onFitToContent,
}: CanvasToolbarProps) {
  const zoomPercent = `${Math.round(zoom * 100)}%`;

  return (
    <div className="hud-layer" role="region" aria-label="Whiteboard controls">
      <header className="hud-panel hud-top-left">
        <span className="brand-mark" aria-hidden="true">
          M
        </span>
        <span className="board-title">{boardTitle}</span>
        <span className="local-badge">Local</span>
      </header>

      <nav className="hud-panel hud-tool-rail" aria-label="Whiteboard tools">
        <TooltipButton
          label="Select"
          shortcut={["V"]}
          placement="right"
          className={toolMode === "select" ? "is-active" : ""}
          aria-pressed={toolMode === "select"}
          onClick={() => onToolModeChange("select")}
        >
          <CursorIcon />
        </TooltipButton>
        <TooltipButton
          label="Hand / Pan"
          shortcut={["H"]}
          placement="right"
          className={toolMode === "hand" ? "is-active" : ""}
          aria-pressed={toolMode === "hand"}
          onClick={() => onToolModeChange("hand")}
        >
          <HandIcon />
        </TooltipButton>

        <span className="toolbar-rail-divider" aria-hidden="true" />

        <TooltipButton
          label="Sticky note"
          shortcut={["N"]}
          placement="right"
          className={toolMode === "sticky_note" ? "is-active" : ""}
          aria-pressed={toolMode === "sticky_note"}
          onClick={() => onToolModeChange("sticky_note")}
        >
          <StickyNoteIcon />
        </TooltipButton>
        <TooltipButton
          label="Rectangle"
          shortcut={["R"]}
          placement="right"
          className={toolMode === "rectangle" ? "is-active" : ""}
          aria-pressed={toolMode === "rectangle"}
          onClick={() => onToolModeChange("rectangle")}
        >
          <RectangleIcon />
        </TooltipButton>
        <TooltipButton
          label="Ellipse"
          shortcut={["O"]}
          placement="right"
          className={toolMode === "ellipse" ? "is-active" : ""}
          aria-pressed={toolMode === "ellipse"}
          onClick={() => onToolModeChange("ellipse")}
        >
          <EllipseIcon />
        </TooltipButton>
        <TooltipButton
          label="Text"
          shortcut={["T"]}
          placement="right"
          className={toolMode === "text" ? "is-active" : ""}
          aria-pressed={toolMode === "text"}
          onClick={() => onToolModeChange("text")}
        >
          <TextIcon />
        </TooltipButton>
        <TooltipButton
          label="Connector"
          shortcut={["L"]}
          placement="right"
          className={toolMode === "connector" ? "is-active" : ""}
          aria-pressed={toolMode === "connector"}
          onClick={() => onToolModeChange("connector")}
        >
          <ConnectorIcon />
        </TooltipButton>
        <TooltipButton
          label="Frame"
          shortcut={["F"]}
          placement="right"
          className={toolMode === "frame" ? "is-active" : ""}
          aria-pressed={toolMode === "frame"}
          onClick={() => onToolModeChange("frame")}
        >
          <FrameIcon />
        </TooltipButton>
      </nav>

      <div className="hud-panel hud-bottom-left" aria-label="Cursor world coordinates">
        <span className="coord-label">X</span>
        <span className="coord-value">{cursorWorld ? Math.round(cursorWorld.x) : 0}</span>
        <span className="coord-divider" aria-hidden="true" />
        <span className="coord-label">Y</span>
        <span className="coord-value">{cursorWorld ? Math.round(cursorWorld.y) : 0}</span>
      </div>

      <div className="hud-panel hud-bottom-right" role="toolbar" aria-label="Viewport controls">
        <TooltipButton
          label={GRID_LABELS[gridMode]}
          placement="top"
          onClick={onCycleGridMode}
        >
          {gridMode === "dots" ? (
            <GridDotsIcon />
          ) : gridMode === "lines" ? (
            <GridLinesIcon />
          ) : (
            <GridOffIcon />
          )}
        </TooltipButton>

        <span className="toolbar-divider" aria-hidden="true" />

        <TooltipButton
          label="Fit to content"
          shortcut={["Shift", "1"]}
          placement="top"
          onClick={onFitToContent}
        >
          <FitContentIcon />
        </TooltipButton>

        <TooltipButton
          label="Reset viewport"
          shortcut={["Ctrl", "0"]}
          placement="top"
          onClick={onZoomReset}
        >
          <ResetViewIcon />
        </TooltipButton>

        <span className="toolbar-divider" aria-hidden="true" />

        <TooltipButton
          label="Zoom out"
          shortcut={["Ctrl", "-"]}
          placement="top"
          onClick={onZoomOut}
        >
          <ZoomOutIcon />
        </TooltipButton>

        <button
          type="button"
          className="zoom-readout has-tooltip"
          aria-label={`Current zoom ${zoomPercent}. Reset viewport (Ctrl+0)`}
          onClick={onZoomReset}
        >
          {zoomPercent}
          <span className="tool-tooltip tooltip-top" aria-hidden="true">
            <span className="tool-tooltip-label">Reset zoom</span>
            <span className="tool-tooltip-keys">
              <kbd className="tool-kbd">Ctrl</kbd>
              <kbd className="tool-kbd">0</kbd>
            </span>
          </span>
        </button>

        <TooltipButton
          label="Zoom in"
          shortcut={["Ctrl", "+"]}
          placement="top"
          onClick={onZoomIn}
        >
          <ZoomInIcon />
        </TooltipButton>
      </div>
    </div>
  );
}
