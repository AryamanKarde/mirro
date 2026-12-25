import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BOARD_TEMPLATES } from "@mirro/canvas-engine";
import { OfflineBanner } from "./OfflineBanner.js";
import { TemplatePickerModal } from "./TemplatePickerModal.js";
import { ExportModal } from "./ExportModal.js";
import { HistoryPanel } from "./HistoryPanel.js";
import { CommentsPanel } from "./CommentsPanel.js";
import type { MirroApiClient } from "../api/mirro-api-client.js";

const mockApiClient = {} as MirroApiClient;

describe("New UI features (Templates, Exports, Offline, History, Comments)", () => {
  it("renders all 6 templates in TemplatePickerModal", () => {
    const html = renderToStaticMarkup(
      <TemplatePickerModal
        isOpen
        isServerBoard
        onClose={vi.fn()}
        onApplyTemplate={vi.fn()}
        onCreateBoardFromTemplate={vi.fn()}
      />,
    );
    for (const tpl of BOARD_TEMPLATES) {
      expect(html).toContain(tpl.name);
    }
  });

  it("renders PNG, SVG, PDF, and JSON format options in ExportModal", () => {
    const html = renderToStaticMarkup(
      <ExportModal
        isOpen
        snapshot={{
          meta: {
            id: "b1",
            title: "Demo",
            createdAt: "2026-12-25T12:00:00.000Z",
            updatedAt: "2026-12-25T12:00:00.000Z",
          },
          objects: [],
          version: 1,
        }}
        selectedIds={[]}
        canExport
        onClose={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    expect(html).toContain("PNG");
    expect(html).toContain("SVG");
    expect(html).toContain("PDF");
    expect(html).toContain("JSON");
  });

  it("renders OfflineBanner only when disconnected or reconnecting", () => {
    const onlineHtml = renderToStaticMarkup(
      <OfflineBanner
        networkStatus={{ browserOnline: true, status: "online", label: "Online", detail: "OK" }}
      />,
    );
    expect(onlineHtml).toBe("");

    const offlineHtml = renderToStaticMarkup(
      <OfflineBanner
        networkStatus={{
          browserOnline: false,
          status: "offline",
          label: "Offline",
          detail: "No internet connection.",
        }}
      />,
    );
    expect(offlineHtml).toContain("No internet connection.");
  });

  it("renders HistoryPanel local mode fallback and CommentsPanel thread view", () => {
    const historyHtml = renderToStaticMarkup(
      <HistoryPanel
        isOpen
        isServerBoard={false}
        boardId={null}
        apiClient={mockApiClient}
        undoLabel="Move note"
        onClose={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    expect(historyHtml).toContain("Move note");

    const commentsHtml = renderToStaticMarkup(
      <CommentsPanel
        isOpen
        isServerBoard
        comments={[
          {
            id: "c1",
            boardId: "b1",
            parentId: null,
            author: { id: "u1", displayName: "Alice" },
            content: "Root comment text",
            objectId: null,
            position: { x: 10, y: 20 },
            mentions: [],
            resolvedAt: null,
            resolvedBy: null,
            editedAt: null,
            createdAt: "2026-12-25T12:00:00.000Z",
            updatedAt: "2026-12-25T12:00:00.000Z",
            replies: [
              {
                id: "r1",
                boardId: "b1",
                parentId: "c1",
                author: { id: "u2", displayName: "Bob" },
                content: "Reply in thread",
                mentions: [],
                editedAt: null,
                createdAt: "2026-12-25T12:01:00.000Z",
                updatedAt: "2026-12-25T12:01:00.000Z",
              },
            ],
          },
        ]}
        collaborators={[]}
        filter="false"
        loading={false}
        error={null}
        canComment
        canResolve
        currentUserId="u1"
        activeThreadId="c1"
        pendingAnchor={null}
        onClearPendingAnchor={vi.fn()}
        onFilterChange={vi.fn()}
        onSelectThread={vi.fn()}
        onJumpToComment={vi.fn()}
        onCreateComment={vi.fn()}
        onUpdateComment={vi.fn()}
        onDeleteComment={vi.fn()}
        onResolveComment={vi.fn()}
        onReopenComment={vi.fn()}
        onOpenBoards={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(commentsHtml).toContain("Root comment text");
    expect(commentsHtml).toContain("Reply in thread");
    expect(commentsHtml).toContain("Resolve");
  });
});
