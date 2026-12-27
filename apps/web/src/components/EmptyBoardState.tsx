import type { CreateToolType } from "@mirro/canvas-engine";
import { memo } from "react";
import { FrameIcon, LayoutSampleIcon, RectangleIcon, StickyNoteIcon, TextIcon } from "./Icons.js";

export interface EmptyBoardStateProps {
  isReadOnly?: boolean;
  canComment?: boolean;
  onQuickAdd: (tool: CreateToolType) => void;
  onLoadSampleBoard: () => void;
  onOpenTemplates?: () => void;
  onOpenShortcuts: () => void;
}

/**
 * Clean onboarding card shown when the board has zero objects.
 * Only the card itself receives pointer events so canvas panning and
 * drawing tools remain usable everywhere around it.
 */
function EmptyBoardStateComponent({
  isReadOnly = false,
  canComment = false,
  onQuickAdd,
  onLoadSampleBoard,
  onOpenTemplates,
  onOpenShortcuts,
}: EmptyBoardStateProps) {
  if (isReadOnly) {
    return (
      <div className="empty-board-layer" role="region" aria-label="Empty board notice">
        <div className="empty-board-card">
          <div className="empty-board-glyph" aria-hidden="true">
            <span className="empty-glyph-note" />
            <span className="empty-glyph-shape" />
          </div>
          <h2 className="empty-board-title">This board is empty</h2>
          <p className="empty-board-subtitle">
            {canComment
              ? "You have comment-only access. You can pan, zoom, and pin comments while waiting for editors to add content."
              : "You have view-only access to this board."}
          </p>
          <div className="empty-board-footer">
            <button type="button" className="empty-sample-link" onClick={onOpenShortcuts}>
              <span>Shortcuts</span>
              <kbd className="empty-kbd">?</kbd>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="empty-board-layer" role="region" aria-label="Empty board onboarding">
      <div className="empty-board-card">
        <div className="empty-board-glyph" aria-hidden="true">
          <span className="empty-glyph-note" />
          <span className="empty-glyph-shape" />
        </div>
        <h2 className="empty-board-title">Start your blank board</h2>
        <p className="empty-board-subtitle">
          Pick a tool from the left rail, drop a starter element below, or load the sample layout.
        </p>

        <div className="empty-board-actions">
          <button
            type="button"
            className="empty-action-btn is-primary"
            onClick={() => onQuickAdd("sticky_note")}
          >
            <StickyNoteIcon />
            <span>Sticky note</span>
            <kbd className="empty-kbd">N</kbd>
          </button>
          <button
            type="button"
            className="empty-action-btn"
            onClick={() => onQuickAdd("rectangle")}
          >
            <RectangleIcon />
            <span>Shape</span>
            <kbd className="empty-kbd">R</kbd>
          </button>
          <button type="button" className="empty-action-btn" onClick={() => onQuickAdd("text")}>
            <TextIcon />
            <span>Text</span>
            <kbd className="empty-kbd">T</kbd>
          </button>
          <button type="button" className="empty-action-btn" onClick={() => onQuickAdd("frame")}>
            <FrameIcon />
            <span>Frame</span>
            <kbd className="empty-kbd">F</kbd>
          </button>
        </div>

        <div className="empty-board-footer">
          {onOpenTemplates && (
            <>
              <button type="button" className="empty-sample-link" onClick={onOpenTemplates}>
                <LayoutSampleIcon />
                <span>Browse templates</span>
              </button>
              <span className="empty-footer-dot" aria-hidden="true">
                ·
              </span>
            </>
          )}
          <button type="button" className="empty-sample-link" onClick={onLoadSampleBoard}>
            <span>Load sample board</span>
          </button>
          <span className="empty-footer-dot" aria-hidden="true">
            ·
          </span>
          <button type="button" className="empty-sample-link" onClick={onOpenShortcuts}>
            <span>Shortcuts</span>
            <kbd className="empty-kbd">?</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}

export const EmptyBoardState = memo(EmptyBoardStateComponent);
