import { memo, useCallback, useSyncExternalStore } from "react";
import type { ToolMode } from "../canvas/canvas-adapter.js";
import type { BoardTransientStore } from "../canvas/transient-store.js";
import {
  CommentIcon,
  ConnectorIcon,
  CursorIcon,
  EllipseIcon,
  FrameIcon,
  HandIcon,
  RectangleIcon,
  StickyNoteIcon,
  TextIcon,
} from "./Icons.js";
import { TooltipButton } from "./TooltipButton.js";

export interface CanvasToolbarProps {
  toolMode: ToolMode;
  isSpacePressed?: boolean;
  isReadOnly?: boolean;
  canComment?: boolean;
  transientStore: BoardTransientStore;
  onToolModeChange: (mode: ToolMode) => void;
}

const TOOL_HINTS: Partial<Record<ToolMode, string>> = {
  hand: "Hand / Pan · Drag to explore canvas",
  sticky_note: "Sticky note · Click or drag to place",
  rectangle: "Rectangle · Click or drag to draw",
  ellipse: "Ellipse · Click or drag to draw",
  text: "Text · Click or drag to add text",
  connector: "Connector · Drag from start to end",
  frame: "Frame · Click or drag to frame content",
  comment: "Comment · Click anywhere to pin a thread",
};

const CursorCoordinates = memo(function CursorCoordinates({
  transientStore,
}: {
  transientStore: BoardTransientStore;
}) {
  const subscribe = useCallback(
    (listener: () => void) => transientStore.subscribeCursor(listener),
    [transientStore],
  );
  const getSnapshot = useCallback(() => transientStore.getCursorWorld(), [transientStore]);
  const cursorWorld = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return (
    <div className="hud-panel hud-bottom-left" aria-label="Cursor world coordinates">
      <span className="coord-label">X</span>
      <span className="coord-value">{cursorWorld ? Math.round(cursorWorld.x) : 0}</span>
      <span className="coord-divider" aria-hidden="true" />
      <span className="coord-label">Y</span>
      <span className="coord-value">{cursorWorld ? Math.round(cursorWorld.y) : 0}</span>
    </div>
  );
});

/**
 * Left vertical tool rail with crisp active-tool indicators, an active tool
 * status hint pill, and an isolated cursor-coordinate readout that updates
 * independently of the root App tree.
 */
function CanvasToolbarComponent({
  toolMode,
  isSpacePressed = false,
  isReadOnly = false,
  canComment = true,
  transientStore,
  onToolModeChange,
}: CanvasToolbarProps) {
  const effectiveTool = isSpacePressed ? "hand" : toolMode;
  const activeHint = isSpacePressed ? "Panning · Release Space to return" : TOOL_HINTS[toolMode];

  return (
    <>
      <nav className="hud-panel hud-tool-rail" aria-label="Whiteboard tools">
        <TooltipButton
          label="Select"
          shortcut={["V"]}
          placement="right"
          className={effectiveTool === "select" ? "is-active" : ""}
          aria-pressed={effectiveTool === "select"}
          onClick={() => onToolModeChange("select")}
        >
          <CursorIcon />
        </TooltipButton>
        <TooltipButton
          label="Hand / Pan"
          shortcut={["H"]}
          placement="right"
          className={effectiveTool === "hand" ? "is-active" : ""}
          aria-pressed={effectiveTool === "hand"}
          onClick={() => onToolModeChange("hand")}
        >
          <HandIcon />
        </TooltipButton>

        <span className="toolbar-rail-divider" aria-hidden="true" />

        <TooltipButton
          label="Sticky note"
          shortcut={["N"]}
          placement="right"
          disabled={isReadOnly}
          className={effectiveTool === "sticky_note" ? "is-active" : ""}
          aria-pressed={effectiveTool === "sticky_note"}
          onClick={() => onToolModeChange("sticky_note")}
        >
          <StickyNoteIcon />
        </TooltipButton>
        <TooltipButton
          label="Rectangle"
          shortcut={["R"]}
          placement="right"
          disabled={isReadOnly}
          className={effectiveTool === "rectangle" ? "is-active" : ""}
          aria-pressed={effectiveTool === "rectangle"}
          onClick={() => onToolModeChange("rectangle")}
        >
          <RectangleIcon />
        </TooltipButton>
        <TooltipButton
          label="Ellipse"
          shortcut={["O"]}
          placement="right"
          disabled={isReadOnly}
          className={effectiveTool === "ellipse" ? "is-active" : ""}
          aria-pressed={effectiveTool === "ellipse"}
          onClick={() => onToolModeChange("ellipse")}
        >
          <EllipseIcon />
        </TooltipButton>
        <TooltipButton
          label="Text"
          shortcut={["T"]}
          placement="right"
          disabled={isReadOnly}
          className={effectiveTool === "text" ? "is-active" : ""}
          aria-pressed={effectiveTool === "text"}
          onClick={() => onToolModeChange("text")}
        >
          <TextIcon />
        </TooltipButton>
        <TooltipButton
          label="Connector"
          shortcut={["L"]}
          placement="right"
          disabled={isReadOnly}
          className={effectiveTool === "connector" ? "is-active" : ""}
          aria-pressed={effectiveTool === "connector"}
          onClick={() => onToolModeChange("connector")}
        >
          <ConnectorIcon />
        </TooltipButton>
        <TooltipButton
          label="Frame"
          shortcut={["F"]}
          placement="right"
          disabled={isReadOnly}
          className={effectiveTool === "frame" ? "is-active" : ""}
          aria-pressed={effectiveTool === "frame"}
          onClick={() => onToolModeChange("frame")}
        >
          <FrameIcon />
        </TooltipButton>
        <TooltipButton
          label="Comment"
          shortcut={["C"]}
          placement="right"
          disabled={!canComment}
          className={effectiveTool === "comment" ? "is-active" : ""}
          aria-pressed={effectiveTool === "comment"}
          onClick={() => onToolModeChange("comment")}
        >
          <CommentIcon />
        </TooltipButton>
      </nav>

      {activeHint && (
        <div className="active-tool-hint" role="status" aria-live="polite">
          <span className="active-tool-dot" aria-hidden="true" />
          <span>{activeHint}</span>
          {!isSpacePressed && toolMode !== "hand" && (
            <kbd className="hint-kbd">Esc</kbd>
          )}
        </div>
      )}

      <CursorCoordinates transientStore={transientStore} />
    </>
  );
}

export const CanvasToolbar = memo(CanvasToolbarComponent);
