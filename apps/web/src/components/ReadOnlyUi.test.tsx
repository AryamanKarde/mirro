import type { StickyNoteObject } from "@mirro/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBoardTransientStore } from "../canvas/transient-store.js";
import { CanvasToolbar } from "./CanvasToolbar.js";
import { ContextMenu } from "./ContextMenu.js";
import { EmptyBoardState } from "./EmptyBoardState.js";
import { ObjectToolbar } from "./ObjectToolbar.js";
import { TemplatePickerModal } from "./TemplatePickerModal.js";
import { TopToolbar } from "./TopToolbar.js";

const SAMPLE_NOTE: StickyNoteObject = {
  id: "n1",
  type: "sticky_note",
  x: 100,
  y: 100,
  width: 200,
  height: 150,
  zIndex: 1,
  rotation: 0,
  text: "Note",
  backgroundColor: "#fef08a",
  textColor: "#0f172a",
  updatedAt: "2026-12-27T00:00:00.000Z",
  updatedBy: "u1",
};

function isButtonDisabledByLabel(html: string, label: string): boolean {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(new RegExp(`<button[^>]*aria-label="${escaped}"[^>]*>`));
  if (!match) {
    throw new Error(`Button with aria-label="${label}" not found`);
  }
  return /\bdisabled=""/.test(match[0]);
}

