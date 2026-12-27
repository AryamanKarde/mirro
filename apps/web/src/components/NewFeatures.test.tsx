import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BOARD_TEMPLATES } from "@mirro/canvas-engine";
import { OfflineBanner } from "./OfflineBanner.js";
import { TopToolbar } from "./TopToolbar.js";
import { TemplatePickerModal } from "./TemplatePickerModal.js";
import { ExportModal } from "./ExportModal.js";
import { HistoryPanel } from "./HistoryPanel.js";
import { CommentsPanel } from "./CommentsPanel.js";
import { NotificationsPanel } from "./NotificationsPanel.js";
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

  it("avoids duplicate status pills in TopToolbar when networkStatus matches the badge", () => {
    const baseProps = {
      boardTitle: "Sprint Board",
      objectCount: 3,
      snapEnabled: true,
      isMiniMapOpen: false,
      isShortcutsOpen: false,
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      redoLabel: null,
      persistenceStatus: "offline" as const,
      persistenceError: null,
      storageMode: "server" as const,
      onRenameBoard: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onToggleSnap: vi.fn(),
      onToggleMiniMap: vi.fn(),
      onToggleShortcuts: vi.fn(),
      onFitToContent: vi.fn(),
      onSelectAll: vi.fn(),
      onExportBoard: vi.fn(),
      onImportBoardFile: vi.fn(),
      onLoadSampleBoard: vi.fn(),
      onClearBoard: vi.fn(),
    };

    const dedupedOfflineHtml = renderToStaticMarkup(
      <TopToolbar
        {...baseProps}
        realtimeStatus="offline"
        networkStatus={{
          browserOnline: false,
          status: "offline",
          label: "Offline",
          detail: "No internet connection.",
        }}
      />,
    );
    expect(dedupedOfflineHtml).not.toContain("local-badge");
    expect(dedupedOfflineHtml).toContain("network-pill is-offline");

    const dedupedConnectingHtml = renderToStaticMarkup(
      <TopToolbar
        {...baseProps}
        persistenceStatus="saved"
        realtimeStatus="connecting"
        networkStatus={{
          browserOnline: true,
          status: "reconnecting",
          label: "Reconnecting…",
          detail: "Reconnecting…",
        }}
      />,
    );
    expect(dedupedConnectingHtml).not.toContain("local-badge");
    expect(dedupedConnectingHtml).toContain("network-pill is-reconnecting");

    const distinctErrorHtml = renderToStaticMarkup(
      <TopToolbar
        {...baseProps}
        realtimeStatus="error"
        networkStatus={{
          browserOnline: true,
          status: "offline",
          label: "Offline",
          detail: "Disconnected.",
        }}
      />,
    );
    expect(distinctErrorHtml).toContain("local-badge");
    expect(distinctErrorHtml).toContain("Sync error");
    expect(distinctErrorHtml).toContain("network-pill is-offline");

    const withoutNetworkStatusHtml = renderToStaticMarkup(
      <TopToolbar {...baseProps} realtimeStatus="offline" />,
    );
    expect(withoutNetworkStatusHtml).toContain("local-badge");
    expect(withoutNetworkStatusHtml).toContain("Offline");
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

  it("renders NotificationsPanel signed-out, empty, and unread states", () => {
    const signedOutHtml = renderToStaticMarkup(
      <NotificationsPanel
        isOpen
        isAuthenticated={false}
        notifications={[]}
        unreadCount={0}
        filter="all"
        loading={false}
        loadingMore={false}
        error={null}
        hasMore={false}
        onFilterChange={vi.fn()}
        onMarkRead={vi.fn()}
        onMarkAllRead={vi.fn()}
        onSelectNotification={vi.fn()}
        onLoadMore={vi.fn()}
        onOpenSignIn={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(signedOutHtml).toContain("Sign in to receive notifications");

    const emptyUnreadHtml = renderToStaticMarkup(
      <NotificationsPanel
        isOpen
        isAuthenticated
        notifications={[]}
        unreadCount={0}
        filter="unread"
        loading={false}
        loadingMore={false}
        error={null}
        hasMore={false}
        onFilterChange={vi.fn()}
        onMarkRead={vi.fn()}
        onMarkAllRead={vi.fn()}
        onSelectNotification={vi.fn()}
        onLoadMore={vi.fn()}
        onOpenSignIn={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(emptyUnreadHtml).toContain("You&#x27;re all caught up");

    const listHtml = renderToStaticMarkup(
      <NotificationsPanel
        isOpen
        isAuthenticated
        notifications={[
          {
            id: "n1",
            type: "COMMENT_MENTION",
            actor: { id: "u1", displayName: "Alice" },
            workspaceId: "ws1",
            boardId: "b1",
            commentId: "c1",
            invitationId: null,
            title: 'Mentioned on "Sprint Board"',
            body: "@Bob please review",
            metadata: { boardId: "b1", commentId: "c1" },
            readAt: null,
            createdAt: "2026-12-27T05:00:00.000Z",
          },
        ]}
        unreadCount={1}
        filter="all"
        loading={false}
        loadingMore={false}
        error={null}
        hasMore={false}
        onFilterChange={vi.fn()}
        onMarkRead={vi.fn()}
        onMarkAllRead={vi.fn()}
        onSelectNotification={vi.fn()}
        onLoadMore={vi.fn()}
        onOpenSignIn={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(listHtml).toContain("Mention");
    expect(listHtml).toContain("@Bob please review");
    expect(listHtml).toContain("Mark read");
    expect(listHtml).toContain("Unread (1)");
  });

  it("renders TopToolbar notification bell badge only for non-guest users with unread items", () => {
    const baseProps = {
      boardTitle: "Sprint Board",
      objectCount: 1,
      snapEnabled: true,
      isMiniMapOpen: false,
      isShortcutsOpen: false,
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      redoLabel: null,
      persistenceStatus: "saved" as const,
      persistenceError: null,
      storageMode: "server" as const,
      onRenameBoard: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onToggleSnap: vi.fn(),
      onToggleMiniMap: vi.fn(),
      onToggleShortcuts: vi.fn(),
      onToggleNotifications: vi.fn(),
      onFitToContent: vi.fn(),
      onSelectAll: vi.fn(),
      onExportBoard: vi.fn(),
      onImportBoardFile: vi.fn(),
      onLoadSampleBoard: vi.fn(),
      onClearBoard: vi.fn(),
    };

    const withUnread = renderToStaticMarkup(
      <TopToolbar {...baseProps} unreadNotificationCount={3} />,
    );
    expect(withUnread).toContain("3 unread notifications");

    const guestHtml = renderToStaticMarkup(
      <TopToolbar {...baseProps} isGuestShare unreadNotificationCount={3} />,
    );
    expect(guestHtml).not.toContain("unread notifications");
  });
});
