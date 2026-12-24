import type { GridMode, Point } from "@mirro/canvas-engine";
import type { ToolMode } from "../canvas/canvas-adapter.js";
import {
  CursorIcon,
  FitContentIcon,
  GridDotsIcon,
  GridLinesIcon,
  GridOffIcon,
  HandIcon,
  ResetViewIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./Icons.js";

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
  dots: "Dot grid (click to switch to lines)",
  lines: "Line grid (click to hide grid)",
  none: "Grid hidden (click to show dots)",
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

      <nav className="hud-panel hud-tool-rail" aria-label="Navigation tools">
        <button
          type="button"
          className={`tool-button ${toolMode === "select" ? "is-active" : ""}`}
          aria-label="Select mode (V)"
          aria-pressed={toolMode === "select"}
          title="Select (V)"
          onClick={() => onToolModeChange("select")}
        >
          <CursorIcon />
        </button>
        <button
          type="button"
          className={`tool-button ${toolMode === "hand" ? "is-active" : ""}`}
          aria-label="Pan hand tool (H)"
          aria-pressed={toolMode === "hand"}
          title="Hand / Pan (H or hold Space)"
          onClick={() => onToolModeChange("hand")}
        >
          <HandIcon />
        </button>
      </nav>

      <div className="hud-panel hud-bottom-left" aria-label="Cursor world coordinates">
        <span className="coord-label">X</span>
        <span className="coord-value">{cursorWorld ? Math.round(cursorWorld.x) : 0}</span>
        <span className="coord-divider" aria-hidden="true" />
        <span className="coord-label">Y</span>
        <span className="coord-value">{cursorWorld ? Math.round(cursorWorld.y) : 0}</span>
      </div>

      <div className="hud-panel hud-bottom-right" role="toolbar" aria-label="Viewport controls">
        <button
          type="button"
          className="tool-button"
          aria-label={GRID_LABELS[gridMode]}
          title={GRID_LABELS[gridMode]}
          onClick={onCycleGridMode}
        >
          {gridMode === "dots" ? (
            <GridDotsIcon />
          ) : gridMode === "lines" ? (
            <GridLinesIcon />
          ) : (
            <GridOffIcon />
          )}
        </button>

        <span className="toolbar-divider" aria-hidden="true" />

        <button
          type="button"
          className="tool-button"
          aria-label="Fit to content (Shift+1)"
          title="Fit to content (Shift+1)"
          onClick={onFitToContent}
        >
          <FitContentIcon />
        </button>

        <button
          type="button"
          className="tool-button"
          aria-label="Reset viewport (Ctrl+0)"
          title="Reset viewport to 100% centered (Ctrl+0)"
          onClick={onZoomReset}
        >
          <ResetViewIcon />
        </button>

        <span className="toolbar-divider" aria-hidden="true" />

        <button
          type="button"
          className="tool-button"
          aria-label="Zoom out (Ctrl+-)"
          title="Zoom out (Ctrl+-)"
          onClick={onZoomOut}
        >
          <ZoomOutIcon />
        </button>

        <button
          type="button"
          className="zoom-readout"
          aria-label={`Current zoom ${zoomPercent}. Click to reset viewport.`}
          title="Reset zoom to 100% (Ctrl+0)"
          onClick={onZoomReset}
        >
          {zoomPercent}
        </button>

        <button
          type="button"
          className="tool-button"
          aria-label="Zoom in (Ctrl++)"
          title="Zoom in (Ctrl++)"
          onClick={onZoomIn}
        >
          <ZoomInIcon />
        </button>
      </div>
    </div>
  );
}