describe("Read-only UI enforcement (Viewer & Commenter)", () => {
  it("disables creation tools in CanvasToolbar when read-only while gating Comment tool on canComment", () => {
    const transientStore = createBoardTransientStore();

    const viewerHtml = renderToStaticMarkup(
      <CanvasToolbar
        toolMode="select"
        isReadOnly
        canComment={false}
        transientStore={transientStore}
        onToolModeChange={vi.fn()}
      />,
    );
    expect(isButtonDisabledByLabel(viewerHtml, "Sticky note (N)")).toBe(true);
    expect(isButtonDisabledByLabel(viewerHtml, "Rectangle (R)")).toBe(true);
    expect(isButtonDisabledByLabel(viewerHtml, "Ellipse (O)")).toBe(true);
    expect(isButtonDisabledByLabel(viewerHtml, "Text (T)")).toBe(true);
    expect(isButtonDisabledByLabel(viewerHtml, "Connector (L)")).toBe(true);
    expect(isButtonDisabledByLabel(viewerHtml, "Frame (F)")).toBe(true);
    expect(isButtonDisabledByLabel(viewerHtml, "Comment (C)")).toBe(true);
    expect(isButtonDisabledByLabel(viewerHtml, "Select (V)")).toBe(false);
    expect(isButtonDisabledByLabel(viewerHtml, "Hand / Pan (H)")).toBe(false);

    const commenterHtml = renderToStaticMarkup(
      <CanvasToolbar
        toolMode="select"
        isReadOnly
        canComment
        transientStore={transientStore}
        onToolModeChange={vi.fn()}
      />,
    );
    expect(isButtonDisabledByLabel(commenterHtml, "Sticky note (N)")).toBe(true);
    expect(isButtonDisabledByLabel(commenterHtml, "Comment (C)")).toBe(false);
  });

  it("renders a read-only static title and disables undo/redo in TopToolbar", () => {
    const html = renderToStaticMarkup(
      <TopToolbar
        boardTitle="Shared Board"
        objectCount={2}
        snapEnabled
        isMiniMapOpen={false}
        isShortcutsOpen={false}
        canUndo
        canRedo
        undoLabel="Move object"
        redoLabel="Delete object"
        persistenceStatus="saved"
        persistenceError={null}
        storageMode="server"
        realtimeStatus="connected"
        isReadOnly
        readOnlyReason="You have view-only access"
        onRenameBoard={vi.fn()}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        onToggleSnap={vi.fn()}
        onToggleMiniMap={vi.fn()}
        onToggleShortcuts={vi.fn()}
        onFitToContent={vi.fn()}
        onSelectAll={vi.fn()}
        onExportBoard={vi.fn()}
        onImportBoardFile={vi.fn()}
        onLoadSampleBoard={vi.fn()}
        onClearBoard={vi.fn()}
      />,
    );

    expect(html).toContain("board-title-readonly");
    expect(html).not.toContain("board-title-button");
    expect(html).toContain("Read-only");
    expect(isButtonDisabledByLabel(html, "Undo: Move object (Ctrl+Z)")).toBe(true);
    expect(isButtonDisabledByLabel(html, "Redo: Delete object (Ctrl+Shift+Z)")).toBe(true);
  });

  it("restricts ObjectToolbar to read-only Copy and optional Add comment", () => {
    const transientStore = createBoardTransientStore();
    const html = renderToStaticMarkup(
      <ObjectToolbar
        selectedObjects={[SAMPLE_NOTE]}
        lockState="none"
        isReadOnly
        transientStore={transientStore}
        onUpdate={vi.fn()}
        onAlign={vi.fn()}
        onDistribute={vi.fn()}
        onCopy={vi.fn()}
        onDuplicate={vi.fn()}
        onBringForward={vi.fn()}
        onSendBackward={vi.fn()}
        onBringToFront={vi.fn()}
        onSendToBack={vi.fn()}
        onToggleLock={vi.fn()}
        onDelete={vi.fn()}
        onStartEdit={vi.fn()}
        onAddCommentForObject={vi.fn()}
        onClusterWithAi={vi.fn()}
      />,
    );

    expect(html).toContain("Read-only");
    expect(html).toContain("Add comment");
    expect(html).toContain("Copy");
    expect(html).not.toContain("Delete");
    expect(html).not.toContain("Duplicate");
    expect(html).not.toContain("Cluster sticky notes with AI");
  });

  it("disables mutating ContextMenu actions and keeps Copy and Select all enabled", () => {
    const objectHtml = renderToStaticMarkup(
      <ContextMenu
        menu={{ screenPoint: { x: 10, y: 10 }, worldPoint: { x: 10, y: 10 }, mode: "object" }}
        selectedObjects={[SAMPLE_NOTE]}
        lockState="none"
        isReadOnly
        hasClipboard
        totalObjects={1}
        gridMode="dots"
        isMiniMapOpen={false}
        onClose={vi.fn()}
        onStartEdit={vi.fn()}
        onCopy={vi.fn()}
        onPaste={vi.fn()}
        onDuplicate={vi.fn()}
        onBringToFront={vi.fn()}
        onBringForward={vi.fn()}
        onSendBackward={vi.fn()}
        onSendToBack={vi.fn()}
        onAlign={vi.fn()}
        onDistribute={vi.fn()}
        onToggleLock={vi.fn()}
        onDelete={vi.fn()}
        onQuickAddAt={vi.fn()}
        onSelectAll={vi.fn()}
        onFitToContent={vi.fn()}
        onZoomReset={vi.fn()}
        onCycleGridMode={vi.fn()}
        onToggleMiniMap={vi.fn()}
        onClearBoard={vi.fn()}
      />,
    );

    expect(objectHtml).not.toContain("Edit text");
    expect(objectHtml).toMatch(/disabled=""[^>]*>[\s\S]*?Duplicate/);
    expect(objectHtml).toMatch(/disabled=""[^>]*>[\s\S]*?Delete/);
    expect(objectHtml).not.toMatch(/disabled=""[^>]*>[\s\S]*?Copy/);

    const canvasHtml = renderToStaticMarkup(
      <ContextMenu
        menu={{ screenPoint: { x: 10, y: 10 }, worldPoint: { x: 10, y: 10 }, mode: "canvas" }}
        selectedObjects={[]}
        lockState="none"
        isReadOnly
        hasClipboard
        totalObjects={1}
        gridMode="dots"
        isMiniMapOpen={false}
        onClose={vi.fn()}
        onStartEdit={vi.fn()}
        onCopy={vi.fn()}
        onPaste={vi.fn()}
        onDuplicate={vi.fn()}
        onBringToFront={vi.fn()}
        onBringForward={vi.fn()}
        onSendBackward={vi.fn()}
        onSendToBack={vi.fn()}
        onAlign={vi.fn()}
        onDistribute={vi.fn()}
        onToggleLock={vi.fn()}
        onDelete={vi.fn()}
        onQuickAddAt={vi.fn()}
        onSelectAll={vi.fn()}
        onFitToContent={vi.fn()}
        onZoomReset={vi.fn()}
        onCycleGridMode={vi.fn()}
        onToggleMiniMap={vi.fn()}
        onClearBoard={vi.fn()}
      />,
    );

    expect(canvasHtml).toContain("Select all");
    expect(canvasHtml).not.toContain("Clear board");
    expect(canvasHtml).toMatch(/disabled=""[^>]*>[\s\S]*?Add element here/);
  });

  it("shows read-only EmptyBoardState and disables Insert into board in TemplatePickerModal", () => {
    const viewerEmpty = renderToStaticMarkup(
      <EmptyBoardState
        isReadOnly
        canComment={false}
        onQuickAdd={vi.fn()}
        onLoadSampleBoard={vi.fn()}
        onOpenShortcuts={vi.fn()}
      />,
    );
    expect(viewerEmpty).toContain("view-only access");
    expect(viewerEmpty).not.toContain("Load sample board");

    const commenterEmpty = renderToStaticMarkup(
      <EmptyBoardState
        isReadOnly
        canComment
        onQuickAdd={vi.fn()}
        onLoadSampleBoard={vi.fn()}
        onOpenShortcuts={vi.fn()}
      />,
    );
    expect(commenterEmpty).toContain("comment-only access");

    const templateHtml = renderToStaticMarkup(
      <TemplatePickerModal
        isOpen
        isServerBoard
        canApplyToCurrentBoard={false}
        onClose={vi.fn()}
        onApplyTemplate={vi.fn()}
        onCreateBoardFromTemplate={vi.fn()}
      />,
    );
    expect(templateHtml).toMatch(/disabled=""[^>]*>Insert into board/);
    expect(templateHtml).toContain("New board");
  });
});
